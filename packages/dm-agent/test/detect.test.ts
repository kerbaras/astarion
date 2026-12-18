import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay, resumeRule } from "@astarion/engine";
import type { Command } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2, StakesCheckDefinition } from "@astarion/package-schema";
import { createGameMasterContextSystem, tableKnowledge } from "../src/context-system.js";
import { detectTool } from "../src/index.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { buildPlanContext } from "../src/turn-plan.js";

const sessionId = "detect-test";
const cause = { sourceId: "setup" };
const clueCheck: StakesCheckDefinition = {
  id: "buscar_grabado", target: { type: "clue", clueId: "grabado" }, stat: "PER", skill: "percibir", dc: 8,
  reason: "Distinguir el grabado", success: [{ type: "clue", clueId: "grabado", method: "inspect", sourceId: "pared" }],
  failure: [{ type: "clock", clockId: "ruido", amount: 1 }], natural20: [],
  natural1: [{ type: "clock", clockId: "ruido", amount: 2 }],
};
const featureCheck: StakesCheckDefinition = {
  ...clueCheck, id: "buscar_baldosa", target: { type: "feature", featureId: "baldosa" }, reason: "Palpar la baldosa",
  success: [{ type: "feature", featureId: "baldosa", transitionId: "destapar" }],
};
const blockedCheck: StakesCheckDefinition = {
  ...featureCheck, id: "buscar_escotilla", target: { type: "feature", featureId: "escotilla" }, reason: "Palpar la escotilla",
  requiresReach: true, success: [{ type: "feature", featureId: "escotilla", transitionId: "destapar" }],
};

function setup(t: TestContext, sceneId = "patio", editKit?: (kit: CampaignPackageV2["kit"]) => void) {
  const kit: CampaignPackageV2 = {
    schemaVersion: 2, id: "detect_kit", title: "El patio", ruleset: { id: "astarion-d20", version: "0.3.0" },
    language: "es", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "valle", name: "Valle" }],
      topologies: [{
        id: "valle", entrySceneId: "patio",
        locations: [
          { id: "torre", name: "Torre", regionId: "valle", x: 0, y: 0, initialSceneId: "patio" },
          { id: "refugio", name: "Refugio", regionId: "valle", x: 1, y: 0, initialSceneId: "sala" },
        ],
        scenes: [
          {
            id: "patio", name: "Patio", regionId: "valle", locationId: "torre", x: 0, y: 0,
            question: "¿Qué hacen?", npcIds: ["guardia"],
            features: [
              { id: "pared", name: "Pared", initialState: "visible", states: ["visible"] },
              { id: "baldosa", name: "Baldosa móvil", initialState: "hidden", states: ["hidden", "visible"],
                transitions: [{ id: "destapar", from: "hidden", to: "visible", action: "Destapar la baldosa" }] },
              { id: "escotilla", name: "Escotilla de bronce", initialState: "hidden", states: ["hidden", "visible"], zone: "lejos",
                transitions: [{ id: "destapar", from: "hidden", to: "visible", action: "Destapar la escotilla" }] },
            ],
            checks: [clueCheck, featureCheck, blockedCheck],
            clocks: [{ id: "ruido", name: "Ruido", segments: 4, signal: "Cruje el piso", onFillComplicationId: "eco" }],
          },
          { id: "sala", name: "Sala", regionId: "valle", locationId: "refugio", x: 1, y: 0,
            question: "¿Qué hacen?", npcIds: [], features: [], terminal: true },
        ],
        connections: [
          { id: "atajo_ceniza", between: ["torre", "refugio"], kind: "hidden_passage", oneWay: true,
            requires: [{ type: "clue_discovered", clueId: "grabado" }] },
          { id: "puerta_azabache", between: ["torre", "refugio"], kind: "door", hidden: true, oneWay: true },
          { id: "camino", between: ["torre", "refugio"], kind: "road" },
        ],
        entities: [
          { id: "velaria", name: "Velaria Silente", initialLocationId: "torre", hidden: true },
          { id: "viajero", name: "Viajero", initialLocationId: "torre" },
        ],
        routes: [
          { id: "salida", from: "patio", to: "sala", method: "travel", requires: [] },
          { id: "combate", from: "patio", to: "sala", method: "combat", npcId: "guardia", requires: [] },
          { id: "trato", from: "patio", to: "sala", method: "social", npcId: "guardia", offerId: "paso", requires: [] },
          { id: "pista", from: "patio", to: "sala", method: "investigation", clueId: "grabado", requires: [] },
        ],
      }],
      npcs: [{ id: "guardia", name: "Guardia", archetype: "Centinela", want: "Custodiar la entrada", fear: "Perder la llave",
        boundary: "No entran armados", voice: "Grave", offers: [{ id: "paso", terms: "Los deja pasar", cost: "Dejar las armas" }] }],
      clues: [{ id: "grabado", fact: "El grabado señala el refugio secreto.",
        discoveries: [{ topologyId: "valle", sceneId: "patio", featureId: "pared", method: "inspect" }] }],
      objectives: [{ id: "llegar", topologyId: "valle", goal: "Llegar a la sala", routeIds: ["combate", "trato", "pista"] }],
      complications: [{ id: "eco", topologyId: "valle", sceneId: "patio", cue: "Resuena un golpe" }],
      twists: [], bosses: [], palettes: [],
    },
  };
  editKit?.(kit.kit);
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const record = (command: Command, actor = "dm") => store.record(command, { sessionId, actor });
  store.initialize(kit, 7, { sessionId, actor: "dm" });
  record({ type: "enter_scene", sceneId: "patio", cause });
  for (const id of ["ana", "bea"]) {
    const sheet: CharacterSheet = {
      id, name: id, job: "guerrero", gender: "femenino", weapon: "mandoble", armor: "ninguna",
      stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: [], jobSkills: [],
      level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
      inventory: { weapons: ["mandoble"], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
      conditions: [], caido: false, zone: "cerca", deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
    };
    record({ type: "set_sheet", playerId: id, sheet });
  }
  if (sceneId === "sala") record({ type: "travel", sceneId: "patio", routeId: "salida", actorIds: ["ana", "bea"], cause });
  const request = () => {
    const events = store.read();
    const state = replay(events, d20Ruleset);
    const inputs = [{ seat: "bea", text: "Busco por acá." }];
    return { state, events, sessionId, inputs, turn: 1, knowledge: tableKnowledge(state, sessionId),
      planContext: buildPlanContext(state, events, sessionId, inputs) };
  };
  return { store, record, request };
}

