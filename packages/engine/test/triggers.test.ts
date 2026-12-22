import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2, KitTable, KitTrigger } from "@astarion/package-schema";
import { npcInScene, replay } from "../src/index.js";
import type { CanonEvent, Command } from "../src/index.js";
import { d20Ruleset } from "../src/rulesets/d20/index.js";
import type { CharacterSheet } from "../src/rulesets/d20/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const context = { sessionId: "first", actor: "dm" };
const cause = { sourceId: "fixture" };

const dragon: KitTable = {
  id: "dragon_location", name: "Dragon's Location", die: 2, scope: { kind: "global" },
  entries: [
    { range: [1, 1], kind: "move_entity", entityId: "dragon", toLocationId: "town" },
    { range: [2, 2], kind: "move_entity", entityId: "dragon", toLocationId: "temple" },
  ],
};
const cue = (id: string): KitTable => ({
  id, name: id, die: 2, scope: { kind: "global" }, entries: [{ range: [1, 2], kind: "cue", cue: `${id} stirs.` }],
});

function kit(tables: KitTable[], triggers: KitTrigger[]): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "temple_kit", title: "The Temple",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          { id: "town", name: "Town", regionId: "vale", x: 0, y: 0, initialSceneId: "square" },
          { id: "temple", name: "Temple", regionId: "vale", x: 3, y: 1, initialSceneId: "nave" },
          { id: "drain", name: "Drain", regionId: "vale", x: 5, y: 2, initialSceneId: "sewer" },
        ],
        connections: [{ id: "temple_road", between: ["town", "temple"], kind: "road", travelHours: 2 }],
        scenes: [
          { id: "square", locationId: "town", name: "Square", regionId: "vale", x: 0, y: 0, question: "Who needs help?",
            npcIds: ["warden"], features: [
              { id: "gate", name: "Gate", initialState: "shut", states: ["shut"] },
              { id: "barrels", name: "Barrels", initialState: "sealed", states: ["sealed", "open"],
                transitions: [{ id: "pry", from: "sealed", to: "open", action: "Pry a barrel open" }] },
            ] },
          { id: "nave", locationId: "temple", name: "Nave", regionId: "vale", x: 3, y: 1, question: "Can the altar be saved?",
            terminal: true, npcIds: [], features: [] },
          { id: "sewer", locationId: "drain", name: "Sewer", regionId: "vale", x: 5, y: 2, question: "What lurks here?",
            npcIds: ["mimic"], features: [] },
        ],
        routes: [
          { id: "to_temple", from: "square", to: "nave", method: "travel", requires: [] },
          { id: "fight", from: "square", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "square", to: "nave", method: "social", npcId: "warden", offerId: "escort", requires: [] },
          { id: "search", from: "square", to: "nave", method: "investigation", clueId: "key", requires: [] },
          { id: "to_sewer", from: "square", to: "sewer", method: "travel", requires: [] },
          { id: "sewer_out", from: "sewer", to: "nave", method: "travel", requires: [] },
        ],
        entities: [{ id: "dragon", name: "Venomfang", initialLocationId: "drain", hidden: true }],
        tables, triggers,
      }],
      npcs: [
        { id: "warden", name: "Warden", archetype: "Guard", want: "Keep the road shut", fear: "Raiders",
          boundary: "No strangers at night", voice: "Gruff", offers: [{ id: "escort", terms: "Escort us", cost: "Pay the toll" }] },
        { id: "mimic", name: "Mimic", archetype: "Lurker", want: "Eat", fear: "Fire", boundary: "None", voice: "Wet clicks", offers: [] },
      ],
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

function session(t: TestContext, tables: KitTable[], triggers: KitTrigger[] = [], seed = 7) {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => log.close());
  const record = (command: unknown) => log.record(command as Command, context);
  log.initialize(kit(tables, triggers), seed, context);
  record({ type: "enter_scene", sceneId: "square", cause });
  record({ type: "set_sheet", playerId: "ana", sheet: hero("ana") });
  const events = <T extends CanonEvent["type"]>(type: T) =>
    log.read().filter((event): event is Extract<CanonEvent, { type: T }> => event.type === type);
  const beats = (count: number) => {
    for (let i = 0; i < count; i++) record({ type: "close_beat" });
  };
  const travel = (routeId: string) => record({ type: "travel", sceneId: log.project().sessions.get("first")!.sceneId,
    routeId, actorIds: ["ana"], cause });
  const replays = () => assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
  return { log, record, events, beats, travel, replays };
}

