import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { arrivalSceneId, availableAssets, commit, dueSceneTriggers, ENGINE_ACTOR, locationExits, objectiveOutcome, projectScene, replay, sessionsAtLocation, shownAssets, startRun } from "../src/index.js";
import type { CanonEvent, Command } from "../src/index.js";
import type { CharacterSheet } from "../src/rulesets/d20/index.js";
import { applyLocationSceneChange } from "../src/locations.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const context = { sessionId: "first", actor: "dm" };
const cause = { sourceId: "fixture" };

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "temple_kit", title: "The Temple",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          { id: "town", name: "Town", regionId: "vale", x: 0, y: 0, initialSceneId: "square",
            description: "Low roofs around a muddy square.", gmNotes: "The mayor owes the gnomes money." },
          { id: "temple", name: "Temple", regionId: "vale", x: 3, y: 1, initialSceneId: "nave" },
          { id: "ranch", name: "Ranch", regionId: "vale", x: 5, y: 2, initialSceneId: "ranch_calm" },
        ],
        connections: [
          { id: "temple_road", between: ["town", "temple"], kind: "road", travelHours: 2 },
          { id: "crypt_tunnel", between: ["temple", "ranch"], kind: "hidden_passage", hidden: true,
            requires: [{ type: "feature_state", sceneId: "nave", featureId: "altar", state: "cleansed" }] },
        ],
        sceneTriggers: [{
          id: "town_celebrates",
          when: [
            { type: "feature_state", sceneId: "nave", featureId: "altar", state: "cleansed" },
            { type: "item_held", itemId: "signed_note" },
          ],
          setScene: { locationId: "town", sceneId: "celebration" },
        }],
        scenes: [
          { id: "square", locationId: "town", name: "Square", regionId: "vale", x: 0, y: 0, question: "Who needs help?",
            mood: "wary", npcIds: ["warden"],
            features: [{ id: "gate", name: "Gate", initialState: "shut", states: ["shut"] }] },
          { id: "celebration", locationId: "town", name: "Feast", regionId: "vale", x: 0, y: 0,
            question: "Who gets the credit?", mood: "jubilant", terminal: true, npcIds: [], features: [] },
          { id: "nave", locationId: "temple", name: "Nave", regionId: "vale", x: 3, y: 1, question: "Can the altar be saved?",
            npcIds: [], features: [{ id: "altar", name: "Altar", initialState: "defiled", states: ["defiled", "cleansed"],
              transitions: [{ id: "cleanse", from: "defiled", to: "cleansed", action: "Cleanse it" }] }] },
          { id: "ranch_calm", locationId: "ranch", name: "Ranch", regionId: "vale", x: 5, y: 2, question: "Is it quiet?",
            npcIds: [], features: [] },
          { id: "ranch_burning", locationId: "ranch", name: "Burning ranch", regionId: "vale", x: 5, y: 2,
            question: "Who set the fire?", terminal: true, npcIds: [], features: [] },
        ],
        routes: [
          { id: "to_temple", from: "square", to: "nave", method: "travel", requires: [] },
          { id: "fight", from: "square", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "square", to: "nave", method: "social", npcId: "warden", offerId: "escort", requires: [] },
          { id: "search", from: "square", to: "nave", method: "investigation", clueId: "key", requires: [] },
          { id: "ranch_back", from: "ranch_calm", to: "nave", method: "travel", requires: [] },
          { id: "to_town", from: "nave", to: "square", method: "travel", requires: [] },
          { id: "to_ranch", from: "nave", to: "ranch_calm", method: "travel", requires: [] },
        ],
      }],
      npcs: [{ id: "warden", name: "Warden", archetype: "Guard", want: "Keep the road shut", fear: "Raiders",
        boundary: "No strangers at night", voice: "Gruff",
        offers: [{ id: "escort", terms: "Escort us", cost: "Pay the toll" }] }],
      clues: [{ id: "key", fact: "The gate key hangs inside",
        discoveries: [{ topologyId: "vale", sceneId: "square", featureId: "gate", method: "inspect" }] }],
      objectives: [{ id: "save", topologyId: "vale", goal: "Save the temple", routeIds: ["fight", "talk", "search"] }],
      complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

