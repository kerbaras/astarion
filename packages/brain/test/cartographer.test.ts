import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CanonEvent, Navigation } from "@astarion/engine";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import {
  CARTOGRAPHER_SYSTEM, cartographerAlerts, mapOverview, partyLocationId, planRoute, planSceneRoute, withCartographer,
} from "../src/cartographer.js";
import { createDefaultContextSystem, createGameMasterContextSystem, tableKnowledge } from "../src/context-system.js";
import type { BrainContextRequest, ContextBundle, ContextTool, NarratorContextRequest } from "../src/context-system.js";
import type { DmModel, Reply } from "../src/model.js";
import { DmTracer } from "../src/observability.js";
import type { TurnTrace } from "../src/observability.js";
import { buildSceneOutcome } from "../src/scene-outcome.js";
import { planTurn, turnPlanSchema } from "../src/turn-plan.js";
import type { PlanContext } from "../src/turn-plan.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";

const sessionId = "map-test";
const scene = (id: string, locationId: string, x: number, features: CampaignPackageV2["kit"]["topologies"][number]["scenes"][number]["features"] = []) =>
  ({ id, locationId, name: id, regionId: "vale", x, y: 0, question: `What waits at ${id}?`, npcIds: [], features });
const place = (id: string, name: string, x: number, initialSceneId: string) => ({ id, name, regionId: "vale", x, y: 0, initialSceneId });

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "vale_map", title: "Vale map",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "es", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          place("town", "Phandalin", 0, "square"), place("road", "Triboar Trail", 1, "path"),
          { ...place("temple", "Hollow Temple", 2, "nave"), gmNotes: "The altar lever opens the stair." }, place("crypt", "Crypt", 3, "vault"),
          place("ridge", "Ridge", 4, "lookout"),
        ],
        connections: [
          { id: "town_road", between: ["town", "road"], kind: "road", travelHours: 2 },
          { id: "road_temple", between: ["road", "temple"], kind: "trail", travelHours: 1 },
          { id: "secret_stair", between: ["temple", "crypt"], kind: "hidden_passage", hidden: true,
            requires: [{ type: "clue_discovered", clueId: "lever" }] },
          { id: "ridge_drop", between: ["ridge", "town"], kind: "trail", oneWay: true, travelHours: 3 },
        ],
        entities: [
          { id: "dragon", name: "Venomfang", initialLocationId: "ridge" },
          { id: "shade", name: "Shade", initialLocationId: "crypt", hidden: true, gmNotes: "Guards the vault." },
        ],
        scenes: [
          scene("square", "town", 0),
          { ...scene("path", "road", 1, [{ id: "gate", name: "Gate", initialState: "shut", states: ["shut"] }]), npcIds: ["warden"] },
          scene("nave", "temple", 2, [{ id: "altar", name: "Altar", initialState: "still", states: ["still"] }]),
          { ...scene("vault", "crypt", 3), terminal: true }, scene("lookout", "ridge", 4), scene("nave_open", "temple", 2),
        ],
        sceneTriggers: [{ id: "stair_found", when: [{ type: "clue_discovered", clueId: "lever" }],
          setScene: { locationId: "temple", sceneId: "nave_open" } }],
        routes: [
          { id: "walk_out", from: "square", to: "path", method: "travel", requires: [] },
          { id: "walk_back", from: "path", to: "square", method: "travel", requires: [] },
          { id: "climb", from: "path", to: "lookout", method: "travel", requires: [] },
          { id: "drop", from: "lookout", to: "square", method: "travel", requires: [] },
          { id: "walk_on", from: "path", to: "nave", method: "travel", requires: [] },
          { id: "fight", from: "path", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "path", to: "nave", method: "social", npcId: "warden", offerId: "escort", requires: [] },
          { id: "search", from: "path", to: "nave", method: "investigation", clueId: "key", requires: [] },
          { id: "descend", from: "nave", to: "vault", method: "travel", requires: [] },
          { id: "descend_open", from: "nave_open", to: "vault", method: "travel", requires: [] },
        ],
      }],
      npcs: [{ id: "warden", name: "Warden", archetype: "Guard", want: "Keep the road shut", fear: "Raiders",
        boundary: "No strangers at night", voice: "Gruff", offers: [{ id: "escort", terms: "Escort us", cost: "Pay the toll" }] }],
      clues: [
        { id: "key", fact: "The gate key hangs inside",
          discoveries: [{ topologyId: "vale", sceneId: "path", featureId: "gate", method: "inspect" }] },
        { id: "lever", fact: "A lever behind the altar",
          discoveries: [{ topologyId: "vale", sceneId: "nave", featureId: "altar", method: "inspect" }] },
      ],
      objectives: [{ id: "reach", topologyId: "vale", goal: "Cross the road", routeIds: ["fight", "talk", "search"] }],
      complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