test("detect ranks authored discoveries by focus, reports blockers and local hidden map records, and does not write or roll", (t) => {
  const { store, request } = setup(t);
  const brain = request();
  const snapshot = structuredClone(brain.state);
  const result = detectTool(brain).execute({ focus: "báldosa" });
  assert.ok(!("error" in result));
  assert.equal(result.locationId, "torre");
  assert.equal(result.sceneId, "patio");
  assert.equal(result.heroId, "bea");
  assert.deepEqual(result.eligibleChecks, [
    { checkId: "buscar_baldosa", eligible: true, alreadyDiscovered: false },
    { checkId: "buscar_grabado", eligible: true, alreadyDiscovered: false },
    { checkId: "buscar_escotilla", eligible: false, blocker: "Feature is out of range", alreadyDiscovered: false },
  ]);
  assert.deepEqual(result.hiddenPassages, [
    { id: "atajo_ceniza", to: "refugio", kind: "hidden_passage", requirementsMet: false },
    { id: "puerta_azabache", to: "refugio", kind: "door", requirementsMet: true },
  ]);
  assert.deepEqual(result.hiddenEntities, [{ id: "velaria", name: "Velaria Silente" }]);
  assert.match(result.nextStep, /kind:"check".*checkId:"buscar_baldosa".*submit_turn_plan/u);
  assert.doesNotMatch(JSON.stringify(result), /El grabado señala/u);
  assert.deepEqual(brain.state, snapshot);
  assert.deepEqual(store.read(), brain.events);
});

