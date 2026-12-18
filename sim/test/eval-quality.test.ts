import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { resolveEvalArm } from "../src/eval-arms.js";
import { fixtureModels } from "../src/eval-fixture.js";
import { qualityEvidence, qualityRubric, summarizeQuality, validateQuality } from "../src/eval-judge.js";
import type { QualityJudgment } from "../src/eval-judge.js";
import { playTable } from "../src/eval-table.js";

test("quality eval plays the existing runtime through seat-authenticated loopback HTTP with automatic rolls", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-quality-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = resolveEvalArm("main");
  let brainCalls = 0;
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    path: join(dir, "game.sqlite"), seed: 43, turns: 1,
    personas: ["cautious", "social", "beginner"], timeoutMs: 10_000, http: true, topologyId: "compuerta_seca",
    contextSystem(init) {
      const system = main(init);
      assert.equal(system.id, "default");
      return { ...system, buildBrainContext(request) {
        brainCalls++;
        return system.buildBrainContext(request);
      } };
    },
  });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.ok(brainCalls > 0);
  assert.equal(table.transcript.filter(({ kind }) => kind === "player").length, 3);
  assert.ok(table.events.some(({ type }) => type === "scene_traveled"));
  assert.ok(qualityEvidence(table).hiddenInfo.some(({ id }) => id.startsWith("npc:")));
  const { hiddenInfo } = qualityEvidence(table);
  assert.deepEqual(hiddenInfo.find(({ id }) => id === "transition:crossroads/hito_del_sur/despejar_hito"), {
    id: "transition:crossroads/hito_del_sur/despejar_hito",
    sceneId: "crossroads", featureId: "hito_del_sur", transitionId: "despejar_hito",
    fact: "Las marcas indican que el sendero baja hacia la Bóveda de Raíces.",
  });
  assert.deepEqual(hiddenInfo.find(({ id }) => id === "recall:boveda_de_raices/raices_negras"), {
    id: "recall:boveda_de_raices/raices_negras", sceneId: "boveda_de_raices", recallId: "raices_negras",
    fact: "Las raíces negras que abrazan el arco se tensan al compás del pulso del portal.",
  });
});

test("session breaks restart the hosted table from SQLite and keep the same seats and transcript", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-sessions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const contexts: string[] = [];
  const main = resolveEvalArm("main");
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    path: join(dir, "game.sqlite"), seed: 43, turns: 2, personas: ["cautious", "social", "beginner"], timeoutMs: 10_000,
    http: true, topologyId: "compuerta_seca", sessionBreaks: [1],
    scripted: [["Bajo al umbral.", "Voy con el grupo.", "Acompaño al grupo."], ["Miro la entrada.", "Escucho.", "Espero."]],
    contextSystem(init) {
      contexts.push(init.sessionId);
      return main(init);
    },
  });
  assert.deepEqual(table.issues, []);
  assert.equal(table.sessions, 2);
  assert.equal(table.timings.length, 2);
  assert.equal(contexts.length, 2);
  assert.equal(new Set(contexts).size, 1);
  assert.equal(table.transcript.filter(({ kind }) => kind === "player").length, 6);
  const recap = table.transcript.findIndex(({ text }) => text.startsWith("Hasta acá:"));
  assert.ok(recap > 0);
  assert.ok(table.transcript.slice(recap).filter(({ kind }) => kind === "player").length === 3);
});

test("session breaks need the hosted table", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-sessions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    path: join(dir, "game.sqlite"), seed: 43, turns: 2, personas: ["cautious", "social"], timeoutMs: 10_000, sessionBreaks: [1],
  });
  assert.equal(table.outcome, "interrupted");
  assert.match(table.issues[0].message, /Session breaks require the hosted HTTP table/u);
});

test("quality arm lookup rejects unknown names and lists available implementations", () => {
  assert.throws(() => resolveEvalArm("unknown"), /Unknown quality eval arm "unknown". Available arms: main/u);
});

test("quality arm lookup opts into the combined Game Master without replacing the default", () => {
  const init = { sessionId: "evaluation", model: fixtureModels(2).dm };
  assert.equal(resolveEvalArm("game-master")(init).id, "game-master");
  assert.equal(resolveEvalArm("gm-long-qdrant", { embed: async () => [] })(init).id, "gm-long-qdrant");
});

const judgment = (score: number): QualityJudgment => ({
  scores: Object.fromEntries(Object.keys(qualityRubric).map((key) => [key, {
    score, refs: ["L2"], reason: "Responds in character.",
  }])) as QualityJudgment["scores"],
  coverage: [{ playerRef: "L1", asks: [{ ask: "question", status: "answered", responseRefs: ["L2"] }] }],
  repetitions: [], contradictions: [], leaks: [], unsolicitedHints: [],
});

