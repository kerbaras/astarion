import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene, replay } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel, Reply } from "@astarion/brain/model";
import { configureLangfuse } from "@astarion/brain/langfuse";
import { MultiplayerGame } from "../src/multiplayer.js";
import type { MessageReply } from "@astarion/brain/turn-plan";
import { sluiceKit } from "@astarion/brain/test/sluice-fixtures";

test("a hosted runtime 2 roll timeout forfeits only that attempt and narrates the rest of the beat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-"));
  const path = join(dir, "game.sqlite");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });

  let plans = 0;
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      plans++;
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan", args: { intents: [
            { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
            { id: "light", kind: "interact", actor: "hero_2", span: "prendo el farol", featureId: "lantern", transitionId: "light" },
          ] },
        }],
      };
    },
  };
  const game = new MultiplayerGame(model, "timeout", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign: sluiceKit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  const state = () => game.state(0, 0, 0, null);
  game.submit(lena.token, 1, "fuerzo la puerta");
  game.submit(tomas.token, 1, "prendo el farol");
  t.mock.timers.tick(250);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const suspended = state();
  assert.deepEqual(suspended.pendingRolls.map(({ playerId }) => playerId), [lena.playerId]);
  assert.equal(suspended.turn, 1);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  assert.equal(replay(canon.read()).sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");

  t.mock.timers.tick(1_000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const after = state();
  const events = canon.read();
  const projection = replay(events);
  const actionStatus = (playerId: string) => [...projection.actions.values()].find((action) => action.playerId === playerId)?.status;
  assert.equal(actionStatus(tomas.playerId), "resolved");
  assert.equal(actionStatus(lena.playerId), "rejected");
  assert.equal(projection.rolls.get(suspended.pendingRolls[0].rollId)?.status, "cancelled");
  assert.ok(!events.some(({ type }) => type === "roll_answered"));
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("door")?.state, "locked");
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  const director = events.find((event): event is Extract<CanonEvent, { type: "exploration_turn_completed" }> =>
    event.type === "exploration_turn_completed");
  assert.deepEqual(director?.payload.actedIds, [tomas.playerId]);
  assert.deepEqual(after.pendingRolls, []);
  assert.equal(after.turn, 2);
  assert.equal(plans, 1);
  for (const { token } of [lena, tomas]) {
    const outcome = game.playerState(suspended.cursor, 0, 0, token).narration
      .filter(({ kind }) => kind === "dm").map(({ text }) => text).join("\n");
    assert.match(outcome, /tirada de Lena .* quedó sin respuesta/i);
    assert.match(outcome, /Tomás (?:consigue|logra completar la maniobra:) encender el farol/i);
  }
});

async function waitForHostedRollExpiry(game: MultiplayerGame, roller: string) {
  let sawRoll = false;
  for (let i = 0; i < 300; i++) {
    const state = game.state(0, 0, 0, null);
    assert.notEqual(state.phase, "retryable", state.narration.at(-1)?.text);
    if (state.turn === 2) {
      assert.ok(sawRoll, "Expected the beat to suspend for a roll before advancing");
      return;
    }
    sawRoll ||= state.phase === "waiting" && state.pendingRolls[0]?.playerId === roller;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("The hosted roll did not expire");
}

test("a hosted runtime 2 submission resolves when its fallback applies after its roll expires", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-fallback-"));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      return {
        text: "",
        calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
          { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
          { id: "light", kind: "interact", actor: "hero_1", span: "prendo el farol", featureId: "lantern",
            transitionId: "light", fallbackFor: { intentId: "force" } },
        ] } }],
      };
    },
  };
  const game = new MultiplayerGame(model, "timeout-fallback", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign: sluiceKit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  game.submit(lena.token, 1, "fuerzo la puerta; si no puedo, prendo el farol");
  game.message(tomas.token, { kind: "ready", turn: 1, inputId: "ready" });
  await waitForHostedRollExpiry(game, lena.playerId);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  const projection = replay(canon.read());
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  assert.equal(projection.actions.get(`turn-1-${lena.playerId}`)?.status, "resolved");
});

