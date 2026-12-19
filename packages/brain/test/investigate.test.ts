import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay, resumeRule } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2, StakesCheckDefinition } from "@astarion/package-schema";
import { tableKnowledge } from "../src/context-system.js";
import type { BrainContextRequest } from "../src/context-system.js";
import { committedFindings } from "../src/findings.js";
import { investigateInContext } from "../src/index.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import { buildPlanContext, turnPlanIntentSchema } from "../src/turn-plan.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";

const ctx = { sessionId: "investigate_test", actor: "dm" };
const hero: CharacterSheet = {
  id: "ana", name: "Ana", job: "mago", weapon: "baston", armor: "ninguna",
  stats: { INT: 3, PER: 2, AGI: 1, VIT: 0, FUE: -1 }, trainedSkills: ["investigar"], jobSkills: [],
  level: 4, xp: 0, hp: 10, maxHp: 10, mp: 10, maxMp: 10,
  inventory: { weapons: ["baston"], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
  conditions: [], caido: false, zone: "cerca",
  deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
};
const panel = { type: "feature", featureId: "panel" } as const;
const gate = { type: "feature", featureId: "gate" } as const;
const failure = [{ type: "clock", clockId: "alarm", amount: 1 }] satisfies StakesCheckDefinition["failure"];
const campaign: CampaignPackageV2 = {
  schemaVersion: 2, id: "search_kit", title: "Sala de mapas", language: "es", toneNotes: [], contentToAvoid: [],
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  kit: {
    regions: [{ id: "vale", name: "Valle" }],
    topologies: [{
      id: "vale", entrySceneId: "hall", openEnded: true,
      locations: [
        { id: "hall", name: "Sala", regionId: "vale", x: 0, y: 0, initialSceneId: "hall" },
        { id: "crypt", name: "Cripta", regionId: "vale", x: 1, y: 0, initialSceneId: "crypt" },
      ],
      connections: [
        { id: "secret_stair", between: ["hall", "crypt"], oneWay: true, kind: "hidden_passage", hidden: true,
          requires: [{ type: "feature_state", sceneId: "hall", featureId: "panel", state: "open" }] },
        { id: "sealed_tunnel", between: ["crypt", "hall"], kind: "hidden_passage", hidden: true,
          requires: [{ type: "quest_flag", questId: "tunnel_open" }] },
      ],
      scenes: [{
        id: "hall", locationId: "hall", name: "Sala de mapas", regionId: "vale", x: 0, y: 0, question: "¿Qué revisan?",
        npcIds: ["guard"],
        features: [
          { id: "urn", name: "Ánfora", initialState: "intacta", states: ["intacta"], zone: "lejos" },
          { id: "panel", name: "Panel", initialState: "hidden", states: ["hidden", "open"], zone: "cerca",
            transitions: [{ id: "lift", from: "hidden", to: "open", action: "Levantar el panel" }] },
          { id: "drawer", name: "Cajón", initialState: "oculto", states: ["oculto"] },
          { id: "gate", name: "Reja de hierro", initialState: "closed", states: ["closed", "forced"],
            transitions: [{ id: "force", from: "closed", to: "forced", action: "Forzar la reja de hierro" }] },
        ],
        checks: [
          { id: "read_panel", target: panel, stat: "INT", skill: "investigar", dc: 13, reason: "Leer las marcas del panel",
            requiresReach: true, success: [{ ...panel, transitionId: "lift" }], failure, natural20: [], natural1: failure },
          { id: "force_gate", target: gate, stat: "FUE", skill: "atletismo", dc: 14, reason: "Forzar la reja de hierro",
            success: [{ ...gate, transitionId: "force" }], failure, natural20: [], natural1: failure },
        ],
        clocks: [{ id: "alarm", name: "Alarma", segments: 3, signal: "Suenan pasos.", onFillComplicationId: "bell" }],
      }, {
        id: "crypt", locationId: "crypt", name: "Cripta", regionId: "vale", x: 1, y: 0, question: "¿Qué revisan?",
        npcIds: [], features: [], terminal: true,
      }],
      routes: [
        { id: "crypt_fight", from: "hall", to: "crypt", method: "combat", npcId: "guard", requires: [] },
        { id: "crypt_deal", from: "hall", to: "crypt", method: "social", npcId: "guard", offerId: "pass", requires: [] },
        { id: "crypt_panel", from: "hall", to: "crypt", method: "stealth", featureId: "panel", requires: [] },
      ],
    }],
    npcs: [{ id: "guard", name: "Sereno", archetype: "Centinela", want: "Vigilar", fear: "La niebla",
      boundary: "No baja a oscuras", voice: "Seca", offers: [{ id: "pass", terms: "Ceder el paso", cost: "Una vela" }] }],
    complications: [{ id: "bell", topologyId: "vale", sceneId: "hall", cue: "Suena la campana." }],
    clues: [], objectives: [{ id: "reach", topologyId: "vale", goal: "Llegar a la cripta",
      routeIds: ["crypt_fight", "crypt_deal", "crypt_panel"] }],
    twists: [], bosses: [], palettes: [],
  },
};

function setup(t: TestContext, sheet = hero, kit = campaign, topologyId = kit.kit.topologies[0].id) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const topology = kit.kit.topologies.find(({ id }) => id === topologyId);
  assert.ok(topology);
  store.initialize(kit, 7, ctx, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet }, ctx);
  const request = (): BrainContextRequest => {
    const events = store.read();
    const state = replay(events, d20Ruleset);
    return { ...ctx, turn: 1, events, state, inputs: [], knowledge: tableKnowledge(state, ctx.sessionId),
      planContext: buildPlanContext(state, events, ctx.sessionId, []) };
  };
  return { store, request };
}