const ana: CharacterSheet = {
  id: "ana", name: "Ana", job: "mago", gender: "femenino", weapon: "baston", armor: "ninguna",
  stats: { INT: 3, PER: 2, AGI: 1, VIT: 0, FUE: -1 }, trainedSkills: ["investigar"], jobSkills: [],
  level: 1, xp: 0, hp: 10, maxHp: 10, mp: 10, maxMp: 10,
  inventory: { weapons: ["baston"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
  conditions: [], caido: false, zone: "cerca",
  deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
};

function table(t: TestContext, adventure = kit()) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const setup = { sessionId, actor: "setup" };
  store.initialize(adventure, 7, setup);
  store.record({ type: "enter_scene", sceneId: "square", cause: { sourceId: "setup" } }, setup);
  store.record({ type: "set_sheet", playerId: "ana", sheet: ana }, setup);
  const dm = { sessionId, actor: "dm" };
  return {
    store,
    state: () => replay(store.read(), d20Ruleset),
    travel: (sceneId: string, routeId: string, navigation?: Navigation) =>
      store.record({ type: "travel", sceneId, routeId, actorIds: ["ana"], cause: { sourceId: "ana" }, ...(navigation && { navigation }) }, dm),
    move: (entityId: string, locationId: string, navigation?: Navigation) =>
      store.record({ type: "move_entity", entityId, locationId, reason: "patrol", ...(navigation && { navigation }) }, dm),
  };
}

function brainRequest(store: SqliteCanonLog, turn: number): BrainContextRequest {
  const events = store.read();
  const state = replay(events, d20Ruleset);
  return { sessionId, turn, state, events, inputs: [], planContext: {} as PlanContext, knowledge: tableKnowledge(state, sessionId) };
}


test("routes take the fastest open way and name the legs whose requirements still fail", (t) => {
  const { state, travel } = table(t);
  travel("square", "walk_out");
  travel("path", "walk_on");
  const now = state();
  assert.equal(partyLocationId(now, sessionId), "temple");

  const back = planRoute(now, "temple", "town");
  assert.equal(back.status, "open");
  assert.deepEqual(back.status === "open" && [back.route.locationIds, back.route.hours], [["temple", "road", "town"], 3]);

  const crypt = planRoute(now, "temple", "crypt");
  assert.equal(crypt.status, "blocked");
  assert.deepEqual(crypt.status === "blocked" && crypt.blockedBy.map(({ connectionId, hidden, requires }) => ({ connectionId, hidden, requires })), [
    { connectionId: "secret_stair", hidden: true, requires: [{ type: "clue_discovered", clueId: "lever" }] },
  ]);
  assert.deepEqual(crypt.sightings.map(({ entityId, where, hidden }) => ({ entityId, where, hidden })), [
    { entityId: "shade", where: "destination", hidden: true },
  ]);

  assert.deepEqual(planRoute(now, "town", "ridge"), { status: "unreachable", fromLocationId: "town", toLocationId: "ridge" },
    "a one-way trail is never walked backwards");
  assert.equal(planRoute(now, "ridge", "town").status, "open");
});

test("a hidden passage opens once canon meets its requirement", (t) => {
  const { store, state, travel } = table(t);
  travel("square", "walk_out");
  travel("path", "walk_on");
  store.record({ type: "reveal_clue", sceneId: "nave", clueId: "lever", method: "inspect", sourceId: "altar",
    recipients: ["ana"], cause: { sourceId: "ana" } }, { sessionId, actor: "dm" });
  const plan = planSceneRoute(state(), sessionId, "descend");
  assert.ok(!("error" in plan));
  assert.equal(plan.status, "open");
  assert.deepEqual(plan.status === "open" && plan.route.legs.map(({ connectionId, open }) => [connectionId, open]), [["secret_stair", true]]);
  assert.deepEqual(planSceneRoute(state(), sessionId, "walk_out"), { error: "La ruta walk_out no sale de la locación del grupo." });
});

test("a scene exit the engine would refuse is reported closed even when the map connection is open", (t) => {
  const { state, travel } = table(t);
  travel("square", "walk_out");
  assert.equal(planRoute(state(), "road", "temple").status, "open");
  assert.deepEqual(planSceneRoute(state(), sessionId, "search"), { error: "La salida search no está abierta: clue key is not discovered" });
});

test("the overview places the party and every roaming entity, with how far each one is", (t) => {
  const { state, move } = table(t);
  move("dragon", "road");
  const overview = mapOverview(state(), sessionId);
  assert.ok(!("error" in overview));
  assert.equal(overview.party.locationId, "town");
  assert.deepEqual(overview.exits.map(({ connectionId, toLocationId, open }) => [connectionId, toLocationId, open]), [["town_road", "road", true]]);
  assert.deepEqual(overview.entities.map(({ entityId, locationId, hoursAway }) => [entityId, locationId, hoursAway]), [
    ["dragon", "road", 2], ["shade", "crypt", 4],
  ]);
});

test("alerts fire once when an entity reaches, nears or crosses the party", (t) => {
  const { store, state, travel, move } = table(t);
  const since = store.read().at(-1)!.seq;
  move("dragon", "road");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, since).map(({ kind, entityId }) => [kind, entityId]), [
    ["entity_approaching", "dragon"],
  ]);

  const beforeTrip = store.read().at(-1)!.seq;
  travel("square", "walk_out");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, beforeTrip).map(({ kind }) => kind), ["entity_at_party"],
    "walking into the dragon's location is an alert");

  const onRoad = store.read().at(-1)!.seq;
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, onRoad), [], "nothing new since the last look");
  move("dragon", "town");
  travel("path", "walk_back");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, onRoad).map(({ kind }) => kind), ["entity_at_party"]);

  const inTown = store.read().at(-1)!.seq;
  move("dragon", "road");
  travel("square", "walk_out");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, inTown).map(({ kind }) => kind), ["entity_at_party"]);
  const back = store.read().at(-1)!.seq;
  move("dragon", "town");
  move("dragon", "road");
  travel("path", "walk_back");
  const crossed = cartographerAlerts(state(), store.read(), sessionId, back);
  assert.deepEqual(crossed.map(({ kind, locationId }) => [kind, locationId]), [["crossed_paths", "road"]],
    "the dragon flew town to road while the party walked road to town");
});