test("a kit clock trigger rolls the dragon table every 20th beat, and the roll replays without the Brain", (t) => {
  const clock: KitTrigger = { id: "dragon_clock", when: { on: "beat", every: 20 }, then: [{ do: "roll_table", tableId: "dragon_location" }], repeat: true };
  const { log, events, beats, replays } = session(t, [dragon], [clock]);
  beats(19);
  assert.equal(events("kit_table_rolled").length, 0, "nothing before beat 20");
  beats(21);
  const rolls = events("kit_table_rolled");
  assert.deepEqual(rolls.map(({ payload }) => payload.cause.kind), ["reaction", "reaction"], "beats 20 and 40");
  const fired = events("trigger_fired");
  assert.deepEqual(fired.map(({ payload }) => [payload.triggerId, payload.passed]), [["dragon_clock", true], ["dragon_clock", true]]);
  const where = log.project().sceneWorld!.atlas.entities.get("dragon")!.locationId;
  assert.equal(where, ["town", "temple"][rolls.at(-1)!.payload.face - 1], "the last roll says where the dragon is");
  assert.equal(log.project().sceneWorld!.triggers.beat, 40);
  replays();
});

test("the Game Master hides a mimic in the barrels: the next beat it ambushes the party once, from another scene", (t) => {
  const { log, record, events, beats, replays } = session(t, []);
  const world = () => log.project().sceneWorld!;
  assert.equal(npcInScene(world(), "first", "square", "mimic"), undefined, "the mimic starts in the sewer");
  record({ type: "subscribe", id: "barrel_mimic", when: { on: "beat", every: 1 },
    then: [{ do: "ambush", npcId: "mimic" }], reason: "Ana kicks the barrel the mimic is posing as" });
  beats(1);
  const [ambush] = events("npc_ambushed");
  assert.deepEqual(ambush.payload, { npcId: "mimic", sceneId: "square", triggerId: "barrel_mimic", firedSeq: ambush.seq - 1 });
  assert.equal(npcInScene(world(), "first", "square", "mimic")?.disposition, "hostile");
  beats(3);
  assert.equal(events("npc_ambushed").length, 1, "a trigger without repeat is spent once it goes off");
  replays();
});

test("a kit trigger on prying the barrels open springs the mimic in the same commit", (t) => {
  const mimic: KitTrigger = { id: "barrel_mimic", when: { on: "feature_transitioned", sceneId: "square", featureId: "barrels" },
    then: [{ do: "ambush", npcId: "mimic" }] };
  const { log, record, events, replays } = session(t, [], [mimic]);
  const pried = record({ type: "transition_feature", sceneId: "square", featureId: "barrels", transitionId: "pry", cause });
  const after = log.read().filter(({ seq }) => seq > pried.seq).map(({ type, actor }) => [type, actor]);
  assert.deepEqual(after, [["trigger_fired", "engine"], ["npc_ambushed", "engine"]]);
  assert.equal(npcInScene(log.project().sceneWorld!, "first", "square", "mimic")?.disposition, "hostile");
  assert.equal(events("npc_ambushed").length, 1);
  replays();
});