const inspect = (target: string) => ({ actor: "ana", target });
function investigate(...args: Parameters<typeof investigateInContext>) {
  const result = investigateInContext(...args);
  if ("error" in result) assert.fail(result.error);
  return result;
}

test("investigate rejects unknown or unconscious actors and invalid args", (t) => {
  const { request } = setup(t, { ...hero, hp: 0, caido: true });
  for (const args of [inspect("panel"), { actor: "npc", target: "panel" }, inspect(" "), { ...inspect("panel"), reveal: true }]) {
    assert.ok("error" in investigateInContext(request(), args));
  }
});

test("investigate matches visible features with player phrasing, reports reach and proposes observe", (t) => {
  const { request } = setup(t);
  const [result] = investigate(request(), { ...inspect("Reviso el anfora"), method: "desde acá" }).matches;
  assert.deepEqual(result, { kind: "feature", id: "urn", name: "Ánfora", inReach: false, needsRoll: false,
    intent: { kind: "observe", actor: "ana", featureId: "urn" } });
});

test("inspecting a gate does not propose its force check", (t) => {
  const { request } = setup(t);
  const result = investigate(request(), inspect("Reviso la reja de hierro"));
  assert.deepEqual(result.matches.map(({ intent }) => intent), [{ kind: "observe", actor: "ana", featureId: "gate" }]);
});

test("the service gate search matches the check that reveals its clue", (t) => {
  const { request } = setup(t, hero, loadDemoKitCampaign());
  const initial = request();
  for (const target of ["Compuerta de Servicio", "compuerta_lateral", "paso_de_la_compuerta",
    "pasador de bronce", "pestillo de bronce", "aflojar_pasador"]) {
    const result = investigate(initial, inspect(target));
    assert.deepEqual(result.matches.map(({ intent }) => intent), [
      { kind: "check", actor: "ana", checkId: "inspeccionar_compuerta" },
    ]);
    assert.equal(result.matches[0].hiddenFromNarrator, true);
    assert.doesNotMatch(JSON.stringify(result), /pasador de bronce/u);
  }
});