test("detect marks canon discoveries and does not propose repeating them", (t) => {
  const { store, record, request } = setup(t);
  record({ type: "reveal_clue", sceneId: "patio", clueId: "grabado", method: "inspect", sourceId: "pared",
    recipients: ["ana"], cause });
  const roll = record({ type: "resolve_stakes_check", playerId: "ana", checkId: "buscar_baldosa", manual: true });
  assert.equal(roll.type, "roll_requested");
  record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces: [16] } }, "ana");
  record(resumeRule(store.project(), roll.payload.rollId));
  const tool = detectTool(request());
  const result = tool.execute({ heroId: "ana" });
  assert.ok(!("error" in result));
  assert.deepEqual(result.eligibleChecks.filter(({ alreadyDiscovered }) => alreadyDiscovered).map(({ checkId }) => checkId),
    ["buscar_grabado", "buscar_baldosa"]);
  assert.equal(result.hiddenPassages[0].requirementsMet, true);
  assert.doesNotMatch(result.nextStep, /submit_turn_plan/u);
  const otherHero = tool.execute({ focus: "grabado" });
  assert.ok(!("error" in otherHero));
  assert.equal(otherHero.eligibleChecks[0].alreadyDiscovered, false);
  assert.match(otherHero.nextStep, /checkId:"buscar_grabado"/u);
});

test("an NPC warning about a hidden tile does not locate the tile", (t) => {
  const { record, request } = setup(t, "patio", ({ clues }) => {
    clues.push({
      id: "aviso_baldosa", fact: "Hay una trampa bajo una baldosa del patio.",
      discoveries: [
        { topologyId: "valle", sceneId: "patio", featureId: "baldosa", method: "inspect" },
        { topologyId: "valle", sceneId: "patio", npcId: "guardia", method: "ask" },
      ],
    });
  });
  record({ type: "npc_dialogue", sceneId: "patio", npcId: "guardia", response: { kind: "answer", clueId: "aviso_baldosa" },
    recipients: ["ana"], cause });
  const brain = request();
  assert.equal(brain.state.sceneWorld?.clues.get("aviso_baldosa")?.discoveries[0]?.method, "ask");
  assert.equal(brain.state.sceneWorld?.scenes.get("patio")?.features.get("baldosa")?.state, "hidden");
  const result = detectTool(brain).execute({ heroId: "ana", focus: "baldosa" });
  assert.ok(!("error" in result));
  assert.deepEqual(result.eligibleChecks[0], { checkId: "buscar_baldosa", eligible: true, alreadyDiscovered: false });
  assert.match(result.nextStep, /checkId:"buscar_baldosa"/u);
});

test("a dialogue check does not become detection because the same clue can also be inspected", (t) => {
  const { request } = setup(t, "patio", ({ clues, topologies }) => {
    clues[0].discoveries.push({ topologyId: "valle", sceneId: "patio", npcId: "guardia", method: "ask" });
    topologies[0].scenes[0].checks!.push({
      ...clueCheck, id: "calmar_guardia", target: { type: "npc", npcId: "guardia" }, skill: "persuadir",
      reason: "Calmar al guardia para que cuente qué dice el grabado",
      success: [{ type: "clue", clueId: "grabado", method: "ask", sourceId: "guardia" }],
    });
  });
  const brain = request();
  assert.deepEqual(brain.planContext.scene?.checks.find(({ id }) => id === "calmar_guardia")?.unavailableFor, []);
  const result = detectTool(brain).execute({ focus: "grabado" });
  assert.ok(!("error" in result));
  assert.ok(!result.eligibleChecks.some(({ checkId }) => checkId === "calmar_guardia"));
  assert.match(result.nextStep, /checkId:"buscar_grabado"/u);
});

const runeFinding = "La runa rota deja entrar agua por la grieta del túnel.";

function runeSetup(t: TestContext) {
  return setup(t, "patio", ({ topologies }) => {
    const patio = topologies[0].scenes[0];
    patio.features.push({
      id: "sello", name: "Sello", initialState: "inestable", states: ["inestable", "leido", "roto"],
      transitions: [
        { id: "leer", from: "inestable", to: "leido", action: "Leer la runa", observation: true, finding: runeFinding },
        { id: "romper", from: "inestable", to: "roto", action: "Romper la runa", finding: "La piedra se parte." },
      ],
    });
    patio.checks!.push({
      ...clueCheck, id: "leer_sello", target: { type: "feature", featureId: "sello" }, observation: true,
      stat: "INT", skill: "saber_arcano", reason: "Descifrar la runa del sello",
      success: [{ type: "feature", featureId: "sello", transitionId: "leer" }],
    }, {
      ...clueCheck, id: "romper_sello", target: { type: "feature", featureId: "sello" }, stat: "FUE", skill: "atletismo",
      reason: "Romper la runa del sello", success: [{ type: "feature", featureId: "sello", transitionId: "romper" }],
    });
  });
}

