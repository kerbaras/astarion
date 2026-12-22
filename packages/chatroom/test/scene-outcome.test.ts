import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { createMonster, d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel, Message, Reply } from "@astarion/brain/model";
import { chimeInInstructions } from "@astarion/narrator/chime-in";
import { createDefaultContextSystem } from "@astarion/brain/context";
import type { DmContextSystemOption } from "@astarion/brain/context";
import { MultiplayerGame } from "../src/multiplayer.js";
import { tablePacing } from "../src/table-pacing.js";
import type { SceneOutcome } from "@astarion/brain/scene-outcome";
import type { TurnPlanDraft, TurnPlanIntent } from "@astarion/brain/turn-plan";
import { SECRET, kit, checkKit, goodDraft } from "@astarion/brain/test/scene-outcome-fixtures";

test("hosted scene compaction runs in the background, persists across resume and falls back on unsafe output", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-compaction-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = checkKit();
  campaign.kit.npcs.push({ ...campaign.kit.npcs[2], id: "hidden_ana", name: "Ana, la Desconocida" });
  campaign.kit.npcs.push({ ...campaign.kit.npcs[2], id: "hidden_ana_maria", name: "Ana María" });
  const { scenes, routes } = campaign.kit.topologies[0];
  const outlet = scenes[2];
  scenes.push({ ...outlet, id: "valley", name: "Valle", y: -3 });
  delete outlet.terminal;
  routes.push({ id: "valley_path", from: outlet.id, to: "valley", method: "travel", requires: [] });
  const summary = "Ana revisó la reja; el grupo quiso cruzar a la sala de cadenas para buscar una salida.";
  const compactions: { previous: string; messages: { speaker: string; text: string }[]; rolls: string[] }[] = [];
  const contexts: { previousScenesSummary: unknown; currentSceneMessages: { speaker: string; text: string }[];
    currentSceneRolls: string[] }[] = [];
  let finishFirst!: (text: string) => void;
  const firstResult = new Promise<string>((resolve) => { finishFirst = resolve; });
  const model: DmModel = {
    narrator: {
      async generate(system, messages) {
        const first = messages[0];
        assert.equal(first.role, "user");
        if (system.startsWith("Compactá")) {
          compactions.push(JSON.parse(first.text));
          return { text: compactions.length === 1 ? await firstResult : `${SECRET}. Reina Ceniza los espera.` };
        }
        const context = messages[1];
        assert.equal(context.role, "user");
        contexts.push(JSON.parse(context.text));
        const outcome: SceneOutcome = JSON.parse(first.text);
        const draft = goodDraft(outcome);
        for (const [i, beat] of outcome.beats.entries()) {
          if (/El grupo llega a /u.test(beat.fact)) draft.segments[i].text = beat.fact;
        }
        return { text: JSON.stringify(draft) };
      },
    },
    async generate(_system, messages) {
      const first = messages[0];
      assert.equal(first.role, "user");
      const { inputs }: { inputs: { seat: string; text: string }[] } = JSON.parse(first.text);
      const route = inputs.every(({ text }) => text.includes("sala de cadenas")) ? "walk"
        : inputs.every(({ text }) => text.includes("salida del dique")) ? "finish" : undefined;
      const intents = route ? inputs.map(({ seat, text }, i) => ({ id: `viaje${i}`, kind: "travel", actor: seat, span: text, routeId: route }))
        : inputs.filter(({ text }) => text === "Reviso la puerta").map(({ seat, text }) =>
          ({ id: "mirar", kind: "check", actor: seat, span: text, checkId: "mirar" }));
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  };
  let game = new MultiplayerGame(model, "compaction", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  });
  t.after(async () => { finishFirst(summary); await game.close(); });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  const canon = new SqliteCanonLog(path, d20Ruleset);
  try {
    canon.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      { id: ana.playerId, isPlayer: true, agi: 1 },
      { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
    ] } }, { sessionId: game.id, actor: "dm" });
  } finally {
    canon.close();
  }
  const publicInitiative = game.playerState(0, 0, 0, ana.token).rollResults
    .find(({ text }) => /Iniciativa · la centinela:/i.test(text));
  assert.ok(publicInitiative);
  const beat = async (turn: number, first: string, second: string) => {
    game.submit(ana.token, turn, first);
    game.submit(bea.token, turn, second);
    const state = () => game.state(0, 0, 0, null);
    for (let i = 0; i < 200 && state().turn === turn; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(state().turn, turn + 1);
    return state();
  };
  game.submit(bea.token, 1, "¿Dónde está Ana María?");
  await beat(1, "Reviso la puerta", `¿Reina Ceniza? ¿${SECRET}? ¿Ana, la Desconocida?`);
  const arrived = await beat(2, "Voy a la sala de cadenas para buscar una salida.", "Voy con Ana a la sala de cadenas.");
  assert.equal(arrived.sceneId, "inside");
  assert.equal(compactions.length, 1);
  assert.equal(compactions[0].previous, "");
  assert.deepEqual({
    narrator: contexts[0].currentSceneRolls.includes(publicInitiative.text),
    compaction: compactions[0].rolls.includes(publicInitiative.text),
  }, { narrator: true, compaction: true }, "both prompts include the table's initiative label");
  const compactionInput = JSON.stringify(compactions[0]);
  assert.match(compactionInput, /para buscar una salida/);
  assert.match(compactionInput, /Voy con Ana a la sala de cadenas/);
  assert.match(compactionInput, /Ana · Prueba de PER/);
  const declaration = { speaker: "Ana", text: "Reviso la puerta" };
  assert.deepEqual(contexts[0].currentSceneMessages.find(({ text }) => text === declaration.text), declaration);
  assert.deepEqual(compactions[0].messages.find(({ text }) => text === declaration.text), declaration);
  assert.ok(contexts[0].currentSceneRolls.some((text) => text.includes("Ana · Prueba de PER")));
  const arrival = arrived.narration.find(({ turn, kind, text }) => turn === 2 && kind === "dm" && /Sala de cadenas/i.test(text));
  assert.ok(arrival);
  assert.ok(compactions[0].messages.some(({ speaker, text }) => speaker === "DM" && text === arrival.text),
    "compaction includes the public arrival");
  assert.doesNotMatch(compactionInput, /Reina Ceniza|La reina duerme bajo el dique|Una carta sellada/);
  assert.doesNotMatch(JSON.stringify([contexts[0], compactions[0]]), /Ana, la Desconocida/);
  assert.doesNotMatch(JSON.stringify(contexts[0]), /Ana María/u, "the longer withheld name wins in narrator history");
  assert.doesNotMatch(compactionInput, /Ana María/u, "the longer withheld name wins in compaction input");

  await beat(3, "Escucho las cadenas.", "Me quedo a esperar.");
  assert.ok(Array.isArray(contexts.at(-1)?.previousScenesSummary), "a pending summary must not delay the next beat");
  game.submit(ana.token, 4, "Sigo buscando una salida.");
  const waiting = game.state(0, 0, 0, null);
  assert.ok(waiting.deadline);
  assert.deepEqual(waiting.submitted, [ana.playerId]);
  finishFirst(summary);
  await game.close();
  game = new MultiplayerGame(model, "compaction", path, () => {});
  game.resume();
  assert.equal(game.state(0, 0, 0, null).deadline, waiting.deadline);
  await beat(4, "Sigo buscando una salida.", "Vigilo el canal.");
  assert.equal(contexts.at(-1)?.previousScenesSummary, summary);
  assert.equal(compactions.length, 1, "resume reused the persisted summary");

  assert.equal((await beat(5, "Voy a la salida del dique.", "Voy con Ana a la salida del dique.")).sceneId, "end");
  assert.equal(compactions.length, 2);
  assert.equal(compactions[1].previous, summary);
  assert.match(JSON.stringify(compactions[1].messages), /Escucho las cadenas/);
  assert.doesNotMatch(JSON.stringify(compactions[1].messages), /Reviso la puerta/);
  await game.close();
  game = new MultiplayerGame(model, "compaction", path, () => {});
  game.resume();
  await beat(6, "Miro el valle.", "Espero acá.");
  assert.ok(Array.isArray(contexts.at(-1)?.previousScenesSummary));
  assert.doesNotMatch(JSON.stringify(contexts.at(-1)), /Reina Ceniza|La reina duerme bajo el dique/);
  assert.equal(compactions.length, 2, "resume does not regenerate a failed compaction");
});

test("hosted runtime 2 opens with the action, recaps once on resume and falls back with arrival ambience", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-w5-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const offered: string[][] = [];
  let narratorDown = false;
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const payload = JSON.parse((messages[0] as { text: string }).text) as Record<string, unknown>;
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const inputs = payload.inputs as { seat: string; text: string }[];
        const intents = inputs.map(({ seat, text }, i) => text.includes("Ilse")
          ? { id: `i${i}`, kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" }
          : text.includes("farol")
            ? { id: `i${i}`, kind: "interact", actor: seat, span: text, featureId: "lantern", transitionId: "light" }
            : { id: `i${i}`, kind: "travel", actor: seat, span: text, routeId: "walk" });
        return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: intents.slice(0, 2) } }] };
      }
      const outcome = payload as unknown as SceneOutcome;
      offered.push(outcome.motifs.map(({ id }) => id));
      if (narratorDown) throw new Error("narrator offline");
      const draft = goodDraft(outcome);
      if (draft.segments[0]?.kind === "reply") draft.segments[0].lead = "Herbolaria dice:";
      return { text: JSON.stringify(draft) };
    },
  };
  const audit = () => {};
  const waitTurn = async (game: MultiplayerGame, turn: number) => {
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < turn; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(game.state(0, 0, 0, null).turn, turn);
  };
  let game = new MultiplayerGame(model, "w5", path, audit, { size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 3, kitCampaign: kit() });
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Le pregunto a Ilse por la reja");
  game.submit(bea.token, 1, "Enciendo el farol");
  await waitTurn(game, 2);
  const turnOne = game.state(0, 0, 0, null).narration.filter(({ kind, turn }) => kind === "dm" && turn === 1).at(-1)!;
  assert.match(turnOne.text, /^Herbolaria dice:/u);
  assert.match(turnOne.text, /Herbolaria dice: «Bajo el musgo hay un pestillo, tocalo despacio\.»/);
  assert.ok(!("motifs" in turnOne), "delivered motif ids stay server-side");

  game.setPaused(true);
  game.setPaused(false);
  assert.ok(!game.state(0, 0, 0, null).narration.some(({ text }) => text.startsWith("Hasta acá:")));

  for (let restart = 0; restart < 2; restart++) {
    await game.close();
    game = new MultiplayerGame(model, "w5", path, audit);
    game.resume();
  }
  t.after(async () => { await game.close(); });
  const recaps = game.state(0, 0, 0, null).narration.filter(({ text }) => text.startsWith("Hasta acá:"));
  assert.equal(recaps.length, 1, "resume recaps once per canon head");
  assert.doesNotMatch(recaps[0].text, /«|Bajo el musgo/u);

  narratorDown = true;
  game.submit(ana.token, 2, "Cruzamos a la sala");
  game.submit(bea.token, 2, "Voy con Ana");
  await waitTurn(game, 3);
  assert.deepEqual(offered[0], []);
  assert.deepEqual(offered.at(-1), ["lluvia#0", "ceniza#0", "lluvia#1"]);
  const turnTwo = game.state(0, 0, 0, null).narration.filter(({ kind, turn }) => kind === "dm" && turn === 2).at(-1)!;
  assert.match(turnTwo.text, /^Llovizna sobre la reja oxidada\./);
  assert.match(turnTwo.text, /Sala de cadenas/);
  assert.match(turnTwo.text, /¿Qué hacen ahora\?$/u);
});

test("a live host pauses rather than publishing deterministic narration when Terra stays unavailable", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-narration-pause-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const model: DmModel = {
    narrator: { async generate() { calls++; throw new Error("Terra offline"); } },
    async generate() { return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] }; },
  };
  const audit: Record<string, unknown>[] = [];
  const host = { strictNarration: true, checkpointsDir: dir };
  const game = new MultiplayerGame(model, "narration-pause", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  }, host);
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 0));
  game.submit(ana.token, 1, "Espero.");
  game.submit(bea.token, 1, "Espero.");
  for (let i = 0; i < 200 && !audit.some(({ event }) => event === "narration_fallback"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = game.state(0, 0, 0, null);
  assert.equal(calls, 3);
  assert.equal(state.turn, 1);
  assert.equal(state.phase, "retryable");
  assert.equal(state.paused, true);
  assert.equal(state.narration.filter(({ kind }) => kind === "dm").length, 1, "only the opening scene is public");
  assert.ok(!state.narration.some(({ text }) => text.includes("reintentar")));
  assert.ok(!audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1));
});

test("a live host publishes a draft the prose gate rejects only for stubs instead of pausing the turn", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-narration-stubs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reason = "El borrador anuncia una prueba de Percepción con Investigar y aclara que no hace falta tirar Atletismo.";
  let drafts = 0;
  let reviews = 0;
  const model: DmModel = {
    narrator: { async generate(_system, [first]) {
      drafts++;
      assert.equal(first.role, "user");
      return { text: JSON.stringify(goodDraft(JSON.parse(first.text))) };
    } },
    proseGate: { async generate() {
      reviews++;
      return { text: JSON.stringify({ scores: { stubs: 0, rollCall: 2, repetition: 2, localVoice: 2, failForward: 2, grounding: 2,
        droppedAction: 2, flat: 2 }, reasons: { stubs: reason } }) };
    } },
    async generate() { return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] }; },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, "narration-stubs", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  }, { strictNarration: true, checkpointsDir: dir });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  game.submit(ana.token, 1, "Espero.");
  game.submit(bea.token, 1, "Espero.");
  for (let i = 0; i < 200 && !audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1)
    && !audit.some(({ event }) => event === "turn_error"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = game.state(0, 0, 0, null);
  assert.equal(drafts, 3, "both repairs are still spent before publishing");
  assert.equal(reviews, 3);
  assert.ok(!audit.some(({ event }) => event === "turn_error" || event === "narration_fallback"));
  assert.equal(state.paused, false);
  assert.notEqual(state.phase, "retryable");
  assert.equal(state.narration.filter(({ kind }) => kind === "dm").length, 2, "the committed outcome is narrated");
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1));
  assert.deepEqual(audit.filter(({ event }) => event === "prose_gate_overridden").map(({ reasons }) => reasons), [{ stubs: reason }]);
});

