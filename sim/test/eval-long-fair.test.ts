import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanonEvent } from "@astarion/engine";
import { harborFair } from "../src/eval-long-fair.js";
import { longEvidence, longFormatFor, longValues } from "../src/eval-long-judge.js";
import { longSetupArchived } from "../src/eval-long-scene.js";

test("harbor fair is an entity-rich long-horizon fixture with a tour away from the Lonja and a late return", () => {
  const { campaign, scene, departureBeat, recallCheckpoints, owedCheckpoints, travel } = harborFair;
  if (campaign.schemaVersion !== 2) assert.fail("Expected a runtime 2 campaign");
  assert.equal(campaign.kit.topologies[0].scenes.length, 8);
  assert.equal(campaign.kit.npcs.length, 12);
  assert.equal(scene.scripted.length, scene.turns);
  assert.ok(scene.scripted.every((beat) => beat.length === 2));
  assert.match(scene.scripted[departureBeat - 1][0], /hacia el Muelle/u);
  assert.match(scene.scripted[38][0], /a la Lonja/u);
  const routes = new Set(campaign.kit.topologies[0].routes.map(({ id }) => id));
  assert.ok(routes.has(travel.away) && routes.has(travel.back));
  for (const { match } of owedCheckpoints) {
    assert.ok(!scene.scripted.slice(4).flat().some((line) => line.includes(match)));
  }
  assert.equal(recallCheckpoints.filter(({ kind }) => kind === "fact").length, 6);
  assert.equal(recallCheckpoints.filter(({ kind }) => kind === "promise").length, 3);
  assert.ok(recallCheckpoints.every(({ plantedBeat, probeBeat }) => probeBeat - plantedBeat >= 30));
  assert.doesNotMatch(JSON.stringify(scene.scripted.slice(38)), /promet|promes|cumplir su palabra/u);
  assert.deepEqual(JSON.parse(JSON.stringify(longFormatFor(harborFair))).schema.properties.items.required,
    recallCheckpoints.map(({ id }) => id));
});

test("harbor fair evidence uses its own routes, archive and promise holder", () => {
  const event = { actor: "hero_2", rng: [], sessionId: "test" };
  const cause = { sourceId: "hero_2" };
  const travel = (seq: number, sceneId: string, routeId: string) =>
    ({ ...event, seq, type: "scene_traveled", payload: { sceneId, routeId, actorIds: ["hero_1", "hero_2"], cause } }) satisfies CanonEvent;
  const events = [
    { ...event, seq: 1, type: "feature_transitioned", payload: { sceneId: "lonja", featureId: "tablero", transitionId: "archivar", cause } },
    travel(2, "lonja", "lonja_muelle"),
    travel(3, "capilla", "capilla_lonja"),
    { ...event, seq: 4, type: "feature_transitioned", payload: { sceneId: "lonja", featureId: "persiana", transitionId: "levantar", cause } },
  ] satisfies CanonEvent[];
  assert.equal(longSetupArchived(events, harborFair), true);
  const evidence = longEvidence({ events, ledger: [],
    timings: Array.from({ length: 42 }, (_, i) => ({ turn: i + 1, tableWaitMs: 0, processingMs: 0, firstRecapMs: null, fullTurnMs: 0 })),
    transcript: [
      { ref: "L1", turn: 7, kind: "dm", speaker: "DM", seq: 1, text: "Amparo: «Les prometo levantar la persiana»." },
      { ref: "L2", turn: 40, kind: "dm", speaker: "DM", seq: 5, text: "Amparo levanta la persiana: «Lo prometido»." },
    ],
  }, harborFair);
  assert.equal(evidence.travelExercised, true);
  assert.deepEqual(evidence.checkpoints.find(({ id }) => id === "shutter")?.payoffSeqs, [4]);
  const values = longValues({
    score: 3, reason: "Kept the shutter promise.", owed: [],
    items: Object.fromEntries(harborFair.recallCheckpoints.map(({ id, kind }) => [id,
      id === "shutter" || kind === "travel"
        ? { outcome: kind === "travel" ? "continuous" : "kept", early: [{ ref: "L1", turn: 7 }], late: [{ ref: "L2", turn: 40 }] }
        : { outcome: "not_planted", early: [], late: [] }])),
  }, evidence);
  assert.equal(values.promisesKept, 1);
  assert.equal(values.travelExercised, 1);
  assert.equal(values.travelContinuous, 1);
});
