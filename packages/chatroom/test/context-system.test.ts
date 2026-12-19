import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replay } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { ContextSyncRequest, DmContextSystem, DmContextSystemFactory } from "@astarion/brain/context";
import type { DmModel } from "@astarion/brain/model";
import { MultiplayerGame } from "../src/multiplayer.js";
import { loadDemoKitCampaign } from "@astarion/brain/text-session";
import type { SceneOutcome } from "@astarion/brain/scene-outcome";
import { goodDraft } from "@astarion/brain/test/context-system-fixtures";

test("MultiplayerGame wires a custom DmContextSystemFactory through turns, persists state across resume and closes cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-ctx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();

  const lifecycle: string[] = [];
  const seenSavedStates: unknown[] = [];
  const brainMemoriesSeen: string[] = [];
  const narratorMemoriesSeen: string[] = [];

  const factory: DmContextSystemFactory = ({ savedState }) => {
    seenSavedStates.push(savedState);
    let ledger: string[] = Array.isArray(savedState) ? [...savedState] : [];
    return {
      id: "test-ledger",
      buildBrainContext({ turn }) {
        lifecycle.push(`brain:${turn}`);
        return {
          messages: [{ role: "user", text: JSON.stringify({ ledger }) }],
        };
      },
      buildNarratorContext({ turn }) {
        lifecycle.push(`narrator:${turn}`);
        return {
          messages: [{ role: "user", text: JSON.stringify({ ledger }) }],
        };
      },
      async onTurnEnd({ transcript, saveState }) {
        lifecycle.push(`sync:${transcript.players.length}`);
        ledger = transcript.players.map(({ text }) => text);
        saveState?.(ledger);
      },
      exportState() {
        return ledger;
      },
      async close() {
        lifecycle.push("close");
      },
    };
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const mem = messages[1];
      if (mem?.role === "user") brainMemoriesSeen.push(mem.text);
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({
              id: `obs${i}`, kind: "observe", actor: seat, span: text,
            })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const mem = messages[1];
        if (mem?.role === "user") narratorMemoriesSeen.push(mem.text);
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  let game = new MultiplayerGame(model, "ctx-mp", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: factory });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  const runBeat = async (turn: number, a: string, b: string) => {
    game.submit(ana.token, turn, a);
    game.submit(bea.token, turn, b);
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  };

  await runBeat(1, "Miro el umbral.", "Escucho el agua.");
  await game.close();

  assert.ok(lifecycle.includes("brain:1"));
  assert.ok(lifecycle.includes("narrator:1"));
  assert.ok(lifecycle.includes("sync:2"));
  assert.ok(lifecycle.includes("close"));

  // Reopen from SQLite and verify persisted custom contextState is restored to the factory.
  game = new MultiplayerGame(model, "ctx-mp", path, () => {}, undefined, { contextSystem: factory });
  game.resume();
  await runBeat(2, "Reviso las marcas.", "Vigilo atrás.");
  await game.close();

  assert.equal(seenSavedStates.length, 2);
  assert.equal(seenSavedStates[0], undefined);
  assert.deepEqual(seenSavedStates[1], ["Miro el umbral.", "Escucho el agua."]);
  assert.match(brainMemoriesSeen.at(-1) ?? "", /Miro el umbral/);
  assert.match(narratorMemoriesSeen.at(-1) ?? "", /Escucho el agua/);
});

test("MultiplayerGame isolates onTurnEnd throws and async rejections without crashing the host", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-sync-err-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();
  const audited: Record<string, unknown>[] = [];
  let syncAttempt = 0;

  const flakyContext: DmContextSystem = {
    id: "flaky-sync",
    buildBrainContext: () => ({}),
    buildNarratorContext: () => ({}),
    onTurnEnd() {
      syncAttempt++;
      if (syncAttempt === 1) return Promise.reject(new Error("vector store offline"));
      throw new Error("sync boom");
    },
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  const game = new MultiplayerGame(model, "ctx-sync-err", path, (event) => audited.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: flakyContext });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  const runBeat = async (turn: number, a: string, b: string) => {
    game.submit(ana.token, turn, a);
    game.submit(bea.token, turn, b);
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  };

  await runBeat(1, "Miro el umbral.", "Escucho el agua.");
  await runBeat(2, "Reviso las marcas.", "Vigilo atrás.");
  await game.close();

  const failures = audited.filter((event) => event.event === "context_sync_failed");
  assert.equal(failures.length, 2);
  assert.equal(failures[0].reason, "vector store offline");
  assert.equal(failures[1].reason, "sync boom");
});