async function rejectedNarrationGame(t: TestContext, name: string, draft: (outcome: SceneOutcome, request: number) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), `astarion-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const requests: string[] = [];
  const model: DmModel = {
    narrator: { async generate(system, messages) {
      if (!system.startsWith("Sos el narrador")) return { text: "" };
      requests.push(JSON.stringify(messages));
      const [first] = messages;
      assert.equal(first.role, "user");
      return { text: JSON.stringify(draft(JSON.parse(first.text), requests.length)) };
    } },
    async generate() { return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] }; },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, name, join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  }, { strictNarration: true, checkpointsDir: dir });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  game.submit(ana.token, 1, "Espero.");
  game.submit(bea.token, 1, "Espero.");
  for (let i = 0; i < 300 && !audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1)
    && !audit.some(({ event }) => event === "turn_error"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return { game, audit, requests };
}

const rejectedDraft = { ambience: null, segments: [{ kind: "reply", replyId: "r:nadie" }], callback: null, invitation: "¿Qué hacen ahora?" };

test("a rejected narration goes back to the narrator with its rejection and never waits for a host retry", async (t) => {
  const { game, audit, requests } = await rejectedNarrationGame(t, "narration-rejected-once", (outcome, request) =>
    request <= 3 ? rejectedDraft : goodDraft(outcome));
  const state = game.state(0, 0, 0, null);
  assert.equal(requests.length, 4);
  const [rejected] = audit.filter(({ event }) => event === "narration_fallback") as { attempts: { reasons?: string[] }[] }[];
  const reason = rejected.attempts.at(-1)?.reasons?.[0];
  assert.ok(reason);
  assert.ok(!requests[0].includes("borradores anteriores"));
  assert.notEqual(requests[3], requests[0], "the second round never rebuilds the request that already failed");
  assert.ok(requests[3].includes("3 borradores anteriores de este mismo outcome no pasaron el control"));
  assert.ok(requests[3].includes(JSON.stringify(reason).slice(1, -1)));
  assert.ok(!audit.some(({ event }) => event === "turn_error" || event === "narration_recap_published"));
  assert.equal(state.paused, false);
  assert.notEqual(state.phase, "retryable");
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1), "the turn completes with the narrator's prose");
});

test("a narration rejected in every round publishes the recap of the committed outcome without a host retry", async (t) => {
  const { game, audit, requests } = await rejectedNarrationGame(t, "narration-rejected-always", () => rejectedDraft);
  const state = game.state(0, 0, 0, null);
  assert.equal(requests.length, 6, "the narrator gets a second round before the recap");
  assert.equal(audit.filter(({ event }) => event === "narration_fallback").length, 2);
  assert.ok(audit.some(({ event, turn }) => event === "narration_recap_published" && turn === 1));
  assert.ok(!audit.some(({ event }) => event === "turn_error"));
  assert.equal(state.paused, false);
  assert.notEqual(state.phase, "retryable");
  assert.equal(state.narration.filter(({ kind, turn }) => kind === "dm" && turn === 1).length, 2, "the committed outcome is narrated");
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1));
});

async function retryTurn3Save(t: TestContext, unreachedLine: string) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-turn3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(new URL("../../test/fixtures/turn3-freeze.sqlite", import.meta.url), path);
  let drafts = 0;
  const model: DmModel = {
    narrator: { async generate(system, [first]) {
      if (!system.startsWith("Sos el narrador")) return { text: "" };
      drafts++;
      const outcome = JSON.parse(first.role === "user" ? first.text : "{}") as SceneOutcome;
      const draft = goodDraft(outcome);
      const lines: Record<string, string> = { "r:pedir_paso_vespera": "Vespera no llega a pedir que les abran.", "r:act_2": unreachedLine };
      draft.segments = draft.segments.map((segment, index) => {
        const line = lines[outcome.beats[index]?.ref];
        return line ? { kind: "narration", text: line } : segment;
      });
      return { text: JSON.stringify(draft) };
    } },
    async generate() { return { text: "" }; },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, "game_4606b47aa51827811975412882977c67", path, (event) => audit.push(event), undefined,
    { strictNarration: true, checkpointsDir: dir });
  t.after(() => game.close());
  const paused = game.state(0, 0, 0, null);
  assert.equal(paused.turn, 3);
  assert.equal(paused.paused, true);
  const before = paused.narration.filter(({ kind }) => kind === "dm").length;
  game.hostRetry(3);
  for (let i = 0; i < 300 && !audit.some(({ event }) => event === "round_checkpoint" || event === "game_paused"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = game.state(0, 0, 0, null);
  assert.ok(!audit.some(({ event }) => event === "game_paused" || event === "turn_error"), JSON.stringify(audit));
  assert.equal(state.paused, false);
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 3));
  const narrated = state.narration.filter(({ kind }) => kind === "dm");
  assert.equal(narrated.length, before + 1, "the committed outcome is narrated");
  return { drafts, audit, text: narrated.at(-1)!.text };
}

test("the narration check accepts Terra's «tampoco llega» line for a second action the hero does not reach", async (t) => {
  // 19 Dec rerun, turn 3: every Terra draft said Vespera «tampoco llega» to her second improvise and was rejected.
  const { drafts, audit, text } = await retryTurn3Save(t,
    "Vespera tampoco llega a guiñarle un ojo al mensajero para que muestre el sello.");
  assert.equal(drafts, 1);
  assert.ok(!audit.some(({ event }) => event === "narration_fallback"), JSON.stringify(audit));
  assert.match(text, /Vespera tampoco llega a guiñarle un ojo/u);
});

test("a host retry of a turn whose drafts keep failing the outcome check narrates the committed outcome instead of pausing again", async (t) => {
  const { drafts, audit, text } = await retryTurn3Save(t, "Vespera le guiña un ojo al mensajero.");
  assert.equal(drafts, 3);
  assert.ok(audit.some(({ event }) => event === "narration_fallback"));
  assert.ok(audit.some(({ event }) => event === "narration_recap_published"));
  assert.match(text, /Vespera se concentra en lo primero y deja lo demás pendiente/u);
});

test("committed payoff: a check's clue fact is narrated that turn to the seats who learned it only", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-payoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prompts: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) {
        prompts.push(JSON.stringify(messages));
        throw new Error("narrator offline");
      }
      const first = messages[0];
      const { inputs }: { inputs: { text: string }[] } = JSON.parse(first.role === "user" ? first.text : "{}");
      return { calls: [{
        id: "plan", name: "submit_turn_plan",
        args: { intents: inputs.some(({ text }) => text === "Reviso la puerta")
          ? [{ id: "m1", kind: "check", actor: "hero_1", span: "Reviso la puerta", checkId: "mirar" }] : [] },
      }] };
    },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, "payoff", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Reviso la puerta");
  game.submit(bea.token, 1, "Espero");
  for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const finder = game.playerState(0, 0, 0, ana.token);
  const other = game.playerState(0, 0, 0, bea.token);
  assert.equal(finder.turn, 2);
  const fact = "Una carta sellada explica cómo contener la crecida";
  assert.ok(finder.panels.scene?.clues.includes(fact));
  assert.ok(!other.panels.scene?.clues.includes(fact));
  assert.ok(finder.narration.some(({ turn, kind, text }) => turn === 1 && kind === "dm" && text.includes(fact)));
  assert.ok(!other.narration.some(({ text }) => text.includes(fact)));
  assert.doesNotMatch(JSON.stringify(audit), /Una carta sellada/);
  assert.equal(other.cursor, finder.cursor, "private narration does not desynchronize polling cursors");

  await game.close();
  prompts.length = 0;
  const resumed = new MultiplayerGame(model, "payoff", join(dir, "game.sqlite"), () => {});
  t.after(() => resumed.close());
  resumed.resume();
  resumed.submit(ana.token, 2, "Busco una salida para cruzar.");
  resumed.submit(bea.token, 2, "Me quedo a vigilar.");
  for (let i = 0; i < 200 && resumed.playerState(0, 0, 0, ana.token).turn < 3; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(resumed.playerState(0, 0, 0, ana.token).turn, 3);
  const messages: Message[] = JSON.parse(prompts[0]);
  const message = messages[1];
  assert.ok(message.role === "user");
  const context = JSON.parse(message.text);
  assert.match(JSON.stringify(context.currentSceneMessages), /El agua golpea la reja oxidada/);
  assert.deepEqual(context.currentSceneMessages.filter(({ speaker }: { speaker: string }) => speaker === "Ana"), [
    { speaker: "Ana", text: "Reviso la puerta" }, { speaker: "Ana", text: "Busco una salida para cruzar." },
  ]);
  assert.match(JSON.stringify(context.currentSceneRolls), /Ana · Prueba de PER: .*vs CD 1/);
  assert.doesNotMatch(prompts[0], /Una carta sellada|La reina duerme bajo el dique|Reina Ceniza/);
});

test("hosted runtime 2 narrates a seat's clarification and the other seats' actions after a manual roll", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mixed-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const question = "¿A quién le preguntás por el paso?";
  const model: DmModel = {
    async generate(_system, _messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      return { calls: [{
        id: "plan", name: "submit_turn_plan", args: {
          clarification: {
            seat: "hero_1", question,
            options: [
              { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "hero_1", span: "Al Sereno", npcId: "guard", dialogueKind: "agenda" } },
              { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "hero_1", span: "A Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
            ],
          },
          intents: [
            { id: "open", kind: "check", actor: "hero_2", span: "Reviso la puerta", checkId: "mirar" },
            { id: "talk", kind: "talk", actor: "hero_3", span: "Le pregunto al Sereno qué hace acá", npcId: "guard", dialogueKind: "agenda" },
          ],
        },
      }] };
    },
  };
  const path = join(dir, "game.sqlite");
  const game = new MultiplayerGame(model, "mixed", path, () => {}, {
    size: 3, timeoutMs: 30_000, manualRolls: true, runtime: 2, seed: 7, kitCampaign: checkKit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  const cai = game.join("Caio", "asesino", "masculino");
  game.submit(ana.token, 1, "Le pregunto por el paso");
  game.submit(bea.token, 1, "Reviso la puerta");
  game.submit(cai.token, 1, "Le pregunto al Sereno qué hace acá");
  const beaState = () => game.playerState(0, 0, 0, bea.token);
  for (let i = 0; i < 200 && beaState().pendingRolls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(beaState().pendingRolls.length, 1);
  const [{ rollId }] = beaState().pendingRolls;
  game.message(bea.token, { kind: "roll", turn: 1, inputId: "roll", rollId, answer: "10" });
  for (let i = 0; i < 200 && beaState().turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(beaState().turn, 2);
  const narration = beaState().narration.filter(({ turn, kind }) => turn === 1 && kind === "dm").map(({ text }) => text).join("\n");
  assert.match(narration, /carta sellada/i);
  assert.match(narration, /prefiero guardarme eso/i);
  assert.doesNotMatch(narration, /¿A quién le preguntás por el paso\?/u);
  const tableNotes = beaState().narration.filter(({ turn, kind }) => turn === 1 && kind === "table").map(({ text }) => text).join("\n");
  assert.ok(tableNotes.includes(`Ana, ${question}`), tableNotes);
  assert.equal(tableNotes.split(question).length, 2, tableNotes);
});

test("hosted runtime 2 narrates a committed handoff once when a later manual roll expires", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-handoff-timeout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const campaign = checkKit();
  campaign.kit.clues[0].prop = { name: "la llave de hierro", holderNpcId: "herbalist", releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const model: DmModel = {
    async generate(_system, _messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "hand", kind: "handoff", actor: "hero_1", span: "Ilse, pasame la llave", clueId: "latch", fromId: "herbalist", targetId: "hero_1" },
        { id: "roll", kind: "check", actor: "hero_2", span: "Reviso la puerta", checkId: "mirar" },
      ] } }] };
    },
  };
  const path = join(dir, "game.sqlite");
  const game = new MultiplayerGame(model, "handoff_timeout", path, () => {}, {
    size: 2, timeoutMs: 300, manualRolls: true, runtime: 2, seed: 7, kitCampaign: campaign,
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Ilse, pasame la llave");
  game.submit(bea.token, 1, "Reviso la puerta");
  const view = () => game.playerState(0, 0, 0, bea.token);
  for (let i = 0; i < 200 && view().turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const state = view();
  assert.equal(state.turn, 2);
  assert.equal(state.pendingRolls.length, 0);
  assert.ok(state.narration.some(({ text }) => /tiempo para responder la tirada pendiente/i.test(text)));
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  try {
    const [handoff] = canon.read().filter(({ type }) => type === "clue_handed_off");
    assert.equal(handoff?.type, "clue_handed_off");
    assert.equal(handoff.payload.toId, ana.playerId);
  } finally {
    canon.close();
  }
  const narration = state.narration.filter(({ turn, kind }) => turn === 1 && kind === "dm");
  assert.equal(narration.filter(({ text }) => text.includes("La herbolaria le entrega la llave de hierro a Ana.")).length, 1);
  assert.ok(narration.every(({ text }) => !text.includes("Una carta sellada explica cómo contener la crecida")));
});

test("a numbered clarification reply uses that player's previous options after a hosted restart, once", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-clarification-reply-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const originalText = "Le pregunto cómo abrir la reja";
  const question = "¿A quién le preguntás?";
  const readings = ["A Ilse", "Al Sereno"];
  const options = [
    { label: readings[0], intent: { id: "o1", kind: "talk" as const, actor: "hero_1", span: originalText, npcId: "herbalist", dialogueKind: "answer" as const, clueId: "latch" } },
    { label: readings[1], intent: { id: "o2", kind: "talk" as const, actor: "hero_1", span: originalText, npcId: "guard", dialogueKind: "agenda" as const } },
  ];
  type Input = { seat: string; text: string; clarification?: Record<string, unknown> };
  const contexts: Input[][] = [];
  const debts: (BeatContext["openItems"])[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      const payload = JSON.parse((messages[0] as { text: string }).text);
      const inputs = payload.inputs as Input[];
      contexts.push(inputs);
      debts.push(payload.openItems);
      const plan = contexts.length === 1
        ? { intents: [], clarification: { seat: "hero_1", question, options } }
        : { intents: inputs.flatMap(({ seat, clarification }) => clarification?.selectedReading === "A Ilse" ? [
          { id: "ask", kind: "talk", actor: seat, span: originalText, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
        ] : []) };
      const dispositions = inputs.flatMap(({ seat, text, clarification }, input) =>
        !clarification?.selectedReading && contexts.length > 1
          ? [{ input, span: text, status: "acknowledged", reason: seat === "hero_1" ? "Ana, te escucho." : "Bea, te escucho." }]
          : []);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { ...plan, dispositions } }] };
    },
  };
  let game = new MultiplayerGame(model, "reply", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  const untilTurn = async (turn: number) => {
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < turn; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(game.state(0, 0, 0, null).turn, turn);
  };
  game.submit(ana.token, 1, originalText);
  game.message(bea.token, { kind: "ready", turn: 1, inputId: "pass-1" });
  await untilTurn(2);
  const clarification = game.playerState(0, 0, 0, ana.token).narration.filter(({ text }) => text.includes(question));
  assert.deepEqual(clarification.map(({ kind, text }) => ({ kind, text })), [
    { kind: "table", text: `Ana, ${question} 1) A la herbolaria 2) A la centinela` },
  ]);
  await game.close();
  game = new MultiplayerGame(model, "reply", path, () => {});
  game.resume();
  game.submit(ana.token, 2, "1");
  game.submit(bea.token, 2, "1");
  await untilTurn(3);
  assert.deepEqual(contexts[1], [
    { id: "m2", seat: "hero_1", text: "1", clarification: { question, readings, originalText, plannedSpans: [], selectedReading: "A Ilse",
      selectedIntent: options[0].intent, options: options.map((option, i) => ({ ...option, displayedLabel: ["A la herbolaria", "A la centinela"][i] })) } },
    { id: "m3", seat: "hero_2", text: "1" },
  ]);
  const narration = game.playerState(0, 0, 0, ana.token).narration;
  assert.ok(narration.some(({ turn, text }) => turn === 2 && text.includes("Bajo el musgo hay un pestillo")));
  game.submit(ana.token, 3, "1");
  game.message(bea.token, { kind: "ready", turn: 3, inputId: "pass-3" });
  await untilTurn(4);
  assert.deepEqual(contexts[2], [{ id: "m4", seat: "hero_1", text: "1" }]);
  assert.deepEqual(debts[1]?.map(({ span }) => span), [originalText]);
  assert.equal(debts[2], undefined, "the published answer pays the original, not just the selection");
});

type BeatContext = {
  inputs: { id: string; seat: string; text: string; carriedOver?: boolean; clarification?: { originalText: string; selectedReading?: string } }[];
  openItems?: { id: string; kind: string; span?: string; heard?: string[] }[];
  mustAdvance: boolean;
};

const chimeText = "Desde la calle llegan martillazos de obreros.";

function hostedBeats(t: TestContext, brain: (context: BeatContext) => object | Promise<object>, size: number,
  timeoutMs = 30_000, beforeNarrating?: () => Promise<void>, campaign = kit(), contextSystem?: DmContextSystemOption) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-beats-"));
  const path = join(dir, "game.sqlite");
  const sessionId = "beats";
  const seen: BeatContext[] = [];
  const outcomes: SceneOutcome[] = [];
  const chimes: { lastNarration?: string; tableTalk: { speaker: string; text: string }[]; freeCues: string[] }[] = [];
  const model: DmModel = {
    async generate(system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (system === chimeInInstructions) {
        chimes.push(payload);
        return { text: JSON.stringify({ text: chimeText }) };
      }
      if (!tools.some(({ name }) => name === "submit_turn_plan")) {
        outcomes.push(payload);
        await beforeNarrating?.();
        return { text: JSON.stringify(goodDraft(payload)) };
      }
      seen.push(payload);
      const args = await brain(payload) as TurnPlanDraft;
      if (Array.isArray(args.intents) && args.decision !== "wait" && !args.dispositions) {
        args.dispositions = (payload as BeatContext).inputs.flatMap(({ id, text, seat, clarification }, input) =>
          (id === undefined || args.consumedInputIds === undefined || args.consumedInputIds.includes(id))
            && seat !== args.clarification?.seat
            && !args.intents.some(({ actor, span }) => actor === seat && (text.includes(span) || clarification))
            ? [{ input, span: text, status: "acknowledged" as const, reason: "Entendido; lo tengo en cuenta." }]
            : []);
      }
      return { calls: [{ id: "beat", name: "submit_turn_plan", args }] };
    },
  };
  let game = new MultiplayerGame(model, sessionId, path, () => {}, {
    size, timeoutMs, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  }, { contextSystem });
  const state = () => game.state(0, 0, 0, null);
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    seen, outcomes, chimes, state, path, sessionId,
    activity: (token: string, activity: "typing" | "talking" | "idle") => game.activity(token, activity),
    listening: (token: string, listening: "playing" | "heard" | "off") => game.listening(token, listening),
    join: (name: string) => game.join(name, "guerrero").token,
    action: (token: string, inputId: string, text: string, turn = state().turn) => game.message(token, { kind: "action", turn, inputId, text }),
    ready: (token: string, inputId: string) => game.message(token, { kind: "ready", turn: state().turn, inputId }),
    submit: (token: string, text: string, commandId: string) => game.submit(token, state().turn, text, commandId),
    player: (token: string) => game.playerState(0, 0, 0, token),
    retry: (token: string) => game.retry(token, state().turn),
    until: async (reached: (current: ReturnType<typeof state>) => boolean) => {
      for (let i = 0; i < 200 && !reached(state()); i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(reached(state()), `Stopped on turn ${state().turn} (${state().phase})`);
    },
    restart: async () => {
      await game.close();
      game = new MultiplayerGame(model, sessionId, path, () => {}, undefined, { contextSystem });
      game.resume();
    },
  };
}

async function playNumberedQuestion(t: TestContext, gated: boolean) {
  const original = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const campaign = kit();
  if (gated) {
    const discovery = campaign.kit.clues[0].discoveries[0];
    assert.equal(discovery.method, "ask");
    discovery.gate = { featureId: "lantern", state: "lit", refusal: "Primero prendan el farol." };
  }
  const selected = {
    id: "ask", kind: "talk", actor: "hero_1", span: original, npcId: "herbalist",
    dialogueKind: gated ? "refusal_gated" : "answer", clueId: "latch",
  };
  const table = hostedBeats(t, ({ inputs, openItems }) => {
    const [{ text }] = inputs;
    if (text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent: selected }, { label: "Al Sereno",
        intent: { id: "other", kind: "talk", actor: "hero_1", span: original, npcId: "guard", dialogueKind: "agenda" } }],
    } };
    if (text === "1") return { intents: [gated ? selected : { ...selected,
      questionOutcome: { status: "partially_answered", unresolved: "La reja no indica quién hizo el pestillo." } }] };
    if (!gated && text === "Retomemos la pregunta.") return { intents: [], replyAnswers: openItems?.filter(({ span }) => span === original)
      .map(({ id, span }) => ({ id, span, answer: "El pestillo bajo el musgo abre la reja; no sabemos quién lo hizo." })) };
    return { intents: [] };
  }, 1, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const play = async (text: string, turn: number) => {
    table.submit(ana, text, `msg-${turn}`);
    await table.until((state) => state.turn === turn + 1);
  };
  await play(original, 1);
  await play("1", 2);
  const narration = table.state().narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(narration, gated ? /Primero prendan el farol/ : /La reja no indica quién hizo el pestillo/);
  return { table, original, play };
}

test("a gated refusal after a numbered clarification leaves the original question owed", async (t) => {
  const { table, original, play } = await playNumberedQuestion(t, true);
  await play("Sigo escuchando.", 3);
  assert.deepEqual(table.seen[2].openItems?.map(({ span }) => span), [original]);
});

test("a question an NPC deferred behind a gate is paid with its clue once the gate opens", async (t) => {
  const question = "¿Cómo se abre la reja?";
  const fact = "Un pestillo oculto abre la reja";
  const campaign = kit();
  const discovery = campaign.kit.clues[0].discoveries[0];
  assert.equal(discovery.method, "ask");
  discovery.gate = { featureId: "lantern", state: "lit", refusal: "Primero prendan el farol." };
  campaign.kit.topologies[0].scenes[0].features[0].transitions![0].finding = `${fact}.`;
  let thanked = 0;
  const table = hostedBeats(t, ({ inputs }) => {
    const [{ text }] = inputs;
    if (text === question) return { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist",
      dialogueKind: "refusal_gated", clueId: "latch", questionOutcome: { status: "unknown", reason: "Primero prendan el farol." } }] };
    if (text === "Enciendo el farol.") return { intents: [
      { id: "light", kind: "interact", actor: "hero_1", span: text, featureId: "lantern", transitionId: "light" }] };
    if (text === "Gracias.") thanked++;
    return { intents: [] };
  }, 1, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  for (const [turn, line] of [question, "Enciendo el farol.", "Gracias.", "Sigo."].entries()) {
    table.submit(ana, line, `msg-${turn}`);
    await table.until((state) => state.turn === turn + 2);
  }
  assert.equal(table.seen[1].openItems?.[0]?.span, question);
  assert.equal(thanked, 1);
  assert.deepEqual(table.seen.at(-1)?.openItems ?? [], [], "the opened clue pays the debt");
  assert.ok(table.state().narration.some(({ turn, text }) => turn === 3 && text.toLowerCase().includes(fact.toLowerCase())), "the herbolaria says the clue to the asker");
});

test("an NPC can defer a new question in the beat its opened clue pays the old one", async (t) => {
  const question = "¿Cómo se abre la reja?";
  const next = "¿Y quién la cerró?";
  const fact = "Un pestillo oculto abre la reja";
  const campaign = kit();
  const discovery = campaign.kit.clues[0].discoveries[0];
  assert.equal(discovery.method, "ask");
  discovery.gate = { featureId: "lantern", state: "lit", refusal: "Primero prendan el farol." };
  campaign.kit.topologies[0].scenes[0].features[0].transitions![0].finding = `${fact}.`;
  const table = hostedBeats(t, ({ inputs }) => {
    const [{ text }] = inputs;
    if (text === question) return { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist",
      dialogueKind: "refusal_gated", clueId: "latch", questionOutcome: { status: "unknown", reason: "Primero prendan el farol." } }] };
    if (text === "Enciendo el farol.") return { intents: [
      { id: "light", kind: "interact", actor: "hero_1", span: text, featureId: "lantern", transitionId: "light" }] };
    if (text === next) return { intents: [{ id: "who", kind: "talk", actor: "hero_1", span: next, npcId: "herbalist",
      dialogueKind: "refusal_unknown", questionOutcome: { status: "unknown", reason: "No lo sé." } }] };
    return { intents: [] };
  }, 1, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  for (const [turn, line] of [question, "Enciendo el farol.", next, "Sigo."].entries()) {
    table.submit(ana, line, `msg-${turn}`);
    await table.until((state) => state.turn === turn + 2);
  }
  assert.deepEqual(table.seen.at(-1)?.openItems?.map(({ span }) => span), [next], "the opened clue pays the old debt and the new question stays owed");
  assert.ok(table.state().narration.some(({ turn, text }) => turn === 3 && text.toLowerCase().includes(fact.toLowerCase())), "the herbolaria says the clue to the asker");
});

test("a player re-asking while the gate is still closed gets another gated refusal and the question stays owed", async (t) => {
  const question = "¿Cómo se abre la reja?";
  const reask = "¿Seguro que no sabés cómo se abre?";
  const campaign = kit();
  const discovery = campaign.kit.clues[0].discoveries[0];
  assert.equal(discovery.method, "ask");
  discovery.gate = { featureId: "lantern", state: "lit", refusal: "Primero prendan el farol." };
  const table = hostedBeats(t, ({ inputs }) => {
    const [{ text }] = inputs;
    if (text === question || text === reask) return { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: text, npcId: "herbalist",
      dialogueKind: "refusal_gated", clueId: "latch", questionOutcome: { status: "unknown", reason: "Primero prendan el farol." } }] };
    return { intents: [] };
  }, 1, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  for (const [turn, line] of [question, reask, "Sigo."].entries()) {
    table.submit(ana, line, `msg-${turn}`);
    await table.until((state) => state.turn === turn + 2);
  }
  assert.deepEqual(table.seen.at(-1)?.openItems?.map(({ span }) => span), [question, reask], "both asks wait on the gate");
  assert.ok(table.state().narration.some(({ turn, text }) => turn === 2 && text.includes("Primero prendan el farol.")), "the herbolaria refuses the re-ask behind the gate");
});

test("a partial answer to a numbered clarification does not create a debt for the number", async (t) => {
  const { table, original, play } = await playNumberedQuestion(t, false);
  await play("Retomemos la pregunta.", 3);
  await play("Sigo escuchando.", 4);
  assert.deepEqual(table.seen[3].openItems ?? [], [], "no selector should remain after the original is answered");
  assert.deepEqual(table.seen[2].openItems?.map(({ span }) => span), [original]);
});

test("a private rules answer pays the original clarified question", async (t) => {
  const original = "¿Qué tiro?";
  const query = { id: "dice", kind: "query", actor: "hero_1", span: original, question: "¿Qué dado tiro?" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿Qué querés consultar?",
      options: [{ label: "El dado", intent: query }, { label: "La vida",
        intent: { ...query, id: "hp", question: "¿Cuántos puntos de golpe tengo?" } }],
    } };
    return { intents: inputs[0].text === "1" ? [query] : [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  for (const [i, line] of [original, "1", "Gracias."].entries()) {
    table.submit(ana, line, `ana-${i}`);
    table.ready(bea, `bea-${i}`);
    await table.until(({ turn }) => turn === i + 2);
  }
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("tirás un d20")));
  assert.ok(!table.player(bea).narration.some(({ text }) => text.includes("tirás un d20")));
  assert.deepEqual(table.seen[1].openItems?.map(({ span }) => span), [original]);
  assert.deepEqual(table.seen[2].openItems ?? [], []);
});

test("a generic XP hint leaves the original clarified question owed", async (t) => {
  const original = "¿Cuánto me falta para subir?";
  const query = { id: "xp", kind: "query", actor: "hero_1", span: original, question: "¿Cuánta XP me falta para subir de nivel?" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿Qué querés consultar?",
      options: [{ label: "La experiencia", intent: query }, { label: "La vida",
        intent: { ...query, id: "hp", question: "¿Cuántos puntos de vida tengo?" } }],
    } };
    return { intents: inputs[0].text === "1" ? [query] : [] };
  }, 1);
  const ana = table.join("Ana");
  for (const [i, line] of [original, "1", "Entendido."].entries()) {
    table.submit(ana, line, `ana-${i}`);
    await table.until(({ turn }) => turn === i + 2);
  }
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("Los umbrales de nivel son")));
  assert.deepEqual(table.seen[1].openItems?.map(({ span }) => span), [original]);
  assert.deepEqual(table.seen[2].openItems, table.seen[1].openItems);
});

test("a shared NPC reply pays the fully answered clarified clause, not the partial one", async (t) => {
  const original = "¿Cómo se abre la reja?";
  const partial = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const ask = { id: "ask", kind: "talk", actor: "hero_1", span: original, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent: ask }, { label: "Al Sereno",
        intent: { id: "other", kind: "talk", actor: "hero_1", span: original, npcId: "guard", dialogueKind: "agenda" } }],
    } };
    if (inputs[0].text !== "1") return { intents: [] };
    return { intents: [
      { ...ask, questionOutcome: { status: "answered" } },
      { ...ask, id: "part", actor: "hero_2", span: partial,
        questionOutcome: { status: "partially_answered", unresolved: "La reja no indica quién hizo el pestillo." } },
    ] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, original, "ask");
  table.ready(bea, "ready");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "1", "choice");
  table.submit(bea, partial, "partial");
  await table.until(({ turn }) => turn === 3);
  const text = table.player(ana).narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(text, /Bajo el musgo hay un pestillo/);
  assert.match(text, /La reja no indica quién hizo el pestillo/);
  table.submit(ana, "Gracias.", "next");
  table.ready(bea, "ready-next");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[2].openItems?.map(({ span }) => span), [partial]);
});

test("a structured partial answer leaves the original clause owed", async (t) => {
  const question = "¿Qué abre el pestillo y quién lo puso?";
  const unresolved = "El pestillo no indica quién lo colocó.";
  const table = hostedBeats(t, ({ inputs }) => ({ intents: inputs[0].text === question ? [{
    id: "ask", kind: "scene_question", actor: "hero_1", span: question,
    questionOutcome: { status: "partially_answered", confirmed: "El pestillo abre la reja.", unresolved },
  }] : [] }), 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  assert.ok(table.state().narration.some(({ text }) => text.includes(unresolved)));
  table.submit(ana, "Sigo escuchando.", "next");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].openItems?.map(({ span }) => span), [question]);
});

test("a late message the beat is already planning stays settled when its sender writes again mid-plan", async (t) => {
  const late = "Miro la olla de cerca. ¿Tiene alguna trampa?";
  let narrations = 0;
  let releaseNarration = () => {};
  const narrating = new Promise<void>((done) => { releaseNarration = done; });
  let releasePlan = () => {};
  const planning = new Promise<void>((done) => { releasePlan = done; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (table.seen.length === 2) await planning;
    return {
      intents: [],
      dispositions: inputs.flatMap(({ text }, input) => text.split(/(?<=[.?]) /u).map((span) => ({
        input, span, status: "acknowledged", reason: "Entendido.",
      }))),
    };
  }, 1, 300, async () => { if (++narrations === 1) await narrating; });
  const ana = table.join("Ana");
  const reached = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  table.submit(ana, "Entro al patio.", "first");
  await reached(() => narrations === 1);
  table.action(ana, "late", late);
  releaseNarration();
  await table.until(({ turn }) => turn === 2);
  await reached(() => table.seen.length === 2);
  table.action(ana, "mid-plan", "Atento a cualquier ruido.");
  releasePlan();
  assert.ok(table.seen[1].inputs.some(({ text }) => text === late), JSON.stringify({ seen: table.seen.map(({ inputs }) => inputs), narration: table.state().narration.map(({ turn, text }) => [turn, text]) }));
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "Sigo.", "third");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen.at(-1)?.openItems ?? [], [], "the beat that planned the late message already answered it");
});

test("an owed partial answer is not paid by retelling what the table already heard", async (t) => {
  const question = "¿Alguien más huele ese guiso o soy yo?";
  const confirmed = "Sobre las brasas hay una olla tapada.";
  const unresolved = "Por ahora, Ana es la única que comentó el olor.";
  const table = hostedBeats(t, ({ inputs, openItems }) => inputs[0].text === question
    ? { intents: [{ id: "ask", kind: "scene_question", actor: "hero_1", span: question,
      questionOutcome: { status: "partially_answered", confirmed, unresolved } }] }
    : { intents: [], replyAnswers: openItems?.map(({ id, span }) => ({ id, span, answer: unresolved })) }, 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo oliendo.", "next");
  await table.until(({ turn }) => turn === 3);
  const told = table.state().narration.filter(({ text }) => text.includes(unresolved));
  assert.deepEqual(told.map(({ turn }) => turn), [1], "the table already heard that the smell question is only half answered");
  assert.deepEqual(table.seen[1].openItems?.map(({ span, heard }) => ({ span, heard })),
    [{ span: question, heard: [confirmed, unresolved] }]);
});

test("an owed partial NPC answer remembers the clue the NPC already said", async (t) => {
  const question = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const unresolved = "La reja no indica quién hizo el pestillo.";
  const table = hostedBeats(t, ({ inputs }) => ({ intents: inputs[0].text === question ? [{
    id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist", dialogueKind: "answer", clueId: "latch",
    questionOutcome: { status: "partially_answered", unresolved },
  }] : [] }), 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo escuchando.", "next");
  await table.until(({ turn }) => turn === 3);
  const [owed] = table.seen[1].openItems ?? [];
  assert.equal(owed?.span, question);
  assert.ok(owed.heard?.some((line) => /pestillo/u.test(line) && line !== unresolved), JSON.stringify(owed.heard));
  assert.ok(owed.heard?.includes(unresolved));
});

test("an NPC that cannot answer yet leaves the question owed until it pays it", async (t) => {
  const question = "¿Quién hizo el pestillo? Si no sabés, contame cuando vuelvas.";
  const reason = "Todavía no lo sé; te lo digo cuando vuelvan.";
  const answer = "Lo hizo el herrero del puerto.";
  const table = hostedBeats(t, ({ inputs, openItems }) => inputs[0].text === question
    ? { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist", dialogueKind: "refusal_unknown",
      questionOutcome: { status: "unknown", reason } }] }
    : { intents: [], replyAnswers: openItems?.map(({ id, span }) => ({ id, span, answer })) }, 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Volvimos.", "back");
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "Gracias.", "thanks");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[1].openItems?.map(({ span, heard }) => ({ span, heard: heard?.includes(reason) })),
    [{ span: question, heard: true }]);
  assert.deepEqual(table.seen[2].openItems ?? [], [], "the answer given on return pays the debt");
});

test("an owed answer that only promises to tell it later leaves the question owed", async (t) => {
  const question = "¿Quién recibe el envío?";
  const reason = "Todavía no lo sé; falta abrir el sobre.";
  const stall = "Aún no se sabe: cuando abramos el sobre, te lo digo.";
  const table = hostedBeats(t, ({ inputs, openItems }) => inputs[0].text === question
    ? { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist", dialogueKind: "refusal_unknown",
      questionOutcome: { status: "unknown", reason } }] }
    : { intents: [], replyAnswers: openItems?.map(({ id, span }) => ({ id, span, answer: stall })) }, 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo.", "next");
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "Sigo.", "after");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.seen[1].openItems?.[0]?.span, question);
  assert.equal(table.seen[2].openItems?.[0]?.span, question, "promising to tell it later does not pay the debt");
});

test("a question an NPC deflects stays owed without recording the unspoken reason as heard", async (t) => {
  const question = "¿Qué hacés acá a esta hora?";
  const reason = "No quiere contar que espera al contrabandista.";
  const table = hostedBeats(t, ({ inputs }) => inputs[0].text === question
    ? { intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "guard", dialogueKind: "agenda",
      questionOutcome: { status: "unknown", reason } }] }
    : { intents: [] }, 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo esperando.", "wait");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[1].openItems?.[0]?.span, question);
  assert.ok(!table.seen[1].openItems?.[0]?.heard?.includes(reason), "the table never heard the planned reason");
});

test("an owed reply the NPC answered by pointing back to an earlier line is not paid by retelling it", async (t) => {
  const line = "Vi una costra amarilla en el piso. Cuando volví con una lámpara, ya no estaba.";
  const unresolved = "No sé si la costra tiene que ver con los rastros.";
  const campaign = kit();
  campaign.kit.npcs[0].answers = [{ id: "crust", topic: "costra", line }];
  const ask = (id: string, actor: string, span: string, questionOutcome: object) =>
    ({ id, kind: "talk", actor, span, npcId: "guard", dialogueKind: "known", answerId: "crust", questionOutcome });
  const table = hostedBeats(t, ({ inputs, openItems }) => inputs.some(({ text }) => text.startsWith("¿Viste"))
    ? { intents: [ask("first", "hero_1", inputs[0].text, { status: "answered" }),
      ask("second", "hero_2", inputs[1].text, { status: "partially_answered", unresolved })] }
    : { intents: [], replyAnswers: openItems?.map(({ id, span }) => ({ id, span, answer: line })) }, 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "¿Viste algo en el piso?", "first");
  table.submit(bea, "¿Viste algo raro?", "second");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo.", "next-ana");
  table.submit(bea, "Sigo.", "next-bea");
  await table.until(({ turn }) => turn === 3);
  const [owed] = table.seen[1].openItems ?? [];
  assert.equal(owed?.span, "¿Viste algo raro?");
  assert.ok(owed.heard?.includes(line), JSON.stringify(owed.heard));
  const told = table.state().narration.filter(({ text }) => text.includes("ya no estaba"));
  assert.deepEqual(told.map(({ turn }) => turn), [1], "the table heard the crust once, on the turn the NPC said it");
});

test("a quoted public answer pays its debt without publishing a quoted private fact", async (t) => {
  const publicQuestion = "¿Qué dice el cartel?";
  const privateQuestion = "¿Qué explica la carta?";
  const secret = "Una carta sellada explica cómo contener la crecida";
  const table = hostedBeats(t, ({ inputs, openItems }) => ({
    intents: [],
    dispositions: (openItems ? [inputs[0].text] : [publicQuestion, privateQuestion]).map((span) => ({
      input: 0, span, status: openItems ? "acknowledged" : "held", reason: "Te escucho.",
    })),
    replyAnswers: openItems?.map(({ id, span }) => ({
      id, span, answer: span === publicQuestion ? "El cartel dice «Entrada»." : `«${secret}».`,
    })),
  }), 1);
  const ana = table.join("Ana");
  table.submit(ana, `${publicQuestion} ${privateQuestion}`, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo escuchando.", "answer");
  await table.until(({ turn }) => turn === 3);
  const narration = table.state().narration.map(({ text }) => text).join(" ");
  assert.match(narration, /Ana, el cartel dice Entrada\./);
  assert.ok(!narration.includes(secret));
  table.submit(ana, "Espero.", "next");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[2].openItems?.map(({ span }) => span), [privateQuestion]);
});

test("owed answers to rules and offroll questions reach only the asker and stay out of the narration", async (t) => {
  const rollQuestion = "¿Tiro Investigar?";
  const offrollQuestion = "offroll ¿Tengo que tirar algo para forzar la reja?";
  const rollAnswer = "Sí: para ubicar la baldosa tanteando bajo el agua, va una prueba de Investigar.";
  const offrollAnswer = "No hace falta tirar Atletismo: agarrar los barrotes y tirar ya es forzar la reja.";
  const table = hostedBeats(t, ({ inputs, openItems }) => ({
    intents: [],
    dispositions: inputs.map(({ text }, input) => ({
      input, span: text, status: openItems?.length ? "acknowledged" : "held", reason: "Te escucho.",
    })),
    replyAnswers: openItems?.map(({ id, span }) => ({ id, span, answer: span === rollQuestion ? rollAnswer : offrollAnswer })),
  }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, rollQuestion, "ask-ana");
  table.submit(bea, offrollQuestion, "ask-bea");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo.", "next-ana");
  table.submit(bea, "Sigo.", "next-bea");
  await table.until(({ turn }) => turn === 3);
  const heard = (token: string) => table.player(token).narration.map(({ text }) => text).join(" ");
  assert.ok(heard(ana).includes(rollAnswer) && !heard(ana).includes("Atletismo"), heard(ana));
  assert.ok(heard(bea).includes(offrollAnswer) && !heard(bea).includes("Investigar"), heard(bea));
  const narrated = JSON.stringify(table.outcomes);
  assert.ok(!narrated.includes("Investigar") && !narrated.includes("Atletismo"), narrated);
  table.submit(ana, "Espero.", "wait-ana");
  table.submit(bea, "Espero.", "wait-bea");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[2].openItems ?? [], []);
});

test("a future-turn message left over from a rewind does not enter the exploration inbox", (t) => {
  const table = hostedBeats(t, () => ({ intents: [] }), 1);
  const ana = table.join("Ana");
  assert.throws(() => table.action(ana, "future", "Salgo del patio", 2), /That turn has not started/);
  assert.deepEqual(table.state().actions, []);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().deadline, null);
});

test("a numbered clarification choice survives a recovered planner turn and restart", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja";
  const question = "¿A quién le preguntás?";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  let attempts = 0;
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === originalText) return { intents: [], clarification: {
      seat: "hero_1", question,
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } };
    if (++attempts <= 3) return { intents: "invalid" };
    return { intents: inputs[0].clarification?.selectedReading === "A Ilse" ? [intent] : [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const submit = (text: string, turn: number) => {
    table.submit(ana, text, `ana-${turn}`);
    table.submit(bea, "Espero", `bea-${turn}`);
  };
  submit(originalText, 1);
  await table.until(({ turn }) => turn === 2);
  submit("1", 2);
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[1].inputs[0].clarification?.selectedReading, "A Ilse");
  await table.restart();
  submit("1", 3);
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.seen[4].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 3 && text.includes("Bajo el musgo hay un pestillo")));
  submit("1", 4);
  await table.until(({ turn }) => turn === 5);
  assert.equal(table.seen[5].inputs[0].clarification, undefined);
});

test("hosted runtime 2 commits a safe beat after three rejected plans and audits each reason", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-plan-exhausted-"));
  const path = join(dir, "game.sqlite");
  const audit: Record<string, unknown>[] = [];
  let calls = 0;
  let narrationCalls = 0;
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.length) {
        narrationCalls++;
        throw new Error("Narrator offline");
      }
      if (calls++ === 0) return { text: "{" };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern" }],
        consumedInputIds: ["not-submitted"],
      } }] };
    },
  };
  let game = new MultiplayerGame(model, "exhausted", path, (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "mago");
  game.submit(ana.token, 1, "Enciendo el farol");
  game.submit(bea.token, 1, "Miro la puerta");
  const state = () => game.state(0, 0, 0, null);
  for (let i = 0; i < 200 && state().turn === 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state().phase, "waiting");
  assert.equal(state().turn, 2);
  assert.equal(calls, 4);
  assert.equal(narrationCalls, 1);
  assert.ok(state().narration.some(({ turn, kind, text }) => turn === 1 && kind === "dm"
    && /Ana y Bea, no llegué a resolver lo que plantearon\. ¿Me lo cuentan de otra forma\?$/.test(text)));
  const [failure] = audit.filter(({ event }) => event === "turn_error");
  assert.equal(failure?.recovered, true);
  assert.match(String(failure?.error), /TurnPlan válido/);
  assert.equal((failure?.rejections as string[]).length, 4);
  assert.match((failure?.rejections as string[])[3], /consumedInputIds/);
  await game.close();
  game = new MultiplayerGame(model, "exhausted", path, () => {});
  game.resume();
  assert.equal(state().turn, 2);
  assert.equal(calls, 4);
  const store = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  try {
    const events = store.read();
    assert.equal(events.filter(({ type }) => type === "exploration_turn_completed").length, 1);
    assert.equal(events.filter(({ type }) => type === "feature_transitioned").length, 0);
    assert.equal(events.filter(({ type }) => type === "action_rejected").length, 2);
  } finally {
    store.close();
  }
});

async function plannerFailureReply(t: TestContext, held: (messages: Parameters<DmModel["generate"]>[1]) => string) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-plan-held-"));
  const path = join(dir, "game.sqlite");
  const heldInputs: string[] = [];
  const model: DmModel = {
    async generate(system, messages, tools) {
      if (!tools.length && system.includes("no llegaste a resolver")) {
        heldInputs.push((messages[0] as { text: string }).text);
        return { text: held(messages) };
      }
      if (!tools.length) throw new Error("Narrator offline");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: "una puerta secreta", npcId: "nadie" }],
      } }] };
    },
  };
  const game = new MultiplayerGame(model, "held-voices", path, () => {}, {
    size: 3, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "mago");
  const cata = game.join("Cata", "guerrero");
  game.submit(ana.token, 1, "Me acerco a la reja y le pongo una mano encima. ¿Qué hay adentro del dique?");
  game.submit(bea.token, 1, "Le pregunto al guardia quién abrió el túnel.");
  game.submit(cata.token, 1, "Me agacho y miro si hay huellas frescas hacia la Sala de cadenas.");
  const state = () => game.state(0, 0, 0, null);
  for (let i = 0; i < 200 && state().turn === 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state().turn, 2);
  const text = state().narration.filter(({ turn, kind }) => turn === 1 && kind === "dm").at(-1)?.text ?? "";
  assert.doesNotMatch(text, /Me quedó algo pendiente|puerta secreta|TurnPlan|intent|span|nadie|Sala de cadenas|«/i);
  assert.equal(text.match(/\?/g)?.length, 1);
  assert.match(text, /\?$/);
  return { text, heldInputs };
}

test("a planner failure restates each seat's ask in the DM's words with one question", async (t) => {
  const { text, heldInputs } = await plannerFailureReply(t, () => "```json\n" + JSON.stringify({
    lines: [
      { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
      { seat: "hero_2", text: "Bea, querés que el guardia te diga quién abrió el túnel" },
      { seat: "hero_3", text: "Cata, buscás rastros frescos por donde siguió alguien" },
    ],
    question: "¿Me lo cuentan de otra forma?",
  }) + "\n```");
  assert.equal(heldInputs.length, 1);
  assert.doesNotMatch(heldInputs[0], /Sala de cadenas|puerta secreta|nadie/);
  assert.match(text, /Ana, querés saber qué guarda el dique\. Bea, querés que el guardia te diga quién abrió el túnel\. Cata, buscás rastros frescos por donde siguió alguien\. ¿Me lo cuentan de otra forma\?$/);
});

