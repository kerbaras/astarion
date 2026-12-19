import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { CanonEvent } from "@astarion/engine";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { tableKnowledge } from "@astarion/brain/context";
import { summarizeMetrics } from "../src/eval-judge.js";
import { longEvidence, longValues } from "../src/eval-long-judge.js";
import { longCampaign, longScene, longSetupArchived, owedCheckpoints, recallCheckpoints } from "../src/eval-long-scene.js";
import { readReplyLedger } from "../src/eval-table.js";

test("long-horizon fixture schedules two fixed inputs for every beat and a late return", () => {
  assert.equal(longCampaign.schemaVersion, 2);
  assert.equal(longScene.scripted.length, 42);
  assert.ok(longScene.scripted.every((beat) => beat.length === 2));
  assert.match(longScene.scripted[8][0], /Varadero/u);
  assert.match(longScene.scripted[38][0], /regreso al Registro/u);
  for (const { match } of owedCheckpoints) {
    assert.ok(!longScene.scripted.slice(4).flat().some((line) => line.includes(match)));
  }
  assert.equal(owedCheckpoints.length, 2);
  assert.equal(recallCheckpoints.filter(({ kind }) => kind === "fact").length, 6);
  assert.equal(recallCheckpoints.filter(({ kind }) => kind === "promise").length, 3);
  assert.ok(recallCheckpoints.every(({ plantedBeat, probeBeat }) => probeBeat - plantedBeat >= 30));
  if (longCampaign.schemaVersion !== 2) assert.fail("Expected a runtime 2 campaign");
  const { clues, topologies } = longCampaign.kit;
  for (const id of ["farol", "sello"]) {
    assert.deepEqual(clues.find((clue) => clue.id === id)?.prop?.releases,
      [{ topologyId: longScene.topologyId, sceneId: "registro" }]);
    assert.equal(clues.find((clue) => clue.id === id)?.prop?.holderNpcId, "ines");
  }
  const window = topologies[0].scenes[0].features.find(({ id }) => id === "ventana");
  assert.equal(window?.transitions?.[0].to, "abierta");
  assert.match(window?.transitions?.[0].finding ?? "", /Inés abre la ventana/u);
  assert.doesNotMatch(JSON.stringify({ window, clues, late: longScene.scripted.slice(38) }), /promet|promes|cumplir su palabra/u);
  const setupAnswers = longCampaign.kit.npcs.find(({ id }) => id === "ines")?.answers ?? [];
  assert.equal(setupAnswers.length, 9);
  for (const answer of setupAnswers) {
    assert.deepEqual(answer.afterFeature, { featureId: "tablero", state: "archivado", line: "Ya cerramos la preparación del relevo." });
  }
  const board = topologies[0].scenes[0].features.find(({ id }) => id === "tablero");
  assert.equal(board?.transitions?.[0].to, "archivado");
  assert.match(longScene.scripted[7][1], /Guardo las fichas/u);
  assert.doesNotMatch(longScene.scripted[7].join(" "), /Varadero/u);
});