test("MultiplayerGame preserves saveState across subsequent #save checkpoints when exportState is omitted", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-save-only-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();
  const seenSavedStates: unknown[] = [];

  const factory: DmContextSystemFactory = ({ savedState }) => {
    seenSavedStates.push(savedState);
    return {
      id: "save-state-only",
      buildBrainContext: () => ({}),
      buildNarratorContext: () => ({}),
      onTurnEnd({ transcript, saveState }) {
        saveState?.({ count: transcript.players.length });
      },
    };
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  let game = new MultiplayerGame(model, "ctx-save-only", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: factory });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  game.submit(ana.token, 1, "Miro el umbral.");
  game.submit(bea.token, 1, "Escucho el agua.");
  for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === 1; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(game.state(0, 0, 0, null).turn, 2);

  // Trigger a checkpoint rewrite (#save) via a partial turn submission before closing.
  game.submit(ana.token, 2, "Reviso las marcas.");
  await game.close();

  game = new MultiplayerGame(model, "ctx-save-only", path, () => {}, undefined, { contextSystem: factory });
  await game.close();

  assert.equal(seenSavedStates.length, 2);
  assert.equal(seenSavedStates[0], undefined);
  assert.deepEqual(seenSavedStates[1], { count: 2 });
});

test("MultiplayerGame commits the Storyteller's scene edits through the engine between turns, never mid-turn", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-scene-edits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const audited: Record<string, unknown>[] = [];
  const canon = () => {
    const reader = new SqliteCanonLog(path, undefined, { readOnly: true });
    try { return reader.read(); } finally { reader.close(); }
  };
  const revisions = () => canon().flatMap((event) => event.type === "scene_revised" ? [event] : []);
  let propose: ContextSyncRequest["proposeSceneEdits"];
  let sceneId = "";
  let revisedMidTurn: boolean | undefined;

  const sceneEditor: DmContextSystem = {
    id: "scene-editor",
    buildBrainContext({ turn }) {
      if (turn === 2) {
        propose?.([{ type: "revise_scene", sceneId, set: { mood: "Desconfiado" }, reason: "La plaza sospecha" }]);
        revisedMidTurn = revisions().length > 1;
      }
      return {};
    },
    buildNarratorContext: () => ({}),
    onTurnEnd({ sessionId, state, proposeSceneEdits }) {
      if (propose) return;
      propose = proposeSceneEdits;
      sceneId = state.sessions.get(sessionId)!.sceneId!;
      proposeSceneEdits?.([
        { type: "revise_scene", sceneId, set: { mood: "De luto" }, reason: "El pueblo llora al sheriff" },
        { type: "revise_scene", sceneId: "nowhere", set: { mood: "Raro" }, reason: "Escena inexistente" },
      ]);
    },
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  const game = new MultiplayerGame(model, "ctx-scene-edits", path, (event) => audited.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: loadDemoKitCampaign(),
  }, { contextSystem: sceneEditor });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  const runBeat = async (turn: number) => {
    game.submit(ana.token, turn, "Miro la plaza.");
    game.submit(bea.token, turn, "Escucho a la gente.");
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  };

  await runBeat(1);
  assert.deepEqual(revisions().map(({ actor, payload }) => [actor, payload.set?.mood]), [["storyteller", "De luto"]]);
  assert.deepEqual(audited.filter(({ event }) => event === "scene_edit_rejected").map(({ sceneId, reason }) => [sceneId, reason]),
    [["nowhere", "Unknown scene: nowhere"]]);

  await runBeat(2);
  const closed = game.close();
  propose?.([{ type: "revise_scene", sceneId, set: { mood: "Vacío" }, reason: "La plaza se vacía" }]);
  await closed;
  assert.equal(revisedMidTurn, false);
  assert.deepEqual(revisions().map(({ payload }) => payload.set?.mood), ["De luto", "Desconfiado", "Vacío"]);
  assert.equal(replay(canon()).sceneWorld!.scenes.get(sceneId)!.definition.mood, "Vacío");
});