test("a planner failure keeps every seat when one restatement stays over-long", async (t) => {
  const long = "Bea, querés saber quién abrió el túnel y qué hay abajo, y ofrecés ir primero ante una amenaza mientras Ana cuida la reja desde atrás";
  const { text, heldInputs } = await plannerFailureReply(t, () => JSON.stringify({
    lines: [
      { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
      { seat: "hero_2", text: long },
      { seat: "hero_3", text: "Cata, buscás rastros frescos por donde siguió alguien" },
    ],
    question: "¿Me lo cuentan de otra forma?",
  }));
  assert.equal(heldInputs.length, 2);
  assert.ok(text.endsWith(`Ana, querés saber qué guarda el dique. ${long}. Cata, buscás rastros frescos por donde siguió alguien. ¿Me lo cuentan de otra forma?`), text);
});

test("a planner failure asks once more for a shorter restatement and keeps the others", async (t) => {
  const long = "Cata, buscás rastros frescos de botas pesadas en el barro blando que lleva hasta la reja oxidada del dique viejo del sur del valle hundido";
  let retry = "";
  const { text, heldInputs } = await plannerFailureReply(t, (messages) => {
    retry = messages.length > 1 ? (messages.at(-1) as { text: string }).text : "";
    return JSON.stringify({
      lines: [
        { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
        { seat: "hero_2", text: "Bea, querés que el guardia te diga quién abrió el túnel" },
        { seat: "hero_3", text: messages.length > 1 ? "Cata, buscás rastros frescos hacia la reja" : long },
      ],
      question: "¿Me lo cuentan de otra forma?",
    });
  });
  assert.equal(heldInputs.length, 2);
  assert.match(retry, /Acortá .* las líneas de Cata, sin cambiar las demás/);
  assert.match(text, /Ana, querés saber qué guarda el dique\. Bea, .+\. Cata, buscás rastros frescos hacia la reja\. ¿Me lo cuentan de otra forma\?$/);
});

test("a planner failure falls back to naming the seats when the restatement leaks or quotes", async (t) => {
  for (const reply of [
    { seat: "hero_3", text: "Cata, querés ir a la Sala de cadenas" },
    { seat: "hero_3", text: "Cata, dijiste «me agacho y miro si hay huellas frescas»" },
  ]) {
    const { text } = await plannerFailureReply(t, () => JSON.stringify({
      lines: [{ seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
        { seat: "hero_2", text: "Bea, querés hablar con el guardia" }, reply],
      question: "¿Me lo cuentan de otra forma?",
    }));
    assert.match(text, /Ana, Bea y Cata, no llegué a resolver lo que plantearon\. ¿Me lo cuentan de otra forma\?$/);
  }
});

test("a downed hero cannot send a free-flow action outside combat", (t) => {
  const table = hostedBeats(t, () => ({ intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const { panels: { character } } = table.player(ana);
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    store.record({ type: "set_sheet", playerId: character.id, sheet: { ...character, hp: 0, caido: true } },
      { sessionId: table.sessionId, actor: "dm" });
  } finally {
    store.close();
  }
  assert.equal(table.state().combat.active, false);
  assert.equal(table.player(ana).panels.character.hp, 0);
  assert.equal(table.player(ana).freeFlow, false);
  assert.equal(table.player(ana).canAct, false);
  assert.throws(() => table.action(ana, "downed", "Enciendo el farol"), { status: 409, message: "It is not your character's turn." });
  assert.deepEqual(table.state().actions, []);
  assert.equal(table.player(bea).freeFlow, true);
});

test("hosted runtime 2 groups multiple messages and fresh input supersedes an unchosen message after restart", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") {
      return { decision: "advance", consumedInputIds: ["m1", "m2"], intents: [
        { id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      ] };
    }
    return { decision: "advance", intents: [] };
  }, 2, undefined, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "a", "Tomo el farol");
    assert.equal(table.player(ana).canAct, true);
    table.action(ana, "b", "Enciendo el farol");
    table.action(bea, "c", "Después iría a la sala");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    assert.equal(table.player(bea).freeFlow, true);
    table.action(ana, "d", "Yo también, después");
    table.action(ana, "d", "Yo también, después");
    assert.deepEqual(table.seen[0].inputs.map(({ id, seat }) => [id, seat]), [
      ["m1", "hero_1"], ["m2", "hero_1"], ["m3", "hero_2"],
    ]);
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().actions.length, 4);
  assert.ok(!table.state().narration.some(({ kind, text }) => kind === "table" && /después del cierre/u.test(text)),
    "outside combat a follow-up is simply answered next, without announcing a cutoff");
  assert.deepEqual(new Set(table.state().submitted), new Set(["hero_1", "hero_2"]));
  await table.restart();
  assert.equal(table.seen.length, 1);
  table.action(bea, "e", "¿Vamos al pasillo?", 1);
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m4", "m5"]);
  assert.deepEqual(table.state().submitted, []);
});

test("a newer declaration already in the inbox supersedes a skipped declaration at the beat boundary", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) =>
    inputs[0].id === "m1" ? { consumedInputIds: ["m2"], intents: [] } : { intents: [] }, 2, undefined, () => gate);
  const noa = table.join("Noa");
  const ivo = table.join("Ivo");
  try {
    table.action(noa, "old", "Uso Curar sobre Ivo");
    table.action(ivo, "first", "Espero.");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    table.action(noa, "new", "Inspecciono la runa partida.");
    table.action(ivo, "late", "Trazo el cierre sobre la grieta.");
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  table.action(ivo, "next", "Inspecciono la runa al pie del arco.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m3", "m5"]);
});