test("alerts remember a patrol met between ordinary travel events", (t) => {
  const { store, state, travel, move } = table(t);
  const since = move("dragon", "road").seq;
  const encounter = travel("square", "walk_out");
  travel("path", "walk_on");
  move("dragon", "ridge");

  assert.equal(partyLocationId(state(), sessionId), "temple");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, since), [
    { kind: "entity_on_route", entityId: "dragon", name: "Venomfang", locationId: "road", seq: encounter.seq },
  ]);
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, encounter.seq), [],
    "an encounter does not repeat after its event has been seen");
});

function multiLegKit() {
  const adventure = kit();
  adventure.kit.topologies[0]!.routes.push({ id: "pilgrimage", from: "square", to: "nave", method: "travel", requires: [] });
  return adventure;
}

test("alerts use intermediate stops in a committed navigation path", (t) => {
  const { store, state, travel, move } = table(t, multiLegKit());
  const since = move("dragon", "road").seq;
  const trip = travel("square", "pilgrimage", { fromLocationId: "town", connectionIds: ["town_road", "road_temple"] });

  assert.equal(partyLocationId(state(), sessionId), "temple");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, since), [
    { kind: "entity_on_route", entityId: "dragon", name: "Venomfang", locationId: "road", seq: trip.seq },
  ]);
});

test("alerts detect an opposite-way crossing on a later navigation leg", (t) => {
  const { store, state, travel, move } = table(t, multiLegKit());
  const since = move("dragon", "temple").seq;
  const patrol = move("dragon", "road", { fromLocationId: "temple", connectionIds: ["road_temple"] });
  travel("square", "pilgrimage", { fromLocationId: "town", connectionIds: ["town_road", "road_temple"] });

  assert.equal(partyLocationId(state(), sessionId), "temple");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, since), [
    { kind: "crossed_paths", entityId: "dragon", name: "Venomfang", locationId: "road", seq: patrol.seq },
  ]);
});