test("inspecting the chain does not suggest a service gate check", (t) => {
  const { request } = setup(t, hero, loadDemoKitCampaign());
  const result = investigate(request(), inspect("la cadena"));
  assert.deepEqual(result.matches.map(({ intent }) => intent), [
    { kind: "observe", actor: "ana", featureId: "cadena_del_sendero" },
  ]);
});

test("a clue mentioning the guarded threshold does not redirect its search to the service gate", (t) => {
  const { request } = setup(t, hero, loadDemoKitCampaign());
  const result = investigate(request(), inspect("umbral vigilado"));
  assert.deepEqual(result.matches, []);
  assert.equal(result.fallback?.intent.kind, "improvise");
});

test("investigate proposes a roll without touching canon; only the engine resolves the check", (t) => {
  const { request, store } = setup(t);
  const initial = request();
  const snapshot = structuredClone(initial.state);
  const [result] = investigate(initial, inspect("panel")).matches;
  assert.equal(result.kind, "check");
  assert.equal(result.hiddenFromNarrator, true);
  assert.deepEqual([result.stat, result.skill, result.dc, result.bonus, result.inReach], ["INT", "investigar", 13, 5, true]);
  assert.deepEqual(result.intent, { kind: "check", actor: "ana", checkId: "read_panel" });
  assert.deepEqual(initial.state, snapshot);
  assert.deepEqual(store.read(), initial.events);

  const span = "Reviso el panel";
  const intent = turnPlanIntentSchema.parse({ ...result.intent, id: "i1", span });
  const execution = executeTurnPlan({ runId: ctx.sessionId, turn: 1, sequence: initial.state.seq,
    inputs: [{ seat: "ana", text: span }], intents: [intent] }, store, ctx, { manualRolls: true });
  assert.equal(execution.results[0].status, "awaiting_roll");
  const [pending] = investigate(request(), inspect("panel")).matches;
  assert.match(pending.blocked ?? "", /already open/u);
  assert.equal(pending.intent, undefined);

  const rollId = execution.results[0].rollId!;
  store.record({ type: "answer_roll", rollId, answer: { faces: [18] } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(request().state, rollId), ctx);
  const resolved = investigate(request(), inspect("panel")).matches;
  assert.ok(resolved.some(({ alreadyResolved, intent }) => alreadyResolved && !intent));
  assert.ok(resolved.some(({ intent }) => intent?.kind === "observe"));
});

test("investigate proposes searching a defeated body, not a living NPC", (t) => {
  const { request, store } = setup(t);
  assert.deepEqual(investigate(request(), inspect("Sereno")).matches, []);
  store.record({ type: "change_npc_disposition", sceneId: "hall", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  for (const target of ["Sereno", "el cadáver"]) {
    const [body] = investigate(request(), inspect(target)).matches;
    assert.deepEqual(body.intent, { kind: "search_body", actor: "ana", npcId: "guard", bodyAction: "search" });
    assert.equal(body.needsRoll, false);
  }
});

test("investigate matches hidden passages and features without presenting them as observations", (t) => {
  const { request } = setup(t);
  const [route] = investigate(request(), inspect("secret_stair")).matches;
  assert.equal(route.id, "secret_stair");
  assert.equal(route.hiddenFromNarrator, true);
  assert.deepEqual(route.intent, { kind: "check", actor: "ana", checkId: "read_panel" });
  const [feature] = investigate(request(), inspect("Cajon")).matches;
  assert.equal(feature.id, "drawer");
  assert.equal(feature.hiddenFromNarrator, true);
  assert.equal(feature.intent?.improvisation?.skill, "percibir");
});

test("searching for the flooded route proposes observation instead of persuading the messenger", (t) => {
  const { request } = setup(t, hero, loadDemoKitCampaign(), "compuerta_inundada");
  const result = investigate(request(), inspect("Bóveda de Raíces"));
  assert.deepEqual(result.matches.map(({ id, intent }) => [id, intent]), [
    ["seguir_carta", { kind: "observe", actor: "ana", observationResult: "La búsqueda no revela por dónde seguir." }],
  ]);
  assert.ok(result.matches[0].blocked);
  assert.equal(result.matches[0].needsRoll, false);
  assert.equal(result.matches[0].hiddenFromNarrator, true);
  assert.equal(result.fallback, undefined);
});

test("a hidden route with an unmet requirement and no unlocking check does not offer a roll", (t) => {
  const { request } = setup(t);
  const result = investigate(request(), inspect("sealed_tunnel"));
  const [route] = result.matches;
  assert.equal(route.id, "sealed_tunnel");
  assert.ok(route.blocked);
  assert.equal(route.needsRoll, false);
  assert.equal(route.intent?.kind, "observe");
  assert.equal(result.fallback, undefined);
});

test("investigate parses a Storyteller cue's check and keeps the secret GM-only", (t) => {
  const { request } = setup(t);
  const [cue] = investigate(request(), inspect("azulejos"), [{
    id: "mural", trigger: "Buscar patrones en los azulejos", requiredCheck: "INT CD 17", secret: "Ocultan una firma.",
  }]).matches;
  assert.equal(cue.gatedCueId, "mural");
  assert.equal(cue.secret, "Ocultan una firma.");
  assert.equal(cue.hiddenFromNarrator, true);
  assert.deepEqual(cue.intent?.improvisation, { id: "investigar", name: "Investigar", target: "self",
    roll: "check", stat: "INT", skill: "investigar", difficulty: "muy_dificil" });
});

test("an improvised gated search does not write the unbound Storyteller secret to canon", (t) => {
  const { request, store } = setup(t);
  const initial = request();
  const secret = "La tinta fue mezclada con ceniza de sauce.";
  const [cue] = investigate(initial, inspect("azulejos"), [{ id: "mural", trigger: "azulejos", secret }]).matches;
  const span = "Reviso los azulejos";
  const intent = turnPlanIntentSchema.parse({ ...cue.intent, id: "i1", span });
  const execution = executeTurnPlan({ runId: ctx.sessionId, turn: 1, sequence: initial.state.seq,
    inputs: [{ seat: "ana", text: span }], intents: [intent] }, store, ctx, { manualRolls: true });
  assert.equal(execution.results[0].status, "awaiting_roll");
  const rollId = execution.results[0].rollId!;
  store.record({ type: "answer_roll", rollId, answer: { faces: [19] } }, { ...ctx, actor: "ana" });
  const resolved = store.record(resumeRule(request().state, rollId), ctx);
  assert.equal(resolved.type, "rule_resolved");
  assert.equal((resolved.payload.outcome as { check?: { success?: boolean } }).check?.success, true);
  const after = request();
  assert.ok(!JSON.stringify(after.events).includes(secret));
  assert.deepEqual(committedFindings(after.state, after.events, ctx.sessionId, after.state.seq), []);
});

test("investigate offers an engine-executable fallback for an unmatched target", (t) => {
  const { request, store } = setup(t);
  const initial = request();
  const result = investigate(initial, inspect("manchas de tinta"));
  assert.deepEqual(result.matches, []);
  assert.deepEqual(result.bonuses, { INT: 5, PER: 2 });
  assert.equal(result.fallback?.intent.improvisation?.difficulty, "media");
  const span = "Busco manchas de tinta";
  const intent = turnPlanIntentSchema.parse({ ...result.fallback?.intent, id: "i1", span });
  const execution = executeTurnPlan({ runId: ctx.sessionId, turn: 1, sequence: initial.state.seq,
    inputs: [{ seat: "ana", text: span }], intents: [intent] }, store, ctx, { manualRolls: true });
  assert.equal(execution.results[0].status, "awaiting_roll");
});