test("detect proposes reading a visible rune for its finding, but not breaking it", (t) => {
  const { store, record, request } = runeSetup(t);
  const args = { heroId: "ana", focus: "runa" };
  const before = detectTool(request()).execute(args);
  assert.ok(!("error" in before));
  assert.deepEqual(before.eligibleChecks[0], { checkId: "leer_sello", eligible: true, alreadyDiscovered: false });
  assert.ok(!before.eligibleChecks.some(({ checkId }) => checkId === "romper_sello"));
  assert.match(before.nextStep, /checkId:"leer_sello"/u);
  assert.ok(!JSON.stringify(before).includes(runeFinding));

  const roll = record({ type: "resolve_stakes_check", playerId: "ana", checkId: "leer_sello", manual: true });
  assert.equal(roll.type, "roll_requested");
  record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces: [16] } }, "ana");
  record(resumeRule(store.project(), roll.payload.rollId));
  const after = detectTool(request()).execute(args);
  assert.ok(!("error" in after));
  assert.equal(after.eligibleChecks[0].alreadyDiscovered, true);
  assert.doesNotMatch(after.nextStep, /submit_turn_plan/u);
});

test("a shared preposition does not recommend reading a rune when looking for a passage", (t) => {
  const { request } = runeSetup(t);
  const result = detectTool(request()).execute({ focus: "pasadizo por debajo" });
  assert.ok(!("error" in result));
  assert.ok(result.eligibleChecks.some(({ checkId, eligible }) => checkId === "leer_sello" && eligible));
  assert.doesNotMatch(result.nextStep, /submit_turn_plan/u);
});

test("detect proposes the matching check for a short label", (t) => {
  const { request } = setup(t, "patio", ({ clues }) => {
    clues[0].fact = "El grabado señala la marca B2.";
  });
  const result = detectTool(request()).execute({ focus: "B2" });
  assert.ok(!("error" in result));
  assert.match(result.nextStep, /checkId:"buscar_grabado"/u);
});

test("detect returns no proposal in an empty scene and handles invalid input", (t) => {
  const { request } = setup(t, "sala");
  const tool = detectTool(request());
  assert.deepEqual(tool.execute({}), {
    locationId: "refugio", sceneId: "sala", heroId: "bea", eligibleChecks: [], hiddenPassages: [], hiddenEntities: [],
    nextStep: "No hay nada oculto definido acá.",
  });
  assert.deepEqual(tool.execute({ heroId: "intruso" }), { error: "Héroe desconocido: intruso" });
  for (const args of [{ focus: "x".repeat(121) }, { heroId: 10 }, { sceneId: "patio" }]) {
    assert.ok("error" in tool.execute(args));
  }
});

test("detect is Brain-only and the narrator bundle never receives its results or a cue quoting hidden atlas details", async (t) => {
  const { request } = setup(t);
  const brain = request();
  const system = createGameMasterContextSystem({ sessionId, model: { async generate() { return { text: "" }; } } });
  const bundle = await system.buildBrainContext(brain);
  const detect = bundle.tools?.find(({ tool }) => tool.name === "detect");
  assert.ok(detect);
  const result = JSON.stringify(await detect.execute({}));
  assert.match(result, /Velaria Silente/u);
  assert.match(result, /atajo_ceniza/u);
  const { state, events, knowledge, turn } = brain;
  for (const focus of ["Destacá a Velaria Silente.", "Mostrá atajo_ceniza."]) {
    system.onPlan?.({ runId: sessionId, turn, sequence: 1, inputs: [], intents: [], narratorCue: { focus } });
    const narrator = await system.buildNarratorContext({
      state, events, knowledge, turn, sessionId, outcome: { beats: [] } as unknown as SceneOutcome,
      isPublicText: knowledge.isPublicTranscriptText,
    });
    assert.ok(narrator.tools?.every(({ tool }) => tool.name !== "detect"));
    assert.doesNotMatch(JSON.stringify(narrator), /Velaria Silente|atajo_ceniza|hiddenEntities|hiddenPassages/u);
  }
});