test("an arrival roll sending a patrol back along the final leg is a destination encounter, not a crossing", (t) => {
  const adventure = multiLegKit();
  adventure.kit.topologies[0]!.tables = [{
    id: "patrol_departure", name: "Patrol departure", die: 2, scope: { kind: "location", locationId: "temple" },
    triggers: [{ on: "enter_location" }], entries: [{ kind: "move_entity", range: [1, 2], entityId: "dragon", toLocationId: "road" }],
  }];
  const { store, state, travel, move } = table(t, adventure);
  const since = move("dragon", "temple").seq;
  const trip = travel("square", "pilgrimage", { fromLocationId: "town", connectionIds: ["town_road", "road_temple"] });
  const events = store.read();
  const roll = events.find((event) => event.type === "kit_table_rolled");
  assert.deepEqual(roll?.payload.cause, { kind: "trigger", on: "enter_location", eventSeq: trip.seq });
  const departure = events.at(-1);
  assert.equal(departure?.type, "entity_moved");
  assert.ok(departure.seq > trip.seq, "the patrol left after the party arrived");
  assert.equal(state().sceneWorld?.atlas.entities.get("dragon")?.locationId, "road");
  assert.deepEqual(cartographerAlerts(state(), events, sessionId, since), [
    { kind: "entity_on_route", entityId: "dragon", name: "Venomfang", locationId: "temple", seq: trip.seq },
  ]);
});

test("a scene change where the party stands is not a new encounter", (t) => {
  const { store, state, travel, move } = table(t);
  move("dragon", "temple");
  travel("square", "walk_out");
  travel("path", "walk_on");
  const arrived = store.read().at(-1)!.seq;
  store.record({ type: "reveal_clue", sceneId: "nave", clueId: "lever", method: "inspect", sourceId: "altar",
    recipients: ["ana"], cause: { sourceId: "ana" } }, { sessionId, actor: "dm" });
  assert.equal(state().sessions.get(sessionId)?.sceneId, "nave_open", "the trigger moved the party's scene");
  assert.deepEqual(cartographerAlerts(state(), store.read(), sessionId, arrived), []);
});

