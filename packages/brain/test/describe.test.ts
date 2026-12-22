import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { createGameMasterContextSystem, tableKnowledge } from "../src/context-system.js";
import type { ContextTranscript, NarratorContextRequest } from "../src/context-system.js";
import type { DmModel } from "../src/model.js";
import type { SceneOutcome } from "../src/scene-outcome.js";

const sessionId = "describe-test";
const SECRET = "The miller poisoned the well.";
const idle: DmModel = { async generate() { return { text: "" }; } };

function kit(): CampaignPackageV2 {
  const scene = (id: string, locationId: string, x: number) =>
    ({ id, locationId, name: id === "square" ? "Plaza del Pozo" : "Nave", regionId: "vale", x, y: 0, question: `What waits at ${id}?`, npcIds: [], features: [] });
  return {
    schemaVersion: 2, id: "vale_describe", title: "Vale",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "es", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          { id: "town", name: "Phandalin", regionId: "vale", x: 0, y: 0, initialSceneId: "square",
            description: "Tejados bajos alrededor de una plaza embarrada.", mood: "Recelo", gmNotes: SECRET },
          { id: "temple", name: "Templo Hueco", regionId: "vale", x: 1, y: 0, initialSceneId: "nave", description: "Columnas partidas." },
        ],
        connections: [{ id: "town_temple", between: ["town", "temple"], kind: "trail", travelHours: 1 }],
        entities: [
          { id: "dragon", name: "Venomfang", initialLocationId: "town", description: "Un dragón verde planea sobre los tejados." },
          { id: "shade", name: "Sombra", initialLocationId: "town", hidden: true, description: "Una sombra acecha en el pozo." },
        ],
        scenes: [
          { ...scene("square", "town", 0), npcIds: ["warden"],
            description: "Un pozo de piedra en medio de la plaza.", mood: "Silencio tenso", sensoryFrame: "Huele a barro y a lluvia.",
            gmNotes: SECRET,
            features: [
              { id: "well", name: "Pozo", initialState: "tapado", states: ["tapado", "abierto"], zone: "cerca", approach: "acercarse al brocal",
                transitions: [{ id: "destapar", from: "tapado", to: "abierto", action: "quitar la tapa" }] },
              { id: "hatch", name: "Trampilla", initialState: "oculta", states: ["oculta", "visible"] },
            ] },
          { ...scene("nave", "temple", 1), terminal: true },
        ],
        routes: [
          { id: "fight", from: "square", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "square", to: "nave", method: "social", npcId: "warden", offerId: "pass", requires: [] },
          { id: "search", from: "square", to: "nave", method: "investigation", clueId: "key", requires: [] },
        ],
      }],
      npcs: [{ id: "warden", name: "Brena, la Guardiana", archetype: "Guardia", want: "Cuidar el pozo", fear: SECRET,
        boundary: "Nadie baja de noche", voice: "Seca", offers: [{ id: "pass", terms: "Dejar pasar", cost: "Una moneda" }] }],
      clues: [{ id: "key", fact: "La llave cuelga dentro del pozo",
        discoveries: [{ topologyId: "vale", sceneId: "square", featureId: "well", method: "inspect" }] }],
      objectives: [{ id: "cross", topologyId: "vale", goal: "Llegar al templo", routeIds: ["fight", "talk", "search"] }], complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