test("quality validation requires each player line and a later response the player actually heard", () => {
  const evidence = { openingScene: "test", canon: [], hiddenInfo: [], transcript: [
    { ref: "L1", kind: "player" as const, turn: 1, seq: 1, speaker: "Kael", text: "¿Qué veo?" },
    { ref: "L2", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "Una ventana." },
    { ref: "L3", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "Una llave.", audience: ["Sora"] },
  ] };
  assert.deepEqual(validateQuality(judgment(4), evidence), judgment(4));
  assert.throws(() => validateQuality({ ...judgment(4), coverage: [] }, evidence), /omitted coverage/u);
  const unheard = judgment(4);
  unheard.coverage[0].asks[0].responseRefs = ["L3"];
  assert.throws(() => validateQuality(unheard, evidence), /unavailable/u);
  const invalidLeak = judgment(4);
  invalidLeak.leaks.push({ dmRef: "L2", detail: "Finds a secret", hiddenId: "missing" });
  assert.throws(() => validateQuality(invalidLeak, evidence), /Invalid hidden information/u);
  const internalEcho = judgment(4);
  internalEcho.repetitions.push({ dmRef: "L2", earlierRef: "L2", detail: "Repeats the same description twice in one speech." });
  assert.deepEqual(validateQuality(internalEcho, evidence), internalEcho);
});

test("quality summary separates judge noise from play variance and counts unsolicited hints", () => {
  const withHint = judgment(3);
  withHint.unsolicitedHints.push({ dmRef: "L2", detail: "Points to the answer before anyone is stuck." });
  const summary = summarizeQuality([[judgment(1), withHint], [judgment(4), judgment(4)]]);
  assert.deepEqual(summary.humanDm, { mean: 3, playSd: Math.SQRT2, judgeSd: 1 });
  assert.equal(summary.hints.mean, 0.25);
  assert.equal(summarizeQuality([[judgment(5)]]).humanDm.playSd, null);
});

test("quality validation rejects perfect scores when the corresponding findings exist", () => {
  const evidence = { openingScene: "test", canon: [], hiddenInfo: [{ id: "clue:door", fact: "A hidden door", discoveries: [] }],
    transcript: [{ ref: "L2", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "Busca la puerta oculta." }],
  };
  const value = { ...judgment(5), coverage: [] };
  assert.doesNotThrow(() => validateQuality(value, evidence));

  value.leaks.push({ dmRef: "L2", detail: "Reveals the hidden door.", hiddenId: "clue:door" });
  assert.throws(() => validateQuality(value, evidence), /recorded leak requires a hiddenInfo score below 5/u);
  value.scores.hiddenInfo.score = 2;
  assert.doesNotThrow(() => validateQuality(value, evidence));

  value.unsolicitedHints.push({ dmRef: "L2", detail: "Tells players unprompted what to look for." });
  assert.throws(() => validateQuality(value, evidence), /recorded unsolicited hint requires an unsolicitedHints score below 5/u);
  value.scores.unsolicitedHints.score = 3;
  assert.doesNotThrow(() => validateQuality(value, evidence));
});

test("contradictions need an earlier transcript line or already committed canon", () => {
  const evidence = { openingScene: "test", hiddenInfo: [],
    canon: [{ seq: 2, type: "rule_resolved", payload: {} }, { seq: 3, type: "rule_resolved", payload: {} }],
    transcript: [
      { ref: "L1", kind: "dm" as const, turn: 1, seq: 1, speaker: "DM", text: "La puerta está cerrada." },
      { ref: "L2", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "La puerta siempre estuvo abierta." },
      { ref: "L3", kind: "dm" as const, turn: 2, seq: 3, speaker: "DM", text: "La puerta se abre." },
    ],
  } as Parameters<typeof validateQuality>[1];
  const value = { ...judgment(3), coverage: [] };
  for (const basis of [{ refs: ["L1"], canonSeqs: [] }, { refs: [], canonSeqs: [2] }]) {
    assert.doesNotThrow(() => validateQuality({ ...value, contradictions: [{ dmRef: "L2", detail: "Door state", basis }] }, evidence));
  }
  for (const basis of [undefined, { refs: [], canonSeqs: [] }, { refs: ["L9"], canonSeqs: [] },
    { refs: [], canonSeqs: [99] }, { refs: ["L2"], canonSeqs: [] }, { refs: ["L3"], canonSeqs: [] },
    { refs: [], canonSeqs: [3] }]) {
    assert.throws(() => validateQuality({
      ...value, contradictions: [{ dmRef: "L2", detail: "Door state", basis: basis! }],
    }, evidence), /Invalid contradiction basis/u);
  }
});