test("a late declaration can carry over after the first plan that sees it defers it", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => ({ consumedInputIds: [inputs.at(-1)!.id], intents: [] }),
    2, undefined, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "first-ana", "Espero.");
    table.action(bea, "first-bea", "Escucho.");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    table.action(ana, "late", "Inspecciono la reja.");
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  table.action(bea, "second-bea", "Sigo escuchando.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.state().submitted, ["hero_1"]);
  table.action(bea, "third-bea", "Miro el patio.");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen.slice(1).map(({ inputs }) => inputs.map(({ id, carriedOver }) => [id, carriedOver])),
    [[["m3", undefined], ["m4", undefined]], [["m3", true], ["m5", undefined]]]);
  assert.deepEqual(table.state().submitted, []);
});

test("a planner cannot replay a completed feature action on a fresh declaration by the same seat", async (t) => {
  const lift = { id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    intents: [inputs[0].text === lift.span ? lift : table.seen.length === 2 ? lift
      : { id: "inspect", kind: "move_local", actor: "hero_1", span: inputs[0].text, targetId: "lantern" }],
  }), 2);
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(ivo, "light", lift.span);
  table.action(noa, "first", "Espero.");
  await table.until(({ turn }) => turn === 2);
  table.action(ivo, "inspect", "Inspecciono el farol.");
  table.action(noa, "next", "Espero.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs.map(({ id }) => id)),
    [["m1", "m2"], ["m3", "m4"], ["m3", "m4"]]);
  assert.ok(!table.state().narration.some(({ turn, text }) => turn === 2 && /ya (?:está|quedó)/u.test(text)));
});