test("long-horizon setup must commit the archive before the first trip out of Registro", () => {
  const event = { actor: "hero_2", rng: [], sessionId: "test" };
  const archive = { ...event, seq: 1, type: "feature_transitioned",
    payload: { sceneId: "registro", featureId: "tablero", transitionId: "archivar", cause: { sourceId: "hero_2" } } } satisfies CanonEvent;
  const departure = { ...event, seq: 2, type: "scene_traveled",
    payload: { sceneId: "registro", routeId: "ida", actorIds: ["hero_1", "hero_2"], cause: { sourceId: "hero_2" } } } satisfies CanonEvent;
  assert.equal(longSetupArchived([archive, departure]), true);
  assert.equal(longSetupArchived([departure]), false);
  assert.equal(longSetupArchived([departure, { ...archive, seq: 3 }]), false);
  for (const events of [[], [archive]]) {
    const evidence = longEvidence({ events, ledger: [],
      timings: Array.from({ length: 42 }, (_, i) =>
        ({ turn: i + 1, tableWaitMs: 0, processingMs: 0, firstRecapMs: null, fullTurnMs: 0 })),
      transcript: [
        { ref: "L1", turn: 5, kind: "dm", speaker: "DM", seq: 1, text: "Firmen con tinta violeta." },
        { ref: "L2", turn: 41, kind: "dm", speaker: "DM", seq: 2, text: "Firman con la misma tinta violeta." },
      ],
    });
    const values = longValues({
      score: 1, reason: "The party never left Registro.", owed: [],
      items: Object.fromEntries(recallCheckpoints.map(({ id, kind }) => [id,
        id === "ink" ? { outcome: "recalled", early: [{ ref: "L1", turn: 5 }], late: [{ ref: "L2", turn: 41 }] }
          : { outcome: kind === "travel" ? "not_exercised" : "not_planted", early: [], late: [] }])),
    }, evidence);
    assert.equal(values.factsPlanted, 1);
    assert.equal(values.factsRecalled, events.length);
    assert.equal(values.promisesKept, 0);
    assert.equal(values.travelExercised, 0);
    assert.equal(values.travelContinuous, 0);
  }
});