test("withCartographer gives the Brain map tools and alerts, traced as cartographer, and leaves the narrator alone", async (t) => {
  const { store, move } = table(t);
  const asked: string[] = [];
  const model: DmModel = {
    async generate(system, messages): Promise<Reply> {
      assert.equal(system, CARTOGRAPHER_SYSTEM);
      asked.push(messages[0]!.role === "user" ? messages[0]!.text : "");
      return { calls: [{ id: "a1", name: "submit_map_answer",
        args: { answer: "Venomfang está en el camino, a dos horas.", locationIds: ["road"], entityIds: ["dragon"] } }] };
    },
  };
  const system = withCartographer(createDefaultContextSystem)({ sessionId, model });
  assert.equal(system.id, "default+cartographer");

  const first = await system.buildBrainContext(brainRequest(store, 1)) as ContextBundle;
  assert.doesNotMatch(first.systemAddendum!, /Alertas del Cartographer/, "no entity is near the party yet");
  move("dragon", "road");
  const second = await system.buildBrainContext(brainRequest(store, 2)) as ContextBundle;
  assert.match(second.systemAddendum!, /Venomfang se movió a road, a un tramo del grupo\./);
  const retry = await system.buildBrainContext(brainRequest(store, 2)) as ContextBundle;
  assert.match(retry.systemAddendum!, /Venomfang se movió a road/, "a planning retry of the same turn keeps its alerts");
  const third = await system.buildBrainContext(brainRequest(store, 3)) as ContextBundle;
  assert.doesNotMatch(third.systemAddendum!, /Alertas del Cartographer/);

  const tool = (name: string) => third.tools!.find(({ tool: { name: toolName } }) => toolName === name) as ContextTool;
  assert.ok(tool("lookup_gm_notes"), "the base system's tools are kept");
  const traces: TurnTrace[] = [];
  const tracer = new DmTracer((trace) => { traces.push(trace); });
  await tracer.turn(sessionId, {}, async () => {
    const route = await tool("map_route").execute({ toLocationId: "temple" });
    assert.deepEqual((route as { sightings: { entityId: string; where: string }[] }).sightings
      .map(({ entityId, where }) => [entityId, where]), [["dragon", "on_route"], ["shade", "adjacent"]]);
    assert.deepEqual(await tool("map_route").execute({ toLocationId: "temple", routeId: "walk_out" }),
      { error: "✖ Indicá toLocationId o routeId, no ambos." });
    assert.deepEqual(await tool("ask_cartographer").execute({ question: "¿Dónde está el dragón?" }),
      { answer: "Venomfang está en el camino, a dos horas.", locationIds: ["road"], entityIds: ["dragon"] });
    return "";
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(asked[0]!, /"entityId":"dragon"/);
  assert.doesNotMatch(asked[0]!, /Guards the vault/, "GM notes stay out of the map brief");
  assert.deepEqual(traces[0]?.observations.filter(({ kind }) => kind === "tool").map(({ name }) => name),
    ["cartographer.route", "cartographer.route", "cartographer.ask"]);

  const narrator = await system.buildNarratorContext({ sessionId, state: brainRequest(store, 3).state } as NarratorContextRequest);
  assert.deepEqual(narrator, {}, "the narrator gets nothing from the Cartographer");
});

test("navigate commits party and roaming movement through the Game Master and replays once", async (t) => {
  const { store, state } = table(t);
  const model: DmModel = {
    async generate(_system, messages, tools) {
      assert.ok(tools.some(({ name }) => name === "navigate"));
      const proposals = messages.filter((message) => message.role === "tool");
      if (!proposals.length) return { calls: [
        { id: "party", name: "navigate", args: { toLocationId: "road" } },
        { id: "dragon", name: "navigate", args: { entityId: "dragon", toLocationId: "temple" } },
      ] };
      const [party, roaming] = proposals.map(({ result }) => result as Record<string, object>);
      assert.deepEqual(party.travel, { kind: "travel", routeId: "walk_out",
        navigation: { fromLocationId: "town", connectionIds: ["town_road"] } });
      assert.deepEqual(roaming.entityMove, { entityId: "dragon", locationId: "temple",
        navigation: { fromLocationId: "ridge", connectionIds: ["ridge_drop", "town_road", "road_temple"] } });
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "walk", actor: "ana", span: "Viajo al camino", ...party.travel }],
        entityMoves: [{ ...roaming.entityMove, reason: "Patrulla." }],
      } }] };
    },
  };
  const system = createGameMasterContextSystem({ sessionId, model });
  const before = store.read();
  const plan = await planTurn(model, { sessionId, runId: sessionId, turn: 1, state: state(), events: before,
    inputs: [{ seat: "ana", text: "Viajo al camino" }], contextSystem: system });
  assert.deepEqual(store.read(), before, "planning never writes");
  const context = { sessionId, actor: "dm" };
  const first = executeTurnPlan(plan, store, context);
  assert.equal(first.results[0]?.status, "applied");
  assert.equal(first.entityMoveRejections, undefined);
  assert.equal(partyLocationId(state(), sessionId), "road");
  assert.equal(state().sceneWorld?.atlas.entities.get("dragon")?.locationId, "temple");
  const committed = store.read();
  const retry = executeTurnPlan(plan, store, context);
  assert.deepEqual(retry.committedSeqs, first.committedSeqs);
  assert.deepEqual(store.read(), committed, "retry preserves both command receipts");
  assert.deepEqual(store.project(), state(), "canon alone reconstructs the movement");
  t.diagnostic(committed.filter(({ seq, type }) => seq > plan.sequence && ["entity_moved", "scene_traveled"].includes(type))
    .map(({ seq, type }) => `#${seq} ${type}`).join("; ") + " — party: town → road; dragon: ridge → temple; retry: no new events");
});