const ana: CharacterSheet = {
  id: "ana", name: "Ana", job: "mago", gender: "femenino", weapon: "baston", armor: "ninguna",
  stats: { INT: 3, PER: 2, AGI: 1, VIT: 0, FUE: -1 }, trainedSkills: ["investigar"], jobSkills: [],
  level: 1, xp: 0, hp: 3, maxHp: 10, mp: 10, maxMp: 10,
  inventory: { weapons: ["baston"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
  conditions: [], caido: false, zone: "cerca",
  deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
};

async function describe(t: TestContext, play?: (store: SqliteCanonLog) => void) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const setup = { sessionId, actor: "setup" };
  store.initialize(kit(), 7, setup);
  store.record({ type: "enter_scene", sceneId: "square", cause: { sourceId: "setup" } }, setup);
  store.record({ type: "set_sheet", playerId: "ana", sheet: ana }, setup);
  play?.(store);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, sessionId);
  const transcript: ContextTranscript = { enteredAt: 1, narration: [], players: [], rolls: [], names: new Map([["ana", "Ana"]]) };
  const request = { sessionId, turn: 1, state, events, outcome: { beats: [] } as unknown as SceneOutcome, transcript, knowledge,
    isPublicText: (text: string) => knowledge.isPublicTranscriptText(text) } as NarratorContextRequest;
  const bundle = await createGameMasterContextSystem({ sessionId, model: idle }).buildNarratorContext(request);
  const tool = bundle.tools?.find(({ tool: { name } }) => name === "describe");
  assert.ok(tool, "the Game Master's narrator is offered describe");
  assert.match(bundle.systemAddendum ?? "", /## describe/u);
  return async (target: string) => await tool.execute({ target }) as Record<string, unknown>;
}

test("describe paints the scene, a visible feature, someone present and a hero from public canon only", async (t) => {
  const look = await describe(t);
  const scene = await look("escena");
  assert.equal(scene.kind, "scene");
  assert.equal(scene.description, "Un pozo de piedra en medio de la plaza.");
  assert.equal(scene.mood, "Silencio tenso");
  assert.equal(scene.arrivalFrame, "Huele a barro y a lluvia.");
  assert.deepEqual(scene.location, { name: "Phandalin", description: "Tejados bajos alrededor de una plaza embarrada.", mood: "Recelo" });
  assert.deepEqual(scene.features, [{ name: "Pozo", state: "tapado" }]);
  assert.deepEqual(scene.present, ["la guardiana"]);
  assert.deepEqual(scene.exits, [], "every way on still needs a fight, a deal or a clue");
  assert.deepEqual(await look("Plaza del Pozo"), scene);

  assert.deepEqual(await look("pozo"), { found: true, kind: "feature", name: "Pozo", state: "tapado", zone: "cerca", approach: "acercarse al brocal", leadsTo: undefined });
  assert.deepEqual(await look("la guardiana"), { found: true, kind: "npc", label: "la guardiana", disposition: "neutral", saidHere: [] });
  assert.deepEqual(await look("guardiana"), await look("la guardiana"), "the bare role finds them too");
  assert.deepEqual(await look("Ana"), { found: true, kind: "hero", name: "Ana", job: "mago", weapon: "baston", armor: "ninguna", health: "malherido", conditions: [] });
  assert.deepEqual(await look("venomfang"), { found: true, kind: "entity", name: "Venomfang", description: "Un dragón verde planea sobre los tejados." });
  assert.deepEqual(await look("Phandalin"), { found: true, kind: "place", name: "Phandalin", visited: true, description: "Tejados bajos alrededor de una plaza embarrada.", mood: "Recelo" });
});

test("describe answers nothing visible for hidden or unknown things, and never leaks GM notes", async (t) => {
  const look = await describe(t);
  const results = [];
  for (const target of ["Trampilla", "hatch", "Brena", "Sombra", "shade", "Templo Hueco", "nave", "el dragón rojo"]) {
    const result = await look(target);
    assert.equal(result.found, false, `${target} is not in sight`);
    results.push(result);
  }
  results.push(await look("escena"), await look("la guardiana"));
  const said = JSON.stringify(results);
  for (const secret of [SECRET, "Trampilla", "Brena", "Sombra", "Templo Hueco", "Cuidar el pozo"]) {
    assert.ok(!said.includes(secret), `${secret} stays off the narrator's table`);
  }
});

test("the arrival frame drops once something in the scene changes", async (t) => {
  const look = await describe(t, (store) => store.record(
    { type: "transition_feature", sceneId: "square", featureId: "well", transitionId: "destapar", cause: { sourceId: "ana" } },
    { sessionId, actor: "dm" }));
  const scene = await look("escena");
  assert.equal(scene.arrivalFrame, undefined);
  assert.deepEqual(scene.features, [{ name: "Pozo", state: "abierto" }]);
});