test("standalone cheers cannot give travel consent or block a declared departure", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => {
    const attempt = table.seen.length;
    const leader = inputs.find(({ seat }) => seat === "hero_1")!;
    const intents = inputs.filter(({ seat, text }) => seat === "hero_1" || attempt === 1 || text.startsWith("Voy"))
      .map(({ seat, text }, i) => ({ id: `go${i}`, kind: "travel", actor: seat, span: text, routeId: "walk" }));
    return { consumedInputIds: attempt === 2 ? [leader.id] : inputs.map(({ id }) => id), intents };
  }, 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(mara, "go", "Cruzo a la sala de cadenas.");
  table.action(ivo, "cheer", "¡Dale, vamos!");
  table.action(noa, "cheer", "¡Vamos, equipo!");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "inside");
  assert.equal(table.seen.length, 3);
});

test("a stay veto asks only its speaker once, survives a restart, and can be withdrawn", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text.startsWith("Me quedo") ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  const beat = (maraText: string, ivoText: string, noaText: string) => {
    table.action(mara, `mara-${table.state().turn}`, maraText);
    table.action(ivo, `ivo-${table.state().turn}`, ivoText);
    table.action(noa, `noa-${table.state().turn}`, noaText);
  };
  beat("Voy hacia la sala de cadenas.", "Voy con Mara.", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");
  assert.equal(table.outcomes[0].invitation?.question, "¿Te quedás o vas con el grupo?");
  await table.restart();

  beat("Me ajusto la capa.", "Voy hacia la sala de cadenas, ya lo dije.", "Me quedo acá.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "yard");
  assert.notEqual(table.outcomes[1].invitation?.question, "¿Te quedás o vas con el grupo?");

  beat("Miro mi farol.", "Me ajusto la capa.", "Voy con Ivo.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
  assert.doesNotMatch(table.outcomes[2].invitation?.question ?? "", /¿Van con/u);
});

test("a stay veto gets its first named prompt when a blocked route opens", async (t) => {
  const stay = "Me quedo acá.";
  const go = "Voy por el pestillo.";
  const ask = "Ilse, ¿dónde está el pestillo?";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === stay)
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text === go
      ? [{ id: "go", kind: "travel", actor: seat, span: text, routeId: "search" }]
      : text === stay ? [{ id: "stay", kind: "stay", actor: seat, span: text }]
        : [{ id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" }]),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "blocked", go);
  table.action(noa, "stay", stay);
  await table.until(({ turn }) => turn === 2);
  const namedPrompt = /Noa, ¿Te quedás o vas con el grupo\?/iu;
  assert.doesNotMatch(table.state().narration.map(({ text }) => text).join("\n"), namedPrompt);

  table.action(mara, "open", ask);
  table.ready(noa, "wait-for-open");
  await table.until(({ turn }) => turn === 3);
  table.action(mara, "retry", go);
  table.ready(noa, "wait-for-retry");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "yard");
  assert.match(table.state().narration.filter(({ turn }) => turn === 3).map(({ text }) => text).join("\n"), namedPrompt);

  table.action(mara, "retry-again", go);
  table.ready(noa, "wait-again");
  await table.until(({ turn }) => turn === 5);
  assert.equal(table.state().sceneId, "yard");
  assert.doesNotMatch(table.state().narration.filter(({ turn }) => turn === 4).map(({ text }) => text).join("\n"), namedPrompt);
});

test("two stay vetoes can be withdrawn on separate beats", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === "Me quedo acá.")
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text === "Me quedo acá." ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(mara, "go", "Voy por el sendero.");
  table.action(ivo, "stay-ivo", "Me quedo acá.");
  table.action(noa, "stay-noa", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Ivo y Noa");
  table.ready(mara, "pass-mara");
  table.action(ivo, "follow-ivo", "Voy con Mara.");
  table.ready(noa, "pass-noa");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "yard");
  table.ready(mara, "pass-mara-again");
  table.ready(ivo, "pass-ivo");
  table.action(noa, "follow-noa", "Voy con Mara.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
});

test("an exploration beat with only passes preserves an explicit travel veto", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text.startsWith("Me quedo") ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "propose", "Voy hacia la sala de cadenas.");
  table.action(noa, "stay", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");

  table.ready(mara, "pass-mara");
  table.ready(noa, "pass-noa");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen.length, 1);

  table.action(mara, "pack", "Acomodo la mochila.");
  table.action(noa, "follow", "Voy con Mara a la sala de cadenas.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
});