test("reactions run breadth-first and stop at depth 3 in one beat", (t) => {
  const triggers: KitTrigger[] = [
    { id: "a", when: { on: "beat", every: 1 }, then: [{ do: "roll_table", tableId: "omen_a" }] },
    { id: "b", when: { on: "beat", every: 1 }, then: [{ do: "roll_table", tableId: "omen_b" }] },
    { id: "echo_a", when: { on: "table_rolled", tableId: "omen_a" }, then: [{ do: "roll_table", tableId: "omen_a" }], repeat: true },
  ];
  const { log, events, beats, replays } = session(t, [cue("omen_a"), cue("omen_b")], triggers);
  beats(1);
  const [closed] = events("beat_closed");
  const chain = log.read().filter(({ seq }) => seq > closed.seq).map((event) => event.type === "trigger_fired"
    ? `fire:${event.payload.triggerId}` : event.type === "kit_table_rolled" ? `roll:${event.payload.tableId}` : event.type);
  assert.deepEqual(chain, [
    "fire:a", "fire:b", "roll:omen_a", "roll:omen_b", // depth 1, both beat triggers before either action
    "fire:echo_a", "roll:omen_a", // depth 2
    "fire:echo_a", "roll:omen_a", // depth 3: its roll sets off nothing more
  ]);
  replays();
});

test("reactions stop rolling a table once the party has heard all of it", (t) => {
  const rumors: KitTable = { ...cue("rumors"), reveal: "on_roll", skipHeard: true,
    entries: [{ range: [1, 1], kind: "cue", cue: "One." }, { range: [2, 2], kind: "cue", cue: "Two." }] };
  const triggers = ["a", "b", "c"].map((id): KitTrigger => ({ id, when: { on: "beat", every: 1 }, then: [{ do: "roll_table", tableId: "rumors" }] }));
  const { events, beats, replays } = session(t, [rumors], triggers);
  beats(1);
  assert.equal(events("trigger_fired").length, 3, "all three fire before any rolls");
  assert.equal(events("kit_table_rolled").length, 2, "the third roll is dropped: nothing is left unheard");
  replays();
});

test("arriving at a Known place catches up its beat clock with one roll for the periods missed", (t) => {
  const watch: KitTrigger = { id: "temple_rats", when: { on: "beat", every: 2, locationId: "temple" }, chance: 40,
    then: [{ do: "roll_table", tableId: "rats" }], repeat: true };
  const { log, events, beats, travel, replays } = session(t, [cue("rats")], [watch], 3);
  beats(7);
  assert.equal(events("trigger_fired").length, 0, "the temple clock does not run while the party is away");
  travel("to_temple");
  const fired = events("trigger_fired");
  assert.equal(fired.length, 1, "one catch-up firing, not one per missed period");
  assert.equal(fired[0].payload.periods, 3);
  assert.equal(fired[0].rng.length, 1, "one seeded chance roll");
  assert.equal(events("kit_table_rolled").length, fired[0].payload.passed ? 1 : 0);
  beats(1);
  assert.equal(events("trigger_fired").length, 2, "beat 8 is the next period while the party is there");
  replays();
  const tampered = log.read().map((event) => event.type === "trigger_fired" && event.seq === fired[0].seq
    ? { ...event, payload: { ...event.payload, periods: 1 } } : event);
  assert.throws(() => replay(tampered, d20Ruleset));
});

test("the engine refuses triggers that point at nothing, and kit lint catches them", (t) => {
  const { log, record } = session(t, [cue("omen_a")]);
  const before = log.read().length;
  assert.throws(() => record({ type: "subscribe", id: "ghost", when: { on: "beat", every: 1 },
    then: [{ do: "ambush", npcId: "ghost" }], reason: "x" }), /Unknown NPC: ghost/u);
  assert.throws(() => record({ type: "subscribe", id: "lost", when: { on: "table_rolled", tableId: "nope" },
    then: [{ do: "roll_table", tableId: "omen_a" }], reason: "x" }), /Unknown table: nope/u);
  record({ type: "subscribe", id: "once", when: { on: "beat", every: 3 }, then: [{ do: "roll_table", tableId: "omen_a" }], reason: "x" });
  assert.throws(() => record({ type: "subscribe", id: "once", when: { on: "beat", every: 3 },
    then: [{ do: "roll_table", tableId: "omen_a" }], reason: "x" }), /already exists/u);
  assert.equal(log.read().length, before + 1);
  const broken = kit([], [{ id: "bad", when: { on: "feature_transitioned", sceneId: "square", featureId: "nope" },
    then: [{ do: "ambush", npcId: "ghost" }] }]);
  assert.throws(() => parseAdventurePackage(broken), /watches unknown feature nope[\s\S]*ambushes with unknown NPC ghost/u);
});