test("navigate requires the chosen scene exit when several open exits share a destination", async (t) => {
  const { store, travel } = table(t);
  travel("square", "walk_out");
  const model: DmModel = { async generate() { throw new Error("navigate should not call a model"); } };
  const system = createGameMasterContextSystem({ sessionId, model });
  const navigate = async (args: object) => (await system.buildBrainContext(brainRequest(store, 1)))
    .tools!.find(({ tool }) => tool.name === "navigate")!.execute(args);

  assert.deepEqual(await navigate({ routeId: "search" }), { error: "No hay una salida de escena habilitada con ese id." });
  store.record({ type: "reveal_clue", sceneId: "path", clueId: "key", method: "inspect", sourceId: "gate",
    recipients: ["ana"], cause: { sourceId: "ana" } }, { sessionId, actor: "dm" });
  assert.deepEqual(await navigate({ toLocationId: "temple" }), {
    error: "Hay más de una salida habilitada; indicá la routeId que eligió el grupo.", routeIds: ["walk_on", "search"],
  });
  assert.deepEqual(await navigate({ routeId: "search" }), {
    travel: { kind: "travel", routeId: "search", navigation: { fromLocationId: "road", connectionIds: ["road_temple"] } },
  });
});

test("navigate rejects unknown and unreachable destinations and never exposes an undiscovered passage", async (t) => {
  const { store, state, travel } = table(t);
  const model: DmModel = { async generate() { throw new Error("navigate should not call a model"); } };
  const system = createGameMasterContextSystem({ sessionId, model });
  const navigate = async (args: object) => (await system.buildBrainContext(brainRequest(store, 1)))
    .tools!.find(({ tool }) => tool.name === "navigate")!.execute(args);
  assert.deepEqual(await navigate({ toLocationId: "nowhere" }), { error: "Locación de destino desconocida." });
  assert.deepEqual(await navigate({ toLocationId: "ridge" }), { error: "No hay un camino abierto al destino." });
  travel("square", "walk_out");
  travel("path", "walk_on");
  const blocked = await navigate({ toLocationId: "crypt" });
  assert.deepEqual(blocked, { error: "No hay un camino abierto al destino." });
  const context = { sessionId, actor: "dm" };
  const navigation = { fromLocationId: "temple", connectionIds: ["secret_stair"] };
  assert.throws(() => store.record({ type: "travel", sceneId: "nave", routeId: "descend", actorIds: ["ana"],
    cause: { sourceId: "ana" }, navigation }, context), /Navigation path is not open/);
  assert.throws(() => store.record({ type: "move_entity", entityId: "shade", locationId: "temple", reason: "Patrol",
    navigation: { ...navigation, fromLocationId: "crypt" } }, context), /Navigation path is not open/);
  const intent = { id: "descend", kind: "travel", actor: "ana", span: "Busco una salida", routeId: "descend", navigation };
  const plan = turnPlanSchema.parse({ runId: sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: intent.span }], intents: [intent],
    narratorCue: { focus: "Shade waits at the secret_stair in Crypt." } });
  const execution = executeTurnPlan(plan, store, context);
  assert.equal(execution.results[0]?.rejection?.code, "route_unavailable");
  assert.equal(partyLocationId(state(), sessionId), "temple");
  const events = store.read();
  const current = state();
  const outcome = buildSceneOutcome({ sessionId, state: current, events, execution, delivered: [] });
  const knowledge = tableKnowledge(current, sessionId);
  system.onPlan?.(plan);
  const narration = await system.buildNarratorContext({ sessionId, turn: 1, events, state: current, outcome, knowledge,
    isPublicText: (text) => knowledge.isPublicTranscriptText(text) && knowledge.routeText(text) === text });
  assert.doesNotMatch(JSON.stringify({ outcome, narration }), /secret_stair|crypt|vault|shade|lever/iu);

  store.record({ type: "reveal_clue", sceneId: "nave", clueId: "lever", method: "inspect", sourceId: "altar",
    recipients: ["ana"], cause: { sourceId: "ana" } }, context);
  const opened = await navigate({ toLocationId: "crypt" }) as { travel: object };
  assert.deepEqual(opened.travel, { kind: "travel", routeId: "descend_open", navigation });
  const next = turnPlanSchema.parse({ ...plan, turn: 2, sequence: state().seq, intents: [{ ...intent, ...opened.travel }] });
  const applied = executeTurnPlan(next, store, context);
  assert.equal(applied.results[0]?.status, "applied");
  assert.equal(partyLocationId(state(), sessionId), "crypt");
  const arrival = buildSceneOutcome({ sessionId, state: state(), events: store.read(), execution: applied, delivered: [] });
  assert.match(JSON.stringify(arrival), /llega a vault/);
  assert.doesNotMatch(JSON.stringify(arrival), /secret_stair|shade/iu);
});