test("a blocked fallback does not erase consent for the pending primary route", async (t) => {
  const primary = "Voy hacia la sala de cadenas por el sendero.";
  const fallback = "Si no, cruzo con el Sereno.";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.includes(primary) ? [
      { id: "primary", kind: "travel", actor: seat, span: primary, routeId: "walk" },
      { id: "backup", kind: "travel", actor: seat, span: fallback, routeId: "bargain",
        fallbackFor: { intentId: "primary", onRejection: ["party_stayed"] } },
    ] : text.startsWith("Voy") ? [
      { id: "follow", kind: "travel", actor: seat, span: text, routeId: "walk" },
    ] : text.startsWith("Me quedo") ? [{ id: "stay", kind: "stay", actor: seat, span: text }] : []),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "propose", `${primary} ${fallback}`);
  table.action(noa, "stay", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");
  assert.ok(table.outcomes[0].beats.some(({ ref, fact }) => ref === "r:backup" && /falta cerrar el trato/u.test(fact)));

  table.action(mara, "pack", "Acomodo la mochila.");
  table.action(noa, "follow", "Voy con Mara por el sendero.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "inside");
});

test("an explicit empty selection defers actions and clarifications without losing buffered replies", async (t) => {
  const originalText = "Le pregunto por la reja.";
  const question = "¿A quién le preguntás?";
  const options = [
    { label: "A Ilse", intent: { id: "o1", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" } },
    { label: "Al Sereno", intent: { id: "o2", kind: "talk", actor: "hero_1", span: originalText, npcId: "guard", dialogueKind: "agenda" } },
  ];
  const deferredQuestion = "¿Qué hacés con el farol?";
  let triedAdvance = false;
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].id === "m1") return { intents: [], clarification: { seat: "hero_1", question, options } };
    if (inputs.some(({ id }) => id === "m5")) return { intents: [] };
    const decision = triedAdvance ? "wait" : "advance";
    triedAdvance = true;
    return {
      decision, consumedInputIds: [],
      intents: [{ id: "light", kind: "interact", actor: "hero_2", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" }],
      clarification: { seat: "hero_2", question: deferredQuestion, options: [
        { label: "Lo enciendo", intent: { id: "o1", kind: "interact", actor: "hero_2", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" } },
        { label: "Me acerco", intent: { id: "o2", kind: "move_local", actor: "hero_2", span: "Enciendo el farol", targetId: "lantern" } },
      ] },
    };
  }, 2, 400);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "ask", originalText);
  table.action(bea, "wait", "Escucho.");
  await table.until(({ turn }) => turn === 2);
  const before = table.state();
  assert.ok(before.narration.some(({ text }) => text.includes(question)));
  table.action(ana, "a", "1");
  table.action(bea, "b", "Enciendo el farol");
  await table.until(({ phase }) => table.seen.length >= 3 && phase === "waiting");
  assert.equal(table.state().turn, 2);
  assert.equal(table.state().cursor, before.cursor);
  assert.equal(table.state().rollCursor, before.rollCursor);
  assert.equal(table.seen.length, 3, "the planner repaired its attempt to advance without consuming a message");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[3].mustAdvance, true);
  assert.ok(!table.state().narration.some(({ text }) => text.includes(deferredQuestion)));
  assert.deepEqual(table.state().submitted, ["hero_1", "hero_2"]);
  const store = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    const events = store.read().filter(({ seq }) => seq > before.rollCursor);
    assert.equal(events.some(({ type }) => type === "feature_transitioned" || type === "action_accepted"), false);
    const participation = events.find((event) => event.type === "exploration_turn_completed");
    assert.equal(participation?.payload.turn, 2);
    assert.deepEqual(participation?.payload.actedIds, []);
  } finally {
    store.close();
  }
  table.action(bea, "c", "Me acerco a la reja");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[4].inputs[0], { ...table.seen[1].inputs[0], carriedOver: true });
  assert.deepEqual(table.seen[4].inputs.map(({ id }) => id), ["m3", "m5"]);
  assert.equal(table.seen[4].inputs[0].clarification?.originalText, originalText);
  assert.equal(table.seen[4].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.deepEqual(table.state().submitted, []);
});

test("a message skipped on two completed beats expires without another message from its seat", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    decision: "advance", consumedInputIds: [inputs.at(-1)!.id], intents: [],
  }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "old", "Tomo la poción.");
  table.action(bea, "first", "Busco a Ilse.");
  await table.until(({ turn }) => turn === 2);
  table.action(bea, "second", "La encontramos.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[1].inputs[0].carriedOver, true);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().actions.length, 3);
});

for (const boundary of ["scene", "combat", "downed"] as const) {
  test(`buffered exploration input is dropped after a ${boundary} boundary`, async (t) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const table = hostedBeats(t, async () => {
      await gate;
      return { decision: "advance", consumedInputIds: ["m2"], intents: [] };
    }, 2);
    const ana = table.join("Ana");
    const bea = table.join("Bea");
    const character = table.player(ana).panels.character;
    table.action(ana, "old", "Ataco al Sereno.");
    table.action(bea, "resolve", "Esperá.");
    table.action(ana, "in-flight", "Ahora sí, ataco.");
    const store = new SqliteCanonLog(table.path, d20Ruleset);
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    try {
      if (boundary === "scene") {
        store.record({ type: "travel", sceneId: "yard", routeId: "walk", actorIds: ["hero_1", "hero_2"], cause: { sourceId: "test" } }, ctx);
      } else if (boundary === "combat") {
        store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }] }, ctx);
        store.record({ type: "end_combat", reason: "ended" }, ctx);
      } else {
        store.record({ type: "set_sheet", playerId: character.id, sheet: { ...character, hp: 0, caido: true } }, ctx);
      }
    } finally {
      store.close();
      release();
    }
    await table.until(({ turn }) => turn === 2);
    assert.deepEqual(table.state().submitted, []);
    assert.equal(table.state().actions.length, 3);
  });
}

test("an action received after travel commits but before narration finishes reaches the next beat", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, ({ inputs }) => inputs[0].id === "m1" ? {
    consumedInputIds: ["m1"],
    intents: [{ id: "walk", kind: "travel", actor: "hero_1", span: "Entro a la sala.", routeId: "walk" }],
  } : { intents: [] }, 2, 30_000, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "travel", "Entro a la sala.");
    table.action(bea, "old-scene", "Enciendo el farol.");
    await table.until(({ sceneId }) => sceneId === "inside");
    assert.equal(table.state().phase, "resolving");
    assert.deepEqual(table.action(ana, "new-scene", "Miro las cadenas."),
      { accepted: true, kind: "action", turn: 1, inputId: "new-scene" });
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.state().submitted, ["hero_1"]);
  table.action(bea, "follow-up", "Me acerco a Ana.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ text }) => text), ["Miro las cadenas.", "Me acerco a Ana."]);
});

test("runtime 2 records off-turn combat asides once without passing or planning the active turn", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async () => {
    await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }, { id: "hero_2", initiative: 10 }] },
      ctx);
    store.record({ type: "next_turn" }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  assert.equal(table.state().combat.currentActor, "hero_1");
  assert.equal(table.player(ana).canAside, false);
  assert.equal(table.player(bea).canAside, true);
  assert.equal(table.player(bea).canAct, false);
  assert.deepEqual(table.action(bea, "aside", "¡Cuidado!"), { accepted: true, kind: "action", turn, inputId: "aside" });
  await table.restart();
  table.action(bea, "aside", "¡Cuidado!");
  assert.throws(() => table.action(bea, "aside", "Otro mensaje"), { status: 409 });
  table.submit(bea, "¡A tu izquierda!", "legacy-aside");
  await table.restart();
  table.submit(bea, "¡A tu izquierda!", "legacy-aside");
  assert.throws(() => table.submit(bea, "Otro mensaje", "legacy-aside"), { status: 409 });
  assert.deepEqual(table.state().actions.map(({ text }) => text), ["¡Cuidado!", "¡A tu izquierda!"]);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().turn, turn);
  assert.equal(table.state().combat.currentActor, "hero_1");
  assert.equal(table.seen.length, 0);
  try {
    table.action(ana, "action", "Me defiendo.");
    assert.equal(table.state().phase, "resolving");
    assert.equal(table.player(bea).canAside, true);
    table.action(bea, "mid-turn", "¡Atrás tuyo!");
    assert.equal(table.state().turn, turn);
    assert.equal(table.state().actions.at(-1)?.text, "¡Atrás tuyo!");
  } finally {
    release();
  }
  await table.until((state) => state.turn > turn);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs), [[{ seat: "hero_1", text: "Me defiendo." }]]);
});

test("an empty selection does not bypass declaration coverage for a hosted combat action", async (t) => {
  const text = "Uso Embestida sobre Bea.";
  let attempts = 0;
  const table = hostedBeats(t, () => ({
    consumedInputIds: [],
    intents: ++attempts === 1 ? [] : [
      { id: "charge", kind: "skill", actor: "hero_1", span: text, abilityId: "embestida", targetId: "hero_2" },
    ],
  }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }, { id: "hero_2", initiative: 10 }] }, ctx);
    store.record({ type: "next_turn" }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  assert.equal(table.state().combat.currentActor, "hero_1");
  table.action(ana, "charge", text);
  await table.until((state) => state.turn > turn);
  assert.deepEqual(table.seen.map(({ inputs, mustAdvance }) => ({ inputs, mustAdvance })), [
    { inputs: [{ seat: "hero_1", text }], mustAdvance: true },
    { inputs: [{ seat: "hero_1", text }], mustAdvance: true },
  ]);
});

test("runtime 2 marks a movement-only continuation without changing the next initiative actor", async (t) => {
  const table = hostedBeats(t, () => ({ intents: [
    { id: "step", kind: "move_local", actor: "hero_1", span: "Doy un paso atrás.", zone: "lejos" },
  ] }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    const raider = createMonster("E", { id: "raider", name: "la criatura que embiste la puerta", zone: "cuerpo_a_cuerpo" });
    store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      { id: "hero_1", isPlayer: true, agi: 1 }, { id: "hero_2", isPlayer: true, agi: 1 },
      { id: "raider", isPlayer: false, agi: raider.agi, monster: raider },
    ] } }, ctx);
    store.record({ type: "start_combat", order: [
      { id: "hero_1", initiative: 20 }, { id: "hero_2", initiative: 15 }, { id: "raider", initiative: 10 },
    ], resume: { actor: "hero_1", round: 1 } }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  table.action(ana, "step", "Doy un paso atrás.");
  await table.until((state) => state.turn === turn + 1);
  const state = table.state();
  assert.equal(state.turnOrder?.current?.id, "hero_1");
  assert.equal(state.turnOrder?.next?.id, "hero_2");
  assert.equal(state.turnOrder?.order.find(({ id }) => id === "raider")?.name, "la criatura");
  assert.doesNotMatch(state.turnOrder?.text ?? "", /embiste la puerta/u);
  assert.match(state.narration.at(-1)?.text ?? "", /Ana, seguís en el mismo turno de iniciativa\. Todavía te queda la acción\./u);
});