function hero(id: string): CharacterSheet {
  return {
    id, name: id, job: "guerrero", weapon: "mandoble", armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: [], jobSkills: [], level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
    inventory: { weapons: [], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
    conditions: [], caido: false, zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
}

function table(t: TestContext, input = kit()) {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, actor = context.actor, sessionId = context.sessionId) =>
    log.record(command as Command, { actor, sessionId });
  log.initialize(input, 7, context);
  record({ type: "enter_scene", sceneId: "square", cause });
  record({ type: "set_sheet", playerId: "ana", sheet: hero("ana") });
  const travel = (routeId: string) => record({ type: "travel", sceneId: log.project().sessions.get("first")!.sceneId, routeId,
    actorIds: ["ana"], cause });
  const cleanse = () => record({ type: "transition_feature", sceneId: "nave", featureId: "altar", transitionId: "cleanse", cause });
  const note = () => record({ type: "set_inventory", playerId: "ana", itemId: "signed_note", quantity: 1 });
  const switched = () => log.read().filter((event): event is Extract<CanonEvent, { type: "location_scene_changed" }> =>
    event.type === "location_scene_changed");
  return { log, record, travel, cleanse, note, switched };
}

test("a scoped map is shown in canon and stays in the party album after leaving and replaying", (t) => {
  const input = kit();
  const topology = input.kit.topologies[0];
  const map = { id: "chart", kind: "map" as const, title: "Square", src: "/handouts/square.svg" };
  topology.locations![0]!.assets = [map];
  topology.scenes[2].assets = [{ ...map, id: "temple", revealedByDefault: true }];
  const { log, record, travel } = table(t, input);
  assert.deepEqual(availableAssets(log.project(), "first"), [map]);
  assert.deepEqual(shownAssets(log.project(), "first"), []);
  assert.throws(() => record({ type: "show_asset", assetId: "temple" }), /not available/);
  const shown = record({ type: "show_asset", assetId: "chart" });
  assert.equal(shown.type, "asset_shown");
  assert.throws(() => record({ type: "show_asset", assetId: "chart" }), /not available/);
  travel("to_temple");
  const state = replay(log.read());
  assert.deepEqual(shownAssets(state, "first").map(({ id, presented }) => [id, presented]), [["chart", true], ["temple", false]]);
  assert.deepEqual(availableAssets(state, "first"), []);
  assert.deepEqual(shownAssets(state, "second"), []);
});

test("a kit trigger switches the town to its win scene in the commit that satisfies it", (t) => {
  const { log, travel, cleanse, note, switched } = table(t);
  travel("to_temple");
  cleanse();
  assert.equal(switched().length, 0, "one condition is not enough");
  const noteEvent = note();
  assert.equal(noteEvent.type, "inventory_set", "the command's own event is returned");
  const [fired] = switched();
  assert.deepEqual(fired.payload, { locationId: "town", fromSceneId: "square", toSceneId: "celebration",
    cause: { kind: "trigger", triggerId: "town_celebrates" } });
  assert.equal(fired.seq, noteEvent.seq + 1);
  assert.equal(fired.actor, ENGINE_ACTOR);
  const state = log.project();
  assert.equal(state.sceneWorld!.atlas.locations.get("town")!.currentSceneId, "celebration");
  assert.equal(state.sessions.get("first")!.sceneId, "nave", "an off-screen switch leaves the party where it is");
  note();
  assert.equal(switched().length, 1, "a trigger fires once");
});

test("a quest_flag condition without a flag holds once the quest is set to any value", (t) => {
  const input = kit();
  input.kit.topologies[0].sceneTriggers![0].when = [
    { type: "quest_flag", questId: "job_reward_temple" },
    { type: "quest_flag", questId: "warden_mood", flag: "calm" },
  ];
  const { record, switched } = table(t, input);
  record({ type: "set_quest", questId: "warden_mood", flag: "angry" });
  record({ type: "set_quest", questId: "job_reward_temple", flag: { presenter: "ana", amount: 50 } });
  assert.equal(switched().length, 0, "a condition with a flag still needs that exact value");
  record({ type: "set_quest", questId: "warden_mood", flag: "calm" });
  assert.equal(switched().length, 1);
});

test("travel arrives at whatever is happening at the destination location now", (t) => {
  const { log, travel, cleanse, note } = table(t);
  travel("to_temple");
  cleanse();
  note();
  travel("to_town");
  const state = log.project();
  assert.equal(state.sessions.get("first")!.sceneId, "celebration");
  assert.equal(projectScene(state, "first")!.name, "Feast");
  assert.equal(arrivalSceneId(state.sceneWorld!, "square"), "celebration");
  assert.deepEqual(sessionsAtLocation(state, "town"), ["first"]);
});

test("a trigger that fires where the party stands moves the party into the new scene", (t) => {
  const input = kit();
  input.kit.topologies[0].sceneTriggers![0].when = [{ type: "item_held", itemId: "signed_note" }];
  const { log, note } = table(t, input);
  note();
  const state = log.project();
  assert.equal(state.sessions.get("first")!.sceneId, "celebration");
  assert.deepEqual(state.sceneWorld!.visits.get("first")!.map(({ sceneId, exited }) => [sceneId, Boolean(exited)]),
    [["square", true], ["celebration", false]]);
});

test("a trigger waits for the retreat travel of a party that fled together, not for a won fight or a scattered party", (t) => {
  const input = kit();
  input.kit.topologies[0].sceneTriggers![0].when = [{ type: "item_held", itemId: "signed_note" }];
  const { log, record, note } = table(t, input);
  record({ type: "set_sheet", playerId: "bruno", sheet: hero("bruno") });
  note();
  const beforeSwitch = replay(log.read().slice(0, -1));
  const session = beforeSwitch.sessions.get("first")!;
  session.escapePositions = new Map([["ana", { sceneId: "square", exitId: "to_temple", destinationId: "nave" }]]);
  assert.deepEqual(dueSceneTriggers(beforeSwitch).map(({ id }) => id), ["town_celebrates"],
    "bruno stood his ground and won, so ana's escape does not hold the trigger");
  session.escapePositions.set("bruno", { sceneId: "square", exitId: "to_temple", destinationId: "nave" });
  assert.deepEqual(dueSceneTriggers(beforeSwitch), [], "everyone standing fled: the retreat travel comes first");
  session.escapePositions.set("bruno", { sceneId: "square", exitId: "back_alley", destinationId: "nave" });
  assert.deepEqual(dueSceneTriggers(beforeSwitch).map(({ id }) => id), ["town_celebrates"],
    "a party scattered through different exits stays, so nothing is held");
  applyLocationSceneChange(beforeSwitch, log.read().at(-1) as Extract<CanonEvent, { type: "location_scene_changed" }>);
  assert.equal(session.sceneId, "celebration");
  assert.equal(session.escapePositions, undefined, "the old scene's exits mean nothing in the new one");
});

test("a trigger that ends the adventure where the party stands keeps the route that brought it there", (t) => {
  const input = kit();
  input.kit.topologies[0].sceneTriggers![0].when = [{ type: "item_held", itemId: "signed_note" }];
  const { log, travel, note } = table(t, input);
  travel("to_temple");
  travel("to_town");
  note();
  const state = log.project();
  assert.equal(state.sessions.get("first")!.sceneId, "celebration");
  assert.equal(objectiveOutcome(state, "first")?.route.id, "to_town");
});

test("replay rejects a scene trigger whose conditions do not hold", (t) => {
  const { log, travel, cleanse } = table(t);
  travel("to_temple");
  cleanse();
  const forged = [...log.read(), {
    seq: log.read().length + 1, sessionId: "first", actor: ENGINE_ACTOR, rng: [], type: "location_scene_changed",
    payload: { locationId: "town", fromSceneId: "square", toSceneId: "celebration",
      cause: { kind: "trigger", triggerId: "town_celebrates" } },
  }];
  assert.throws(() => replay(forged), /Scene trigger town_celebrates is not due/u);
});

test("a proposed off-screen switch is validated and committed like any other command", (t) => {
  const { log, record, switched } = table(t);
  assert.throws(() => record({ type: "change_location_scene", locationId: "town", sceneId: "celebration", reason: "Party time" }),
    /Location town is on-screen/u);
  assert.throws(() => record({ type: "change_location_scene", locationId: "ranch", sceneId: "nave", reason: "Fire" }),
    /Scene nave does not belong to location ranch/u);
  const event = record({ type: "change_location_scene", locationId: "ranch", sceneId: "ranch_burning",
    reason: "The raiders reach the ranch while the party is away" });
  assert.equal(event.type, "location_scene_changed");
  assert.deepEqual(switched().map(({ payload }) => payload.cause),
    [{ kind: "proposal", reason: "The raiders reach the ranch while the party is away" }]);
  assert.equal(replay(log.read()).sceneWorld!.atlas.locations.get("ranch")!.currentSceneId, "ranch_burning");
  assert.throws(() => record({ type: "change_location_scene", locationId: "ranch", sceneId: "ranch_burning", reason: "Again" }),
    /already at scene ranch_burning/u);
});

test("connections are two-way unless one-way, and requirements open hidden passages", (t) => {
  const { log, travel, cleanse } = table(t);
  const exits = () => locationExits(log.project(), "temple").map(({ connection, toLocationId, open }) =>
    [connection.id, toLocationId, open]);
  assert.deepEqual(exits(), [["temple_road", "town", true], ["crypt_tunnel", "ranch", false]]);
  travel("to_temple");
  cleanse();
  assert.deepEqual(exits(), [["temple_road", "town", true], ["crypt_tunnel", "ranch", true]]);
});

test("a kit without locations migrates on load to one location per scene", () => {
  const input = kit();
  const topology = input.kit.topologies[0];
  delete topology.locations;
  delete topology.connections;
  delete topology.sceneTriggers;
  topology.scenes = topology.scenes.filter(({ id }) => id !== "celebration" && id !== "ranch_burning");
  topology.routes = topology.routes.filter(({ id }) => id !== "ranch_back");
  for (const scene of topology.scenes) {
    delete scene.locationId;
    if (scene.id === "ranch_calm") scene.terminal = true;
  }
  const state = replay(startRun(input, 7, context));
  const atlas = state.sceneWorld!.atlas;
  assert.equal(atlas.authored, false);
  assert.deepEqual([...atlas.locations.values()].map(({ definition, currentSceneId }) => [definition.id, currentSceneId]),
    topology.scenes.map(({ id }) => [id, id]));
  assert.deepEqual(atlas.connections.map(({ id, between, oneWay }) => [id, between, oneWay ?? false]),
    [["to_temple", ["square", "nave"], false], ["to_ranch", ["nave", "ranch_calm"], true]]);
});

test("commit returns only the command's event when no trigger is due", () => {
  const log = startRun(kit(), 7, context);
  const events = commit(log, { type: "enter_scene", sceneId: "square", cause }, context);
  assert.deepEqual(events.map(({ type }) => type), ["scene_entered"]);
});

test("a roaming entity starts where the kit puts it and moves only through validated, replayed entity_moved events", (t) => {
  const input = kit();
  input.kit.topologies[0].entities = [{ id: "dragon", name: "Venomfang", initialLocationId: "ranch", hidden: true }];
  const { log, record } = table(t, input);
  assert.equal(log.project().sceneWorld!.atlas.entities.get("dragon")!.locationId, "ranch");
  assert.throws(() => record({ type: "move_entity", entityId: "dragon", locationId: "nowhere", reason: "Hunting" }),
    /Unknown location: nowhere/u);
  assert.throws(() => record({ type: "move_entity", entityId: "dragon", locationId: "ranch", reason: "Resting" }),
    /already at ranch/u);
  const moved = record({ type: "move_entity", entityId: "dragon", locationId: "temple", reason: "Smells the incense" });
  assert.deepEqual(moved.payload, { entityId: "dragon", fromLocationId: "ranch", toLocationId: "temple",
    cause: { kind: "proposal", reason: "Smells the incense" } });
  const dragon = replay(log.read()).sceneWorld!.atlas.entities.get("dragon")!;
  assert.equal(dragon.locationId, "temple");
  assert.deepEqual(dragon.movedBy, { seq: moved.seq, cause: { kind: "proposal", reason: "Smells the incense" } });
  const forged = [...log.read(), { ...moved, seq: moved.seq + 1 }];
  assert.throws(() => replay(forged), /Entity dragon is at temple, not ranch/u);
});

test("an improvised scene joins its location off-screen and the party finds it there after a switch", (t) => {
  const { log, record, travel, cleanse } = table(t);
  const created = record({
    type: "create_scene", sceneId: "ranch_raided", locationId: "ranch", name: "Raided ranch",
    question: "Who took the horses?", mood: "Smoke and silence", gmNotes: "One raider stayed behind.",
    npcIds: ["warden"],
    features: [{ id: "stable", name: "Stable", initialState: "broken", states: ["broken", "searched"],
      transitions: [{ id: "search_stable", from: "broken", to: "searched", action: "Search the stable", finding: "Fresh hoofprints" }] }],
    pressureCues: ["A horn sounds from the hills"],
    reason: "Raiders struck while the party was away",
  }, "storyteller");
  assert.equal(created.type, "scene_created");
  const ranch = () => log.project().sceneWorld!.atlas.locations.get("ranch")!;
  assert.equal(ranch().currentSceneId, "ranch_calm");
  record({ type: "change_location_scene", locationId: "ranch", sceneId: "ranch_raided", reason: "The raid is over" }, "storyteller");
  record({ type: "create_scene", sceneId: "town_mourning", locationId: "town", name: "Mourning", question: "Who is to blame?",
    reason: "The town mourns" }, "storyteller");
  assert.throws(() => record({ type: "change_location_scene", locationId: "town", sceneId: "town_mourning", reason: "Now" }),
    /Location town is on-screen/u);

  travel("to_temple");
  cleanse();
  travel("to_ranch");
  const state = log.project();
  assert.equal(state.sessions.get("first")!.sceneId, "ranch_raided");
  const scene = projectScene(state, "first")!;
  assert.deepEqual([scene.regionId, scene.x, scene.y, scene.mood], ["vale", 5, 2, "Smoke and silence"]);
  assert.equal(scene.features.get("stable")?.state, "broken");
  assert.ok(scene.npcs.has("warden"));
  assert.deepEqual(state.sceneWorld!.scenes.get("ranch_raided")!.definition.pressureMoves,
    [{ id: `cue-${created.seq}-1`, kind: "cue", cue: "A horn sounds from the hills" }]);
  assert.ok(!state.sceneWorld!.topology.scenes.some(({ id }) => id === "ranch_raided"));
  assert.deepEqual(scene.reachableExits.map(({ id }) => id), ["ranch_back"]);
  travel("ranch_back");
  assert.equal(log.project().sessions.get("first")!.sceneId, "nave");
  assert.deepEqual(replay(log.read()), log.project());
});

test("a revision rewrites an on-screen scene's text and adds to it, and the Director can draw its new pressure", (t) => {
  const { log, record } = table(t);
  const revised = record({
    type: "revise_scene", sceneId: "square",
    set: { mood: "Grieving", gmNotes: "The killer hides among the mourners." },
    addFeatures: [{ id: "bier", name: "Bier", initialState: "covered", states: ["covered", "uncovered"] }],
    addPressureCues: ["The crowd turns on the strangers"],
    reason: "The town mourns its sheriff",
  }, "storyteller");
  assert.equal(revised.type, "scene_revised");
  const scene = projectScene(log.project(), "first")!;
  assert.deepEqual([scene.mood, scene.question], ["Grieving", "Who needs help?"]);
  assert.deepEqual([...scene.features.keys()], ["gate", "bier"]);
  assert.equal(log.project().sceneWorld!.topology.scenes[0].mood, "wary");

  const complete = (turn: number) => record({ type: "complete_exploration_turn", sceneId: "square", turn,
    seatIds: ["ana"], actedIds: ["ana"], passedIds: [] });
  complete(1);
  const pressed = complete(2);
  assert.equal(pressed.type === "exploration_turn_completed" && pressed.payload.pressureMoveId, `cue-${revised.seq}-1`);
  assert.deepEqual(replay(log.read()), log.project());
});

test("scene edits that would break the map are refused before anything is written", (t) => {
  const { log, record } = table(t);
  const before = log.read();
  const create = (extra: Record<string, unknown>) => () => record({ type: "create_scene", sceneId: "camp", locationId: "ranch",
    name: "Camp", question: "Who keeps watch?", reason: "Raiders make camp", ...extra });
  const revise = (extra: Record<string, unknown>) => () => record({ type: "revise_scene", sceneId: "square", reason: "Change", ...extra });
  const refusals: [() => unknown, RegExp][] = [
    [create({ sceneId: "square" }), /Scene square already exists/u],
    [create({ locationId: "moon" }), /Unknown location: moon/u],
    [create({ npcIds: ["ghost"] }), /Unknown NPC: ghost/u],
    [create({ npcIds: ["warden", "warden"] }), /listed in a scene only once/u],
    [create({ features: [{ id: "fire", name: "Fire", initialState: "out", states: ["lit"] }] }), /must start in one of its distinct states/u],
    [create({ features: [{ id: "fire", name: "Fire", initialState: "lit", states: ["lit", "out"],
      transitions: [{ id: "douse", from: "lit", to: "ash", action: "Douse it" }] }] }), /transition douse must join two of its states/u],
    [revise({ sceneId: "moon", set: { mood: "Odd" } }), /Unknown scene: moon/u],
    [revise({}), /must change something/u],
    [revise({ addNpcIds: ["warden"] }), /listed in a scene only once/u],
    [revise({ addFeatures: [{ id: "gate", name: "Gate", initialState: "open", states: ["open"] }] }), /Feature gate already exists/u],
  ];
  for (const [command, error] of refusals) assert.throws(command, error);
  assert.deepEqual(log.read(), before);
});