async function assertExpiredCheckDoesNotAdvanceScenePressure(t: TestContext, followUp?: string) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-pressure-"));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      return {
        text: "",
        calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
          { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
          ...(followUp ? [{ id: "light", kind: "interact", actor: "hero_1", span: followUp, featureId: "lantern",
            transitionId: "light", dependsOn: ["force"] }] : []),
        ] } }],
      };
    },
  };
  const kitCampaign = sluiceKit();
  const scene = kitCampaign.kit.topologies[0].scenes[0];
  scene.pressureAfterTurns = 1;
  scene.pressureMoves = [{ id: "water", kind: "advance_clock", clockId: "alarm" }];
  const game = new MultiplayerGame(model, "timeout-pressure", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign,
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  game.submit(lena.token, 1, followUp ? `fuerzo la puerta; si puedo, ${followUp}` : "fuerzo la puerta");
  game.message(tomas.token, { kind: "ready", turn: 1, inputId: "ready" });
  await waitForHostedRollExpiry(game, lena.playerId);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  const events = canon.read();
  assert.ok(!events.some(({ type }) => type === "feature_transitioned"));
  assert.equal(projectScene(replay(events), game.id)?.clocks.get("alarm")?.progress, 0);
  assert.ok(!events.some(({ type }) => type === "exploration_turn_completed"));
}

test("a hosted runtime 2 beat with only an expired check does not advance scene pressure", async (t) => {
  await assertExpiredCheckDoesNotAdvanceScenePressure(t);
});

test("a hosted runtime 2 follow-up blocked by an expired check does not advance scene pressure", async (t) => {
  await assertExpiredCheckDoesNotAdvanceScenePressure(t, "prendo el farol");
});

test("sanitized T29/T31/T44 replay pays eleven held clauses on later beats without replaying actions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-replies-"));
  const path = join(dir, "game.sqlite");
  const asks = [
    ["¿Me escuchaste?", "¿Qué encontraste en la garita?", "¿Quién tiene la llave?"],
    ["Ya le avisé a la campanera.", "¿Me oyó?", "¿Qué se decidió sobre el puente?"],
    ["¿Qué falta reparar?", "¿Alguien trajo tablones?", "¿Hay una escalera?", "¿Quién vigila?", "¿Nos espera el barquero?"],
  ];
  const answers = [
    ["Sí, te escucho.", "No vieron nada nuevo en la garita.", "Todavía no saben quién tiene la llave."],
    ["Tomo nota de que ya le avisaste.", "No te consta que te haya oído.", "Sobre el puente todavía no decidieron nada."],
    ["Todavía no saben qué falta reparar.", "No vieron llegar tablones.", "A simple vista no hay una escalera.",
      "No alcanzan a ver quién vigila.", "Todavía no saben si el barquero los espera."],
  ];
  const contexts: { id: string; owedTo: string[]; span: string }[][] = [];
  let group = 0;
  let pay = false;
  let triedWrong = false;
  const repairs: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const owed = payload.openItems ?? [];
        if (pay) {
          contexts.push(owed);
          if (messages.length > 1) repairs.push((messages.at(-1) as { text: string }).text);
        }
        const dispositions = payload.inputs.flatMap(({ text }: { text: string }, input: number) => {
          if (text !== asks[group]?.join(" ")) return [{ input, span: text, status: group === 3 ? "ooc" : "table_talk",
            reason: "Te escucho." }];
          return asks[group].filter((_, i) => group !== 0 || i !== 0)
            .map((span) => ({ input, span, status: "held", reason: "Lo retomamos en un momento." }));
        });
        const replyAnswers = pay ? owed.map(({ id, span }: { id: string; span: string }) => ({
          id, span, answer: answers[group][asks[group].indexOf(span)],
        })) : [];
        if (pay && replyAnswers.length && !triedWrong) {
          triedWrong = true;
          replyAnswers[0].span = "Una pregunta distinta.";
        }
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          intents: [], dispositions, ...(replyAnswers.length && { replyAnswers }),
        } }] };
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  let game = new MultiplayerGame(model, "reply-replay", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const bea = game.join("Bea", "guerrero", "femenino");
  const ledgerAt = (turn: number): MessageReply[] => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT json_extract(journal, '$.replyLedger') AS ledger FROM turn_journal WHERE turn = ? AND stage = 'narrated'")
        .get(turn);
      assert.ok(row?.ledger, `Turn ${turn} did not persist a reply ledger`);
      return JSON.parse(String(row.ledger));
    } finally {
      db.close();
    }
  };
  const play = async (turn: number, line: string) => {
    game.submit(ana.token, turn, line);
    game.submit(bea.token, turn, "Sigo escuchando.");
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  for (; group < asks.length; group++) {
    const turn = group * 2 + 1;
    const shape = [29, 31, 44][group];
    pay = false;
    const held = await play(turn, asks[group].join(" "));
    assert.doesNotMatch(held, /me quedó algo pendiente con vos\.|lo retomamos en un momento\./iu);
    if (group === 0) {
      await game.close();
      game = new MultiplayerGame(model, "reply-replay", path, () => {});
    }
    pay = true;
    const answered = await play(turn + 1, "Sigamos con la charla.");
    assert.deepEqual(contexts.at(-1)?.map(({ owedTo, span }) => [owedTo[0], span]).sort(),
      asks[group].map((span) => [ana.playerId, span]).sort());
    const opened = ledgerAt(turn).filter(({ status }) => status === "held");
    const paid = ledgerAt(turn + 1).filter(({ status }) => status === "answered_by");
    assert.deepEqual(opened.map(({ span }) => span).sort(), [...asks[group]].sort());
    assert.deepEqual(paid.map(({ id }) => id).sort(), opened.map(({ id }) => id).sort());
    for (const { id, span } of opened) {
      const answer = answers[group][asks[group].indexOf(span)];
      assert.equal(answered.split(`Ana, ${answer[0].toLowerCase()}${answer.slice(1)}`).length - 1, 1, answer);
      t.diagnostic(`T${shape} shape | ${id} | beat ${turn} held: ${span} | beat ${turn + 1} answered_by: ${answer}`);
    }
  }
  await play(7, "Gracias por contestar.");
  assert.deepEqual(contexts.at(-1), []);
  assert.ok(triedWrong, "wrong-span answer was attempted before repair");
  assert.equal(repairs.filter((repair) => repair.includes("id y span exactos de openItems")).length, 1);
});