test("runtime 2 refuses a combat move sent after its own turn timed out but keeps later asides", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fought = false;
  const table: ReturnType<typeof hostedBeats> = hostedBeats(t, () => {
    if (!fought) {
      fought = true;
      const store = new SqliteCanonLog(table.path, d20Ruleset);
      try {
        const ctx = { sessionId: table.sessionId, actor: "dm" };
        const raider = createMonster("E", { id: "raider", name: "Saqueador", zone: "cuerpo_a_cuerpo" });
        store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
          { id: "hero_1", isPlayer: true, agi: 1 }, { id: "hero_2", isPlayer: true, agi: 1 },
          { id: "raider", isPlayer: false, agi: raider.agi, monster: raider },
        ] } }, ctx);
        store.record({ type: "start_combat", order: [
          { id: "hero_1", initiative: 20 }, { id: "raider", initiative: 15 }, { id: "hero_2", initiative: 10 },
        ] }, ctx);
        store.record({ type: "next_turn" }, ctx);
      } finally {
        store.close();
      }
    }
    return { intents: [] };
  }, 2, 400, async () => {
    if (table.state().combat.currentActor !== "hero_1") await gate;
  });
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "look", "Miro el jardín.");
  table.action(bea, "wait", "Espero.");
  await table.until(({ combat, phase }) => combat.currentActor === "hero_1" && phase === "waiting");
  const missed = table.state().turn;
  try {
    await table.until(({ combat, phase }) => phase === "resolving" && combat.active && combat.currentActor !== "hero_1");
    assert.equal(table.state().turn, missed);
    assert.equal(table.player(ana).canAside, false);
    assert.throws(() => table.action(ana, "flee", "Cargo a Bea y huyo hacia la Bóveda.", missed),
      { status: 409, message: /deadline has passed/ });
    assert.throws(() => table.submit(ana, "Huyo hacia la Bóveda.", "legacy-flee"), { status: 409, message: /deadline has passed/ });
  } finally {
    release();
  }
  await table.until(({ turn, phase }) => turn > missed && phase === "waiting");
  assert.notEqual(table.state().combat.currentActor, "hero_1");
  assert.throws(() => table.action(ana, "stale", "Huyo hacia la Bóveda.", missed), { status: 409, message: /deadline has passed/ });
  assert.equal(table.player(ana).canAside, true);
  assert.deepEqual(table.action(ana, "aside", "¡Aguantá, Bea!"),
    { accepted: true, kind: "action", turn: table.state().turn, inputId: "aside" });
  assert.deepEqual(table.state().actions.map(({ text }) => text), ["Miro el jardín.", "Espero.", "¡Aguantá, Bea!"]);
  assert.ok(table.state().narration.some(({ text }) => text === "Se agotó el tiempo de este turno."));
  await table.restart();
  assert.throws(() => table.action(ana, "stale-after-restart", "Huyo.", missed), { status: 409, message: /deadline has passed/ });
});

test("runtime 2 tells the table when a seat named silent by the exploration timeout posts while the beat resolves", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let narrations = 0;
  const table = hostedBeats(t, () => ({ intents: [] }), 2, 150, async () => {
    if (++narrations === 1) await gate;
  });
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const late = "Reina, ¿la runa partida es una de las exteriores?";
  table.action(ana, "look", "Sostengo las runas exteriores.");
  try {
    await table.until(({ phase }) => phase === "resolving");
    assert.deepEqual(table.action(bea, "late", late), { accepted: true, kind: "action", turn: 1, inputId: "late" });
  } finally {
    release();
  }
  await table.until(({ turn }) => turn > 1);
  const notes = table.state().narration.filter(({ kind }) => kind === "table").map(({ text }) => text);
  assert.deepEqual(notes, [
    "Se agotó el tiempo de exploración. Sin respuesta: Bea.",
  ]);
  await table.until(({ turn }) => turn > 2);
  assert.ok(table.seen[1].inputs.some(({ text }) => text === late));
});

test("runtime 2 restores the quiet window and never extends it past the collection deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ intents: [] }), 2, 300);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "¡Qué oscuro!");
  const deadline = table.state().deadline;
  assert.equal(table.state().settling, true);
  t.mock.timers.tick(100);
  table.action(bea, "first", "Espero a Ana.");
  t.mock.timers.tick(100);
  await table.restart();
  assert.equal(table.seen.length, 0);
  assert.equal(table.state().deadline, deadline);
  assert.equal(table.state().settling, true);
  table.action(ana, "follow-up", "Enciendo el farol.");
  t.mock.timers.tick(99);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(table.seen[0].inputs.map(({ id }) => id), ["m1", "m2", "m3"]);
  assert.equal(table.seen[0].mustAdvance, true);
  assert.equal(table.state().settling, false);
});

test("runtime 2 closes a burst after the table's quiet instead of waiting for every seat", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  table.action(ana, "banter", "¡Qué frío hace acá!");
  assert.equal(table.state().settling, true);
  t.mock.timers.tick(tablePacing.defaultQuietMs - 1);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(table.seen.map(({ inputs, mustAdvance }) => [inputs.map(({ id }) => id), mustAdvance]), [[["m1"], false]]);
});

test("runtime 2 holds a burst while another seat types, up to the hard cap", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "¿Y ahora qué?");
  t.mock.timers.tick(1_000);
  table.activity(bea, "typing");
  assert.deepEqual(table.player(ana).composing, [{ playerId: "hero_2", kind: "typing" }]);
  assert.deepEqual(table.player(bea).composing, []);
  for (let at = 3_000; at < tablePacing.hardCapMs; at += 2_000) {
    t.mock.timers.tick(2_000);
    table.activity(bea, "typing");
    assert.equal(table.seen.length, 0, `still held at ${at} ms`);
  }
  t.mock.timers.tick(999);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.equal(table.seen.length, 1);
  assert.equal(table.seen[0].mustAdvance, false);
});

test("runtime 2 keeps a burst open for a seat still typing when the last seat passes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "Esperen, que les cuento algo…");
  table.activity(ana, "typing");
  table.ready(bea, "pass");
  t.mock.timers.tick(tablePacing.allSpokenQuietMs);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(tablePacing.typingTtlMs - tablePacing.allSpokenQuietMs);
  assert.equal(table.seen.length, 1);
});

test("runtime 2 lets the narrator chime in from free cues after a burst the Brain lets ride, without touching canon", async (t) => {
  const freeCues = ["Martillazos de obreros a lo lejos."];
  const table = hostedBeats(t, ({ inputs }) => inputs.some(({ text }) => text.includes("Abro"))
    ? { decision: "advance", intents: [] } : { decision: "wait", consumedInputIds: [], intents: [] }, 1, 30_000, undefined, kit(),
  (init) => ({ ...createDefaultContextSystem(init), chimeInCues: () => ({ freeCues }) }));
  const ana = table.join("Ana");
  const before = table.state();
  table.action(ana, "banter", "¡Qué noche más fría!");
  await table.until(({ narration }) => narration.some(({ text }) => text === chimeText));
  assert.deepEqual(table.chimes, [{ lastNarration: before.narration.at(-1)?.text,
    tableTalk: [{ speaker: "Ana", text: "¡Qué noche más fría!" }], freeCues }]);
  assert.equal(table.state().turn, before.turn);
  assert.equal(table.state().rollCursor, before.rollCursor);
  const chime = table.player(ana).narration.find(({ text }) => text === chimeText);
  assert.equal(chime?.kind, "dm");
  table.action(ana, "act", "Abro la puerta de la posada.");
  await table.until(({ turn }) => turn === before.turn + 1);
  assert.equal(table.chimes.length, 1, "a burst the Brain resolves gets no chime-in");
});

test("a held beat stays silent and keeps its messages across restart until a follow-up", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => inputs.length > 1 ? { decision: "advance", intents: [] }
    : { decision: "wait", consumedInputIds: [], intents: [] }, 1);
  const db = new DatabaseSync(table.path, { readOnly: true });
  t.after(() => db.close());
  const journal = () => JSON.parse(String(db.prepare("SELECT journal FROM turn_journal WHERE turn = 1").get()?.journal));
  const holdReasons = [{ decision: "wait", consumedInputIds: [] }];
  const ana = table.join("Ana");
  const before = table.state();
  table.action(ana, "first", "¿Qué hacemos?");
  await table.until(({ phase }) => table.seen.length > 0 && phase === "waiting");
  assert.equal(table.state().turn, 1);
  assert.equal(table.state().cursor, before.cursor);
  assert.equal(table.state().rollCursor, before.rollCursor);
  assert.ok(table.state().deadline);
  assert.equal(journal().held, true);
  assert.deepEqual(journal().holdReasons, holdReasons);
  await table.restart();
  assert.equal(table.seen.length, 1);
  table.action(ana, "next", "Miro el camino");
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m1", "m2"]);
  assert.equal(journal().held, undefined);
  assert.deepEqual(journal().holdReasons, holdReasons);
});

test("the collection deadline forces a held beat to advance even if the Brain asks to wait again", async (t) => {
  const table = hostedBeats(t, ({ inputs, mustAdvance }) => ({ decision: "wait", intents: [],
    ...(mustAdvance && { dispositions: [{ input: 0, span: inputs[0].text, status: "held", reason: "La decisión sigue en manos del grupo." }] }),
  }), 1, 600);
  const ana = table.join("Ana");
  table.action(ana, "first", "¿Qué hacemos?");
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen.map(({ mustAdvance }) => mustAdvance), [false, true]);
  assert.deepEqual(table.seen[0].inputs, table.seen[1].inputs);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().deadline, null);
});

test("a planner failure retries the same beat without losing messages that arrived during resolution", async (t) => {
  let release!: () => void;
  const abandoned = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const table = hostedBeats(t, async () => {
    calls++;
    if (calls === 1) {
      await abandoned;
      throw new Error("The abandoned plan's failure is not the beat's.");
    }
    if (calls === 2) throw new Error("Brain unavailable");
    return { intents: [] };
  }, 1, 150);
  const ana = table.join("Ana");
  try {
    table.action(ana, "first", "Tomo el farol");
    await table.until(({ phase }) => phase === "resolving");
    table.action(ana, "late", "Miro la reja");
    await table.until(({ phase }) => phase === "retryable");
  } finally {
    release();
  }
  table.retry(ana);
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m1", "m2"]);
  assert.deepEqual(table.seen[2].inputs, table.seen[1].inputs);
  assert.equal(calls, 3);
  assert.deepEqual(table.state().submitted, []);
});

test("runtime 2 outside combat: a message sent while the Brain plans joins that beat instead of landing late", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs.length === 2) await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "look", "Miro la reja.");
    table.action(bea, "listen", "Escucho detrás de la puerta.");
    await table.until(({ phase }) => phase === "resolving");
    table.action(ana, "touch", "Toco el candado.");
    await table.until(() => table.seen.length === 2);
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs.map(({ id }) => id)), [["m1", "m2"], ["m1", "m2", "m3"]]);
  assert.deepEqual(table.state().narration.filter(({ kind }) => kind === "table"), []);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().narration.filter(({ kind }) => kind === "dm").length, 2, "the opening and one reply");
});

async function lineDuringNarration(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const settle = async (reached: () => boolean) => {
    for (let i = 0; i < 500 && !reached(); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(reached());
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "look", "Miro la reja.");
  table.action(bea, "listen", "Escucho detrás de la puerta.");
  t.mock.timers.tick(tablePacing.allSpokenQuietMs);
  await settle(() => table.seen.length === 1);
  t.mock.timers.tick(tablePacing.replanWindowMs);
  table.action(ana, "touch", "Toco el candado.");
  t.mock.timers.tick(tablePacing.hardCapMs);
  return { table, ana, bea, settle, narrate: async () => {
    release();
    await settle(() => table.state().turn === 2);
  } };
}

test("runtime 2 gives a line sent while the beat resolves the table's quiet after the narration lands", async (t) => {
  const { table, settle, narrate } = await lineDuringNarration(t);
  await narrate();
  t.mock.timers.tick(tablePacing.defaultQuietMs - 1);
  await settle(() => true);
  assert.equal(table.seen.length, 1, "the next beat waits for the table to read the narration");
  t.mock.timers.tick(1);
  await settle(() => table.seen.length === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m3"]);
});

test("runtime 2 holds the story until every seat playing the narration has heard it", async (t) => {
  const { table, bea, settle, narrate } = await lineDuringNarration(t);
  table.listening(bea, "heard");
  await narrate();
  for (let at = 0; at < 21_000; at += 3_000) {
    table.listening(bea, "playing");
    t.mock.timers.tick(3_000);
    await settle(() => true);
    assert.equal(table.seen.length, 1, `still listening at ${at + 3_000} ms`);
  }
  table.listening(bea, "heard");
  t.mock.timers.tick(tablePacing.heardQuietMs - 1);
  await settle(() => true);
  assert.equal(table.seen.length, 1, "the listener gets a moment to answer");
  t.mock.timers.tick(1);
  await settle(() => table.seen.length === 2);
});

test("runtime 2 reopens a planning beat at most maxReplans times, then later messages carry over", async (t) => {
  const gates: (() => void)[] = [];
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") await new Promise<void>((resolve) => gates.push(resolve));
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "a1", "Miro la reja.");
  table.action(bea, "b1", "Escucho.");
  for (let reply = 0; reply <= tablePacing.maxReplans; reply++) {
    await table.until(({ phase }) => phase === "resolving" && gates.length === reply + 1);
    table.action(reply % 2 ? bea : ana, `more-${reply}`, `Sigo mirando (${reply}).`);
  }
  for (const open of gates) open();
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.seen.length, tablePacing.maxReplans + 1);
  assert.deepEqual(table.seen.at(-1)!.inputs.map(({ id }) => id), ["m1", "m2", "m3", "m4"]);
  assert.deepEqual(table.state().narration.filter(({ kind }) => kind === "table"), []);
  table.action(bea, "b2", "Espero.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen.at(-1)!.inputs.map(({ id }) => id), ["m5", "m6"]);
});

test("a clarification reply by option label can resolve the original action", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja.";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    ...(inputs[0].text === originalText ? { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } } : { intents: [intent] }),
  }), 1);
  const ana = table.join("Ana");
  table.action(ana, "ask", originalText);
  await table.until(({ turn }) => turn === 2);
  table.action(ana, "choice", "A Ilse");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen.length, 2);
  assert.equal(table.seen[1].inputs[0].clarification?.originalText, originalText);
  assert.equal(table.seen[1].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("Bajo el musgo hay un pestillo")));
});