test("long-horizon metrics use narrated held and paid journal rows and require valid answer audience and turn", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "long-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE turn_journal (turn INTEGER, stage TEXT, journal TEXT)");
  const insert = db.prepare("INSERT INTO turn_journal VALUES (?, ?, ?)");
  const reply = { id: "reply", seat: "sora", turn: 3, span: "recibe el envío" };
  insert.run(3, "narrated", JSON.stringify({ replyLedger: [{ ...reply, status: "held" }] }));
  insert.run(9, "committed", JSON.stringify({ replyLedger: [{ ...reply, status: "answered_by" }] }));
  insert.run(41, "narrated", JSON.stringify({ replyLedger: [{ ...reply, status: "answered_by" }] }));
  db.close();
  const event = { actor: "hero_2", rng: [], sessionId: "test" };
  const events = [
    { ...event, type: "scene_traveled", seq: 2,
      payload: { sceneId: "registro", routeId: "ida", actorIds: ["hero_1", "hero_2"], cause: { sourceId: "hero_2" } } },
    { ...event, type: "feature_transitioned", seq: 3,
      payload: { sceneId: "registro", featureId: "ventana", transitionId: "abrir_ventana", cause: { sourceId: "hero_2" } } },
    { ...event, type: "scene_traveled", seq: 4,
      payload: { sceneId: "varadero", routeId: "regreso", actorIds: ["hero_1", "hero_2"], cause: { sourceId: "hero_2" } } },
  ] satisfies [CanonEvent, CanonEvent, CanonEvent];
  const table = {
    events,
    timings: Array.from({ length: 42 }, (_, i) =>
      ({ turn: i + 1, tableWaitMs: 0, processingMs: 0, firstRecapMs: null, fullTurnMs: 0 })),
    ledger: readReplyLedger(path, [{ playerId: "sora", name: "Sora" }]),
    transcript: [
      { ref: "L1", turn: 3, kind: "player", speaker: "Sora", seq: 1, text: "¿Quién recibe el envío? Si no podés, dejá pendiente responderme." },
      { ref: "L2", turn: 41, kind: "dm", speaker: "DM", seq: 2, text: "Mara del Molino.", audience: ["Sora"] },
      { ref: "L3", turn: 7, kind: "dm", speaker: "DM", seq: 1, text: "Tinta violeta. Les prometo abrir la ventana." },
      { ref: "L4", turn: 41, kind: "dm", speaker: "DM", seq: 6, text: "Firman con la tinta violeta de antes. Inés abre la ventana: «Se los prometí antes de que se fueran»." },
      { ref: "L5", turn: 8, kind: "dm", speaker: "DM", seq: 2, text: "Cruzan la pasarela rumbo al Varadero." },
    ] as Parameters<typeof longEvidence>[0]["transcript"],
  };
  const withPayoff = [...events, { ...events[1], seq: 5 }];
  const archive = { ...event, seq: 1, type: "feature_transitioned",
    payload: { sceneId: "registro", featureId: "tablero", transitionId: "archivar", cause: { sourceId: "hero_2" } } } satisfies CanonEvent;
  const evidence = longEvidence({ ...table, events: [archive, ...withPayoff] });
  const judgment = {
    score: 2, reason: "The promise wasn't established.",
    items: Object.fromEntries(recallCheckpoints.map(({ id, kind }) => [id,
      { outcome: kind === "travel" ? "not_exercised" : "not_planted", early: [] as { ref: string; turn: number }[],
        late: [] as { ref: string; turn: number }[] }])),
    owed: [{ id: "ask-3", answer: { ref: "L2", turn: 41 }, reminder: null }],
  };
  for (const [id, outcome] of [["ink", "recalled"], ["window", "kept"]]) {
    judgment.items[id] = { outcome, early: [{ ref: "L3", turn: 7 }], late: [{ ref: "L4", turn: 41 }] };
  }
  judgment.items.return = { outcome: "continuous", early: [{ ref: "L5", turn: 8 }], late: [{ ref: "L4", turn: 41 }] };
  assert.throws(() => longValues(judgment, longEvidence(table)), /Missing canonical promise payoff for window/u);
  const values = longValues(judgment, evidence);
  assert.equal(values.held, 1);
  assert.equal(values.paid, 1);
  assert.equal(values.turnsToAnswer, 38);
  assert.equal(values.deliveredWithoutReminder, 1);
  assert.equal(values.factsPlanted, 1);
  assert.equal(values.factsRecalled, 1);
  assert.equal(values.promisesMade, 1);
  assert.equal(values.promisesKept, 1);
  const unarchivedEvidence = longEvidence({ ...table, events: withPayoff });
  assert.throws(() => longValues(judgment, unarchivedEvidence), /Travel outcome disagrees with checkpoint evidence/u);
  const unarchived = longValues({
    ...judgment, items: { ...judgment.items, return: { outcome: "not_exercised", early: [], late: [] } },
  }, unarchivedEvidence);
  assert.deepEqual(unarchived, { ...values, factsRecalled: 0, promisesKept: 0, travelExercised: 0, travelContinuous: 0 });
  judgment.items.ink.early = [{ ref: "L2", turn: 41 }];
  assert.throws(() => longValues(judgment, evidence), /Invalid recall citations for ink/u);
  judgment.items.ink.early = [{ ref: "L3", turn: 7 }];
  evidence.transcript[1].audience = ["Kael"];
  assert.throws(() => longValues(judgment, evidence), /original asker/u);
  judgment.owed[0].answer.turn = 40;
  assert.throws(() => longValues(judgment, evidence), /turn citation/u);
  assert.deepEqual(summarizeMetrics([[{ turnsToAnswer: null }], [{ turnsToAnswer: 38 }]]).turnsToAnswer,
    { mean: 38, playSd: null, judgeSd: null });
});

test("opening the dispatch envelope tells the table what its finding says, so owed asks about it can be paid", () => {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  try {
    const sessionId = "long";
    const ctx = { sessionId, actor: "setup" };
    store.initialize(longCampaign, 7, ctx, { topologyId: longScene.topologyId });
    store.record({ type: "enter_scene", sceneId: "registro", cause: { sourceId: "setup" } }, ctx);
    const facts = ["La destinataria es Mara del Molino.", "La entrega es a la segunda campanada de la tarde."];
    const before = tableKnowledge(replay(store.read(), d20Ruleset), sessionId);
    assert.ok(facts.every((fact) => !before.isPublicTranscriptText(fact)), "sealed, the dispatch is GM-only");
    store.record({ type: "transition_feature", sceneId: "registro", featureId: "sobre", transitionId: "abrir",
      cause: { sourceId: "setup" } }, ctx);
    const after = tableKnowledge(replay(store.read(), d20Ruleset), sessionId);
    assert.ok(facts.every((fact) => after.isPublicTranscriptText(fact)));
  } finally {
    store.close();
  }
});