test("an NPC who left a reply owed settles it instead of deferring it again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-owed-"));
  const path = join(dir, "game.sqlite");
  const ask = "¿Te quedan antorchas para vender?";
  const stall = "Tengo que revisar qué me queda.";
  const answer = "No, antorchas no me quedan.";
  const owedSeen: { id: string; owedBy?: string }[][] = [];
  const repairs: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const owed: { id: string; span: string; owedBy?: string }[] = payload.openItems ?? [];
        const repair = messages.length > 1 ? (messages.at(-1) as { text: string }).text : undefined;
        if (repair) repairs.push(repair);
        else owedSeen.push(owed);
        const [input] = payload.inputs as { seat: string; text: string }[];
        const talk = { id: `t${owedSeen.length}`, kind: "talk", actor: input.seat, span: input.text, npcId: "vigia" };
        if (input.text === ask) return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ ...talk,
          dialogueKind: "known", answerId: "buscar_a_tomas",
          questionOutcome: { status: "partially_answered", unresolved: "No sé si me quedan antorchas." } }] } }] };
        if (owed.length) return { calls: [{ id: "plan", name: "submit_turn_plan", args: repair ? {
          intents: [], dispositions: [{ input: 0, span: input.text, status: "answered_by", reason: "Lo contesta la respuesta pendiente." }],
          replyAnswers: owed.map(({ id, span }) => ({ id, span, answer })),
        } : { intents: [{ ...talk, dialogueKind: "refusal_unknown", questionOutcome: { status: "unknown", reason: stall } }] } }] };
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [],
          dispositions: [{ input: 0, span: input.text, status: "table_talk", reason: "Te escucho." }] } }] };
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  const game = new MultiplayerGame(model, "owed-reply", path, () => {}, {
    size: 1, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const play = async (turn: number, line: string) => {
    game.submit(ana.token, turn, line);
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  await play(1, ask);
  const settled = await play(2, "¿Te fijás si te queda alguna?");
  await play(3, "Gracias.");
  assert.match(settled, /antorchas no me quedan/u);
  assert.deepEqual(owedSeen[2], []);
  assert.deepEqual(owedSeen[1]?.map(({ owedBy }) => owedBy), ["vigia"]);
  assert.equal(repairs.filter((repair) => repair.includes("diferir otra vez")).length, 1);
});

test("an NPC who keeps deferring an owed reply does not cost the table its whole beat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-owed-stubborn-"));
  const path = join(dir, "game.sqlite");
  const ask = "¿Te quedan antorchas para vender?";
  const request = "¿Me alumbrás la compuerta con tu farol?";
  const greeting = "Buenas, ¿todo tranquilo por acá?";
  const reply = "Tranquilo, viajero. Por ahora.";
  const repairs: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        if (messages.length > 1) repairs.push((messages.at(-1) as { text: string }).text);
        const inputs = payload.inputs as { seat: string; text: string }[];
        const intents = inputs.map(({ seat, text }, i) => {
          const talk = { id: `t${i}`, kind: "talk", actor: seat, span: text, npcId: "vigia" };
          if (text === ask) return { ...talk, dialogueKind: "known", answerId: "buscar_a_tomas",
            questionOutcome: { status: "partially_answered", unresolved: "No sé si me quedan antorchas." } };
          if (text === request) return { ...talk, dialogueKind: "refusal_unknown",
            questionOutcome: { status: "unknown", reason: "Tengo que revisar qué me queda." } };
          return { ...talk, dialogueKind: "banter", questionOutcome: { status: "social", reply } };
        });
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  const game = new MultiplayerGame(model, "owed-stubborn", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const bruno = game.join("Bruno", "guerrero", "masculino");
  const play = async (turn: number, lines: [string, string]) => {
    game.submit(ana.token, turn, lines[0]);
    game.submit(bruno.token, turn, lines[1]);
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  const before = await play(1, [ask, greeting]);
  const beat = (await play(2, [request, greeting])).slice(before.length);
  assert.doesNotMatch(beat, /de otra forma/u);
  assert.match(beat, /Tengo que revisar qué me queda/u);
  assert.match(beat, /Tranquilo, viajero/u);
  assert.equal(repairs.filter((repair) => repair.includes("diferir otra vez")).length, 1);
});