test("copying the displayed clarification label resolves the action without a hold", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja.";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    ...(inputs[0].text === originalText ? { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } } : { intents: [intent] }),
  }), 1);
  const ana = table.join("Ana");
  table.action(ana, "ask", originalText);
  await table.until(({ turn }) => turn === 2);
  const label = table.player(ana).narration.map(({ text }) => text.match(/1\) (.+?) 2\)/u)?.[1]).find(Boolean);
  assert.equal(label, "A la herbolaria");
  await table.restart();
  table.action(ana, "choice", label);
  await table.until(({ turn }) => turn === 3);
  const reply = table.player(ana).narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(reply, /Bajo el musgo hay un pestillo/u);
  assert.doesNotMatch(reply, /Me quedó algo pendiente/u);
  assert.equal(table.seen.length, 2);
});

test("hosted travel consent survives a follow-up that obtains the promised handoff", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const first = "¿Puede bajar con la carta?";
  const followup = "¿Podés bajar ahora y darnos la carta?";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => text === departure ? {
      id: "travel", kind: "travel", actor: seat, span: text, routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }],
    } : {
      id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "known", answerId: "constancia",
    }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.submit(bea, first, "first");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, followup, "followup");
  table.ready(ana, "ready");
  await table.until(({ turn }) => turn >= 3);
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
  } finally {
    canon.close();
  }
  await table.until(({ sceneId }) => sceneId === "inside");
});

test("a departure that waits for its handoff passes the trip's time when the party finally crosses", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const rephrased = "Apenas tengamos la carta, cruzamos.";
  const detour = "Probemos el pasaje tapiado.";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => text === departure || text === rephrased ? {
      id: "travel", kind: "travel", actor: seat, span: text, routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }],
    } : text === detour ? {
      id: "detour", kind: "travel", actor: seat, span: text, routeId: "walled_passage",
    } : {
      id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "known", answerId: "constancia",
    }),
    ...(inputs.some(({ text, carriedOver }) => text === departure && !carriedOver)
      && { tableActions: { passTime: { minutes: 12, reason: "Cruzar el canal" } } }),
    ...(inputs.some(({ text }) => text === detour) && { tableActions: { passTime: { minutes: 30, reason: "El pasaje" } } }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.submit(bea, "¿Puede bajar con la carta?", "first");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, rephrased, "rephrased");
  table.ready(bea, "ready-rephrased");
  await table.until(({ turn }) => turn === 3);
  table.submit(bea, detour, "detour");
  table.ready(ana, "ready-detour");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, "¿Podés bajar ahora y darnos la carta?", "followup");
  table.ready(ana, "ready");
  await table.until(({ sceneId }) => sceneId === "inside");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    const events = canon.read();
    assert.deepEqual(events.flatMap((event) => event.type === "time_passed" ? [event.payload.minutes] : []), [12]);
    assert.equal(replay(events, d20Ruleset).sceneWorld!.tables.minute, 12);
  } finally {
    canon.close();
  }
});

async function hostedPropDeparture(t: TestContext, extra: string) {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
    releases: [{ topologyId: "dique", sceneId: "yard" }] };
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria les entrega una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const condition = `Con la carta sellada en mano${extra}`;
  const departure = `${condition}, vamos a la Sala de cadenas.`;
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === departure ? { kind: "travel", routeId: "walk", departureCondition: [{ kind: "item_received", clueId: "latch" },
        ...(extra ? [{ kind: "feature_changed" as const, featureId: "lantern", state: "lit" }] : [])] }
        : { kind: "handoff", clueId: "latch", fromId: "herbalist", targetId: seat }),
    })),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.ready(bea, "pass");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, "Ilse, pasame la carta sellada.", "handoff");
  table.ready(ana, "ready");
  await table.until(({ turn }) => turn >= 3);
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
    assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
  } finally {
    canon.close();
  }
  if (extra) {
    await table.until(({ phase }) => phase === "waiting");
    assert.equal(table.state().sceneId, "yard");
  } else {
    await table.until(({ sceneId }) => sceneId === "inside");
  }
}

test("a prop transfer on the follow-up fulfills a hosted standing departure", (t) => hostedPropDeparture(t, ""));

test("a prop transfer cannot fulfill a compound hosted standing departure", (t) =>
  hostedPropDeparture(t, " y el farol encendido"));

for (const dependency of [false, true]) {
  test(dependency ? "a hosted retry cannot discard another traveler's rejected dependency" :
    "standing travel waits for both travelers' separate conditions", async (t) => {
    const campaign = kit();
    campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
      releases: [{ topologyId: "dique", sceneId: "yard" }] };
    if (dependency) {
      const feature = campaign.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!;
      feature.states.push("ready");
      feature.transitions = [
        { id: "prime", from: "unlit", to: "ready", action: "Preparar el farol" },
        { id: "light", from: "ready", to: "lit", action: "Encender el farol" },
      ];
    }
    const letter = "Con la carta en mano, cruzamos.";
    const lantern = dependency ? "Enciendo el farol. Con la carta en mano, cruzamos." : "Con el farol encendido, cruzamos.";
    const table = hostedBeats(t, ({ inputs }) => ({
      intents: inputs.flatMap(({ seat, text }): TurnPlanIntent[] => {
        const of = { actor: seat, span: text };
        if (text === letter) return [{ ...of, id: "letter-trip", kind: "travel", routeId: "walk", sharedDeparture: true,
          departureCondition: [{ kind: "item_received", clueId: "latch" }] }];
        if (text === lantern) return [
          ...(dependency ? [{ ...of, span: "Enciendo el farol.", id: "light", kind: "interact" as const,
            featureId: "lantern", transitionId: "light" }] : []),
          { ...of, id: "lantern-trip", kind: "travel", routeId: "walk", sharedDeparture: true,
            ...(dependency ? { span: letter, departureCondition: [{ kind: "item_received", clueId: "latch" }], dependsOn: ["light"] }
              : { departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit" }] }) },
        ];
        if (text === "Pasame la carta.") return [{ ...of, id: "transfer", kind: "handoff", clueId: "latch", fromId: "herbalist", targetId: seat }];
        if (text === "Cruzamos.") return [{ ...of, id: "retry", kind: "travel", routeId: "walk" }];
        if (text === "Preparo el farol.") return [{ ...of, id: "prime", kind: "interact", featureId: "lantern", transitionId: "prime" }];
        return [{ ...of, id: "light-now", kind: "interact", featureId: "lantern", transitionId: "light" }];
      }).sort((a, b) => Number(a.kind === "travel") - Number(b.kind === "travel")),
    }), 2, 30_000, undefined, campaign);
    const ana = table.join("Ana");
    const bea = table.join("Bea");
    table.submit(ana, letter, "letter");
    table.submit(bea, lantern, "lantern");
    await table.until(({ turn }) => turn === 2);
    table.submit(ana, "Pasame la carta.", "transfer");
    if (dependency) table.submit(bea, "Cruzamos.", "retry");
    else table.ready(bea, "pass");
    await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
    assert.equal(table.state().sceneId, "yard");
    const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
    try {
      assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
      assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
    } finally {
      canon.close();
    }
    if (dependency) {
      table.ready(ana, "pass-prime");
      table.submit(bea, "Preparo el farol.", "prime");
      await table.until(({ turn, phase }) => turn >= 4 && phase === "waiting");
      assert.equal(table.state().sceneId, "yard");
    }
    table.ready(ana, "pass-light");
    table.submit(bea, "Enciendo el farol.", "light");
    await table.until(({ sceneId }) => sceneId === "inside");
  });
}

test("a pending shared crossing does not wait for its own follower links after a handoff", async (t) => {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
    releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => {
      const base = { actor: seat, span: text };
      if (text === "Pasame la carta.") return { ...base, id: "transfer", kind: "handoff", clueId: "latch",
        fromId: "herbalist", targetId: seat };
      if (text === "Con la carta, cruzamos juntos.") return { ...base, id: "lead", kind: "travel", routeId: "walk",
        sharedDeparture: true, departureCondition: [{ kind: "item_received", clueId: "latch" }] };
      return { ...base, id: "follow", kind: "travel", routeId: "walk", sharedDeparture: true, dependsOn: ["lead"] };
    }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "Con la carta, cruzamos juntos.", "lead");
  table.submit(bea, "Te sigo.", "follow");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(ana, "Pasame la carta.", "transfer");
  table.ready(bea, "pass");
  await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
    await table.until(({ sceneId }) => sceneId === "inside");
    assert.equal(canon.read().filter(({ type }) => type === "scene_traveled").length, 1);
  } finally {
    canon.close();
  }
});

test("a delivered handoff does not start a departure round while a stay veto remains", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const stay = "Me quedo acá.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === stay).map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === stay ? { kind: "stay" }
        : text === departure ? { kind: "travel", routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }] }
        : { kind: "talk", npcId: "herbalist", dialogueKind: "known", answerId: "constancia" }),
    })),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "¿Puede bajar con la carta?", "promise");
  table.submit(bea, stay, "stay");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, departure, "departure");
  table.ready(bea, "pass-departure");
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "¿Podés bajar ahora y darnos la carta?", "handoff");
  table.ready(bea, "pass-handoff");
  await table.until(({ turn }) => turn >= 4 && table.state().phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
  } finally {
    canon.close();
  }
  assert.equal(table.state().sceneId, "yard");
  assert.equal(table.state().turn, 4);
});

test("a hosted letter handoff cannot carry travel past a failed stakes prerequisite", async (t) => {
  const campaign = checkKit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const check = "Fuerzo el farol.";
  const departure = "Con la carta en mano y el farol encendido, vamos a la Sala de cadenas.";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === check ? { kind: "check", checkId: "forzar" }
        : text === departure ? { kind: "travel", routeId: "walk", departureCondition: [
          { kind: "item_received", npcId: "herbalist", answerId: "constancia" },
          { kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "hero_3" },
        ], dependsOn: ["hero_3"] }
        : { kind: "talk", npcId: "herbalist", dialogueKind: "known", answerId: "constancia" }),
    })).sort((a, b) => Number(a.kind === "travel") - Number(b.kind === "travel")),
  }), 3, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const cai = table.join("Caio");
  table.submit(ana, departure, "departure");
  table.submit(bea, "¿Puede bajar con la carta?", "promise");
  table.submit(cai, check, "check");
  await table.until(({ turn }) => turn === 2);
  table.ready(ana, "pass-ana");
  table.submit(bea, "¿Podés bajar ahora y darnos la carta?", "handoff");
  table.ready(cai, "pass-cai");
  await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
    assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
  } finally {
    canon.close();
  }
  assert.equal(table.state().sceneId, "yard");
});

test("runtime 2 retries a crossing narration Terra could not deliver after restart without paying the travel reward twice", async (t) => {
  const campaign = kit();
  const topology = campaign.kit.topologies[0];
  const quote = "El puente es suyo.";
  topology.routes.find(({ id }) => id === "walk")!.crossing =
    `La guardiana baja las cadenas: «${quote}». El paso queda abierto.`;
  topology.openEnded = true;
  topology.jobRewards = [{ id: "survey", routeIds: ["walk"], npcId: "guard", amount: 24, proof: "el mapa del canal" }];
  const dir = mkdtempSync(join(tmpdir(), "astarion-crossing-retry-"));
  const path = join(dir, "game.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audit: Record<string, unknown>[] = [];
  let unavailable = true;
  let planCalls = 0;
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        planCalls++;
        const inputs = payload.inputs as { seat: string; text: string }[];
        const intents = inputs.map(({ seat, text }, i): TurnPlanIntent => ({
          id: `go${i}`, kind: "travel", actor: seat, span: text, routeId: "walk", sharedDeparture: true,
        }));
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      if (!payload.beats) return { text: "" };
      const draft = goodDraft(payload);
      draft.callback = null;
      if (payload.invitation?.destination) draft.invitation = payload.invitation.question;
      if (unavailable) throw new Error("Terra offline");
      return { text: JSON.stringify(draft) };
    },
  };
  const host = { strictNarration: true };
  let game = new MultiplayerGame(model, "crossing-retry", path, (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  }, host);
  const state = () => game.state(0, 0, 0, null);
  const until = async (phase: "retryable" | "waiting", turn: number) => {
    for (let i = 0; i < 300; i++) {
      const current = state();
      if (current.phase === phase && current.turn === turn) return current;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`Expected turn ${turn} to be ${phase}; got turn ${state().turn} ${state().phase}`);
  };
  const travelAndReward = () => {
    const store = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
    try {
      return store.read().filter((event) => event.type === "scene_traveled"
        || (event.type === "inventory_set" && event.payload.itemId === "coins")
        || (event.type === "quest_set" && event.payload.questId === "job_reward_survey"));
    } finally { store.close(); }
  };
  try {
    const ana = game.join("Ana", "guerrero");
    const bea = game.join("Bea", "sanador");
    const openingCursor = state().cursor;
    game.submit(ana.token, 1, "Cruzamos juntos a la Sala de cadenas.");
    game.submit(bea.token, 1, "Cruzo con Ana a la Sala de cadenas.");
    const paused = await until("retryable", 1);
    assert.equal(paused.paused, true);
    assert.equal(paused.sceneId, "inside");
    assert.ok(!paused.narration.some(({ kind, cursor }) => kind === "dm" && cursor > openingCursor));
    assert.ok(audit.some(({ event }) => event === "narration_fallback"));
    const before = travelAndReward();
    assert.deepEqual(before.map(({ type }) => type), ["scene_traveled", "inventory_set", "inventory_set", "quest_set"]);
    await game.close();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT json_type(journal, '$.narrationPending') AS pending FROM turn_journal WHERE turn = 1")
        .get()?.pending, "object");
    } finally { db.close(); }
    const committedPlanCalls = planCalls;
    unavailable = false;
    game = new MultiplayerGame(model, "crossing-retry", path, (event) => audit.push(event), undefined, host);
    game.setPaused(false);
    game.retry(ana.token, 1);
    const resumed = await until("waiting", 2);
    const published = resumed.narration.filter(({ kind, turn, cursor }) => kind === "dm" && turn === 1 && cursor > openingCursor);
    assert.equal(published.length, 1);
    assert.ok(published[0].text.includes(`«${quote}».`));
    assert.match(published[0].text, /24 po/u);
    assert.equal(planCalls, committedPlanCalls);
    assert.deepEqual(travelAndReward(), before);
  } finally { await game.close(); }
});