const travelPlan = (store: SqliteCanonLog, turn: number, routeId: string, passTime?: { minutes: number; reason: string }) =>
  turnPlanSchema.parse({ runId: sessionId, turn, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Nos ponemos en camino" }],
    intents: [{ id: `go-${turn}`, kind: "travel", actor: "ana", span: "Nos ponemos en camino", routeId }],
    ...(passTime && { tableActions: { passTime } }) });

test("a long trip passes the kit's travel hours even when the plan sets no time, and a dawn on the road rolls the day's table", (t) => {
  const adventure = kit();
  const [topology] = adventure.kit.topologies;
  topology.connections![0].travelHours = 26;
  topology.tables = [{ id: "dragon_day", name: "Dragon's day", die: 2, scope: { kind: "global" }, triggers: [{ on: "new_day" }],
    entries: [
      { range: [1, 1], kind: "move_entity", entityId: "dragon", toLocationId: "temple" },
      { range: [2, 2], kind: "move_entity", entityId: "dragon", toLocationId: "crypt" },
    ] }];
  const { store, state } = table(t, adventure);
  const execution = executeTurnPlan(travelPlan(store, 1, "walk_out"), store, { sessionId, actor: "dm" });
  assert.equal(execution.results[0]?.status, "applied");
  assert.equal(partyLocationId(state(), sessionId), "road");
  assert.equal(state().sceneWorld!.tables.minute, 26 * 60);
  const committed = store.read().filter(({ seq }) => execution.committedSeqs.includes(seq));
  const types = committed.map(({ type }) => type);
  assert.ok(types.indexOf("time_passed") < types.indexOf("scene_traveled"), "the trip's time passes as the party sets out");
  const dawn = committed.filter((event): event is Extract<CanonEvent, { type: "kit_table_rolled" }> => event.type === "kit_table_rolled");
  assert.deepEqual(dawn.map(({ payload }) => [payload.tableId, payload.cause.kind === "trigger" && payload.cause.on]), [["dragon_day", "new_day"]]);
  t.diagnostic(committed.map(({ seq, type }) => `#${seq} ${type}`).join("; "));
});

test("a plan's own trip time counts only when it is longer than the route's travel hours", (t) => {
  const { store, state } = table(t);
  const context = { sessionId, actor: "dm" };
  const minute = () => state().sceneWorld!.tables.minute;
  executeTurnPlan(travelPlan(store, 1, "walk_out", { minutes: 30, reason: "El camino" }), store, context);
  assert.equal(minute(), 2 * 60, "the road takes its two hours, not the plan's half hour");
  executeTurnPlan(travelPlan(store, 2, "walk_back", { minutes: 5 * 60, reason: "Vuelven despacio, con barro" }), store, context);
  assert.equal(minute(), 7 * 60, "a slower trip than the road's hours keeps the plan's time");
  assert.equal(store.read().filter(({ type }) => type === "time_passed").length, 2, "each trip passes its time once");
});

test("a trip longer than a week passes all of its hours, a week at a time, and rolls every dawn on the road", (t) => {
  const adventure = kit();
  const [topology] = adventure.kit.topologies;
  topology.connections![0].travelHours = 9 * 24;
  topology.tables = [{ id: "dawn", name: "Dawn", die: 2, scope: { kind: "global" }, triggers: [{ on: "new_day" }],
    entries: [{ range: [1, 2], kind: "cue", cue: "The sun rises over the road." }] }];
  const { store, state } = table(t, adventure);
  const execution = executeTurnPlan(travelPlan(store, 1, "walk_out"), store, { sessionId, actor: "dm" });
  assert.equal(execution.results[0]?.status, "applied");
  assert.equal(execution.tableRejections, undefined);
  assert.equal(state().sceneWorld!.tables.minute, 9 * 24 * 60);
  const committed = store.read().filter(({ seq }) => execution.committedSeqs.includes(seq));
  assert.deepEqual(committed.flatMap((event) => event.type === "time_passed" ? [event.payload.minutes] : []), [7 * 24 * 60, 2 * 24 * 60]);
  assert.equal(committed.filter(({ type }) => type === "kit_table_rolled").length, 9);
});