test("a rejected plan gets its correction round when a reply brought no plan (playtest turns 2 and 8)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-repair-"));
  const path = join(dir, "game.sqlite");
  const ask = "¿Y de quién estás escapando?";
  const insist = "Dale, ¿de quién?";
  const offroll = "¿Ves algo raro en la compuerta?";
  const answer = "De nadie que conozcas; no sé cómo se llaman.";
  const audit: { event: string; turn?: number }[] = [];
  const replies = new Map<string, number>();
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const [input] = payload.inputs as { seat: string; text: string }[];
        const reply = replies.get(input.text) ?? 0;
        replies.set(input.text, reply + 1);
        const owed: { id: string; span: string }[] = payload.openItems ?? [];
        const talk = { id: "t", kind: "talk", actor: input.seat, span: input.text, npcId: "vigia" };
        const plan = (args: object) => ({ calls: [{ id: "plan", name: "submit_turn_plan", args }] });
        if (input.text === ask) return plan({ intents: [{ ...talk, dialogueKind: "known", answerId: "buscar_a_tomas",
          questionOutcome: { status: "partially_answered", unresolved: "No sé de quién escapo." } }] });
        if (reply === 0) return { text: "", calls: [] };
        if (input.text === insist) return plan([
          { intents: [{ ...talk, dialogueKind: "refusal_unknown", questionOutcome: { status: "partially_answered", unresolved: answer } }] },
          { intents: [{ ...talk, dialogueKind: "refusal_unknown", questionOutcome: { status: "unknown", reason: "Prefiero no decirlo." } }] },
          { intents: [], dispositions: [{ input: 0, span: input.text, status: "answered_by", reason: "Lo contesta la respuesta pendiente." }],
            replyAnswers: owed.map(({ id, span }) => ({ id, span, answer })) },
        ][reply - 1]);
        return plan(reply < 3
          ? { intents: [{ ...talk, dialogueKind: "known", answerId: "buscar_a_tomas", questionOutcome: { status: "visible", description: "La compuerta." } }] }
          : { intents: [], dispositions: [{ input: 0, span: input.text, status: "table_talk", reason: "Nada raro en la compuerta." }] });
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  const game = new MultiplayerGame(model, "repair-round", path, (entry) => audit.push(entry as { event: string; turn?: number }), {
    size: 1, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const play = async (turn: number, line: string) => {
    game.submit(ana.token, turn, line);
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  await play(1, ask);
  const settled = await play(2, insist);
  const looked = await play(3, offroll);
  assert.deepEqual(audit.filter(({ event }) => event === "turn_error"), []);
  assert.match(settled, /no sé cómo se llaman/u);
  assert.doesNotMatch(`${settled} ${looked}`, /de otra forma/u);
  assert.deepEqual([...replies.values()].slice(1), [4, 4]);
});

test("a held opening attack appears in the prompt and resolves on confirmation in round 1", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-held-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const intents = (payload.inputs as { seat: string; text: string }[]).flatMap(({ seat, text }, i) => text.includes("ataco")
          ? [{ id: `i${i}`, kind: "attack", actor: seat, span: text, targetId: "vigia" }] : []);
        return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      const beats = payload.beats as { ref: string; confirmedResult?: string; requiredText?: string }[];
      return { text: JSON.stringify({
        ambience: null, callback: null, invitation: null,
        beats: beats.map(({ ref, confirmedResult, requiredText }) => ({ ref, text: confirmedResult ?? requiredText ?? "La escena responde." })),
      }) };
    },
  };
  const game = new MultiplayerGame(model, "held", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(() => game.close());
  const settled = async (turn: number) => {
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn) return state;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not open`);
  };
  const events = () => {
    const log = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
    try { return log.read(); }
    finally { log.close(); }
  };
  const ana = game.join("Ana", "mago", "femenino");
  const bea = game.join("Bea", "guerrero", "femenino");
  game.submit(ana.token, 1, "Miro alrededor");
  game.submit(bea.token, 1, "Te ataco, Mireya");
  assert.equal((await settled(2)).combat.currentActor, ana.playerId);
  const strikes = () => events().filter((event): event is Extract<CanonEvent, { type: "rule_resolved" }> => event.type === "rule_resolved"
    && event.payload.action === "act" && event.payload.args.actorId === bea.playerId);
  assert.deepEqual(strikes(), []);

  game.message(ana.token, { kind: "ready", turn: 2, inputId: "pass-2" });
  const pending = await settled(3);
  assert.equal(pending.combat.currentActor, bea.playerId);
  assert.ok(game.playerState(0, 0, 0, bea.token).narration.some(({ text }) => text.includes("Te ataco, Mireya") && text.includes("Confirmo")));
  assert.deepEqual(strikes(), []);
  game.submit(bea.token, 3, "Confirmo");
  await settled(4);
  const [strike] = strikes();
  assert.ok(strike, "Bea's declared attack resolved without her typing it again");
  const turn = events().filter((event) => event.type === "turn_started" && event.seq < strike.seq).at(-1);
  assert.deepEqual(turn?.payload, { actor: bea.playerId, round: 1 });
});

test("a hosted runtime 2 turn exports its trace to Langfuse", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-trace-"));
  const exported: { traceId: string; name: string; attributes: { key: string; value: { stringValue: string } }[] }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://us.cloud.langfuse.com/api/public/otel/v1/traces");
    const { resourceSpans } = JSON.parse(String(options.body));
    exported.push(...resourceSpans[0].scopeSpans[0].spans);
    return Response.json({});
  });
  const model: DmModel = {
    async generate(_system, messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) {
        const { beats = [] } = JSON.parse((messages[0] as { text: string }).text) as { beats?: { ref: string }[] };
        return { text: JSON.stringify({ ambience: null, callback: null, invitation: null,
          segments: beats.map(({ ref }) => ({ kind: "narration", ref, text: "La escena responde." })) }) };
      }
      const [input] = JSON.parse((messages[0] as { text: string }).text).inputs as { text: string }[];
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [],
        dispositions: [{ input: 0, span: input.text, status: "table_talk", reason: "Te escucho." }] } }] };
    },
    observability: configureLangfuse({
      LANGFUSE_HOST: "https://us.cloud.langfuse.com", LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test",
    }),
  };
  const game = new MultiplayerGame(model, "traced", join(dir, "game.sqlite"), () => {}, {
    size: 1, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  game.submit(ana.token, 1, "Miro alrededor.");
  for (let i = 0; i < 400 && !exported.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));

  const [root] = exported;
  const attribute = (key: string) => root?.attributes.find((item) => item.key === key)?.value.stringValue;
  assert.equal(root?.name, "dm.turn");
  assert.equal(attribute("langfuse.session.id"), "traced");
  assert.deepEqual(JSON.parse(attribute("langfuse.observation.input")!), { turn: 1, inputs: [{ playerId: ana.playerId, text: "Miro alrededor." }] });
  assert.equal(attribute("langfuse.observation.output"), "done");
});
