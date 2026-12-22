import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2, KitTable } from "@astarion/package-schema";
import { activeEffects, commit, ENGINE_ACTOR, replay } from "../src/index.js";
import type { CanonEvent, Command } from "../src/index.js";
import { d20Ruleset } from "../src/rulesets/d20/index.js";
import type { CharacterSheet } from "../src/rulesets/d20/index.js";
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

const dragon: KitTable = {
  id: "dragon_location", name: "Dragon's Location", die: 3, scope: { kind: "global" }, triggers: [{ on: "new_day" }],
  entries: [
    { range: [1, 1], kind: "move_entity", entityId: "dragon", toLocationId: "town" },
    { range: [2, 2], kind: "move_entity", entityId: "dragon", toLocationId: "temple" },
    { range: [3, 3], kind: "move_entity", entityId: "dragon", toLocationId: "ranch" },
  ],
};
const tales: KitTable = {
  id: "town_tales", name: "Town Tales", die: 4, scope: { kind: "location", locationId: "town" },
  triggers: [{ on: "gather_rumors" }], skipHeard: true,
  entries: [
    { range: [1, 1], kind: "cue", cue: "The miller saw lights at the temple." },
    { range: [2, 2], kind: "cue", cue: "The warden drinks with raiders." },
    { range: [3, 4], kind: "cue", cue: "A dragon was seen over the ranch." },
  ],
};
const wildMagic: KitTable = {
  id: "wild_magic", name: "Wild Magic", die: 20, scope: { kind: "location", locationId: "temple" }, reveal: "on_roll",
  triggers: [{ on: "spell_cast", minLevel: 1 }],
  entries: [
    { range: [1, 10], kind: "effect", effect: { name: "Blue skin", text: "The caster's skin turns bright blue.",
      target: "actor", durationMinutes: 60, endsWhen: "remove curse" } },
    { range: [11, 19], kind: "none" },
    { range: [20, 20], kind: "invention", guidance: "Something strange and harmless." },
  ],
};
const omen: KitTable = {
  id: "nave_omen", name: "Nave Omen", die: 6, scope: { kind: "scene", sceneId: "nave" }, triggers: [{ on: "enter_location" }],
  entries: [{ range: [1, 6], kind: "cue", cue: "The altar candles gutter all at once." }],
};

function tableKit(tables: KitTable[]): CampaignPackageV2 {
  const input = kit();
  input.kit.topologies[0].entities = [{ id: "dragon", name: "Venomfang", initialLocationId: "ranch", hidden: true }];
  input.kit.topologies[0].tables = tables;
  return input;
}

function session(t: TestContext, tables: KitTable[], seed = 7) {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => log.close());
  const record = (command: unknown) => log.record(command as Command, context);
  log.initialize(tableKit(tables), seed, context);
  record({ type: "enter_scene", sceneId: "square", cause });
  record({ type: "set_sheet", playerId: "ana", sheet: hero("ana") });
  const events = <T extends CanonEvent["type"]>(type: T) =>
    log.read().filter((event): event is Extract<CanonEvent, { type: T }> => event.type === type);
  const travel = (routeId: string) => record({ type: "travel", sceneId: log.project().sessions.get("first")!.sceneId,
    routeId, actorIds: ["ana"], cause });
  return { log, record, events, travel };
}

function lintIssues(input: CampaignPackageV2): string[] {
  try {
    parseAdventurePackage(input);
    return [];
  } catch (error) {
    return (error as Error).message.split("\n").slice(1);
  }
}

test("agent effects target canonical entities, expire on the clock, and replay without a table roll", (t) => {
  const { log, record, events } = session(t, []);
  assert.deepEqual(activeEffects(log.project()), []);
  record({ type: "pass_time", minutes: 4, reason: "Preparation" });
  const targets = [
    [{ kind: "hero", id: "ana" }, { kind: "hero", heroId: "ana" }],
    [{ kind: "npc", id: "warden" }, { kind: "npc", npcId: "warden" }],
    [{ kind: "entity", id: "dragon" }, { kind: "entity", entityId: "dragon" }],
    [{ kind: "party" }, { kind: "party", sessionId: "first" }],
    [{ kind: "location", id: "ranch" }, { kind: "location", locationId: "ranch" }],
  ];
  for (const [target] of targets) {
    record({ type: "apply_effect", name: "Ward", text: "A protective sheen.", target, durationMinutes: 3, endsWhen: "dispelled" });
  }
  const applied = events("effect_applied");
  assert.deepEqual(applied.map(({ payload }) => payload.source), targets.map(() => "agent"));
  assert.ok(applied.every(({ payload }) => !("rollSeq" in payload)));
  const effects = activeEffects(log.project());
  assert.deepEqual(effects.map(({ target }) => target), targets.map(([, ref]) => ref));
  assert.ok(effects.every(({ endsAtMinute, effect }) => endsAtMinute === 7 && effect.endsWhen === "dispelled"));
  record({ type: "end_effect", effectId: effects[0].id, reason: "Dispelled" });
  record({ type: "pass_time", minutes: 2, reason: "Wait" });
  assert.equal(activeEffects(log.project()).length, 4);
  record({ type: "pass_time", minutes: 1, reason: "Wait" });
  assert.deepEqual(activeEffects(log.project()), []);
  assert.deepEqual(events("effect_ended").map(({ payload }) => payload), effects.map(({ id }, index) => ({
    effectId: id, cause: index === 0 ? { kind: "proposal", reason: "Dispelled" } : { kind: "expired" },
  })));
  assert.deepEqual(replay(JSON.parse(JSON.stringify(log.read())), d20Ruleset), log.project());
});

test("agent effects reject unknown targets and invalid durations without writing canon", (t) => {
  const { log, record } = session(t, []);
  const before = log.read();
  const ward = { type: "apply_effect", name: "Ward", text: "A protective sheen.", durationMinutes: 3 };
  for (const kind of ["hero", "npc", "entity", "location"]) {
    assert.throws(() => record({ ...ward, target: { kind, id: "missing" } }), new RegExp(`Unknown effect target: ${kind} missing`));
  }
  assert.throws(() => record({ ...ward, target: { kind: "party", id: "missing" } }), /unrecognized_keys/u);
  for (const durationMinutes of [undefined, 0, -1, 0.5, Infinity]) {
    assert.throws(() => record({ ...ward, target: { kind: "hero", id: "ana" }, durationMinutes }), /durationMinutes/);
  }
  assert.deepEqual(log.read(), before);
});

test("kit tables must cover every face of their die once and point at places, scenes and entities that exist", () => {
  const broken = tableKit([
    { ...tales, id: "gappy", entries: [{ range: [1, 2], kind: "cue", cue: "One" }, { range: [2, 5], kind: "cue", cue: "Two" }] },
    { ...omen, id: "lost", scope: { kind: "scene", sceneId: "nowhere" } },
    { ...dragon, id: "astray", entries: [{ range: [1, 3], kind: "move_entity", entityId: "wyrm", toLocationId: "sea" }] },
    { ...tales, id: "rumor_effect", entries: [{ range: [1, 4], kind: "none" }] },
  ]);
  const issues = lintIssues(broken);
  for (const expected of [
    "Table gappy entry 2-5 exceeds its d4",
    "Table gappy covers faces 2 more than once", "Table lost is scoped to unknown scene nowhere",
    "Table astray moves unknown entity wyrm", "Table astray moves wyrm to unknown location sea",
    "Table rumor_effect skips heard entries, so every entry must be a cue",
  ]) assert.ok(issues.some((issue) => issue.startsWith(expected)), `${expected} in ${issues.join("\n")}`);
  assert.deepEqual(lintIssues(tableKit([dragon, tales, wildMagic, omen])), []);
});

test("the Game Master rolls only tables valid where the party is, and the result stays hidden until revealed", (t) => {
  const { log, record, travel } = session(t, [tales, wildMagic]);
  assert.throws(() => record({ type: "roll_kit_table", tableId: "wild_magic", reason: "Testing" }),
    /wild_magic cannot be rolled where the party is/u);
  const rolled = record({ type: "roll_kit_table", tableId: "town_tales", reason: "Ana asks the barkeep" });
  assert.equal(rolled.type, "kit_table_rolled");
  if (rolled.type !== "kit_table_rolled") return;
  assert.equal(rolled.rng.length, 1);
  assert.equal(rolled.payload.face, rolled.rng[0].value, "with nothing heard every face is in play");
  const roll = log.project().sceneWorld!.tables.rolls.get(rolled.seq)!;
  assert.equal(roll.revealedSeq, undefined, "hidden until the party learns it");
  record({ type: "reveal_table_result", rollSeq: rolled.seq });
  assert.equal(log.project().sceneWorld!.tables.rolls.get(rolled.seq)!.revealedSeq, rolled.seq + 1);
  assert.throws(() => record({ type: "reveal_table_result", rollSeq: rolled.seq }), /already known/u);
  travel("to_temple");
  assert.throws(() => record({ type: "roll_kit_table", tableId: "town_tales", reason: "Again" }),
    /town_tales cannot be rolled where the party is/u, "a local table stays home");
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("a table that rolls itself on a trigger is the engine's to roll, so a request for it is refused", (t) => {
  const { log, record, travel } = session(t, [tales, wildMagic, dragon]);
  travel("to_temple");
  const before = log.read();
  assert.throws(() => record({ type: "roll_kit_table", tableId: "wild_magic", reason: "A spell went off" }),
    /Table wild_magic rolls itself on spell_cast/u);
  assert.throws(() => record({ type: "roll_kit_table", tableId: "dragon_location", reason: "Where is the dragon?" }),
    /Table dragon_location rolls itself on new_day/u);
  assert.deepEqual(log.read(), before);
});

test("asking for rumors never repeats one the party already heard, and runs dry when all are heard", (t) => {
  const { log, record } = session(t, [tales]);
  const heard: number[] = [];
  for (let round = 0; round < 3; round++) {
    const rolled = record({ type: "roll_kit_table", occasion: "gather_rumors", reason: "Asking around" });
    if (rolled.type !== "kit_table_rolled") throw new Error("expected a roll");
    assert.ok(!heard.includes(rolled.payload.entryIndex), `round ${round} repeats entry ${rolled.payload.entryIndex}`);
    heard.push(rolled.payload.entryIndex);
    record({ type: "reveal_table_result", rollSeq: rolled.seq });
  }
  assert.deepEqual([...heard].sort(), [0, 1, 2]);
  assert.throws(() => record({ type: "roll_kit_table", occasion: "gather_rumors", reason: "More?" }), /already heard every rumor/u);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("each new day the engine rolls the dragon table and moves the dragon where it lands", (t) => {
  const { log, record, events } = session(t, [dragon]);
  record({ type: "pass_time", minutes: 600, reason: "A long morning" });
  assert.equal(events("kit_table_rolled").length, 0, "no dawn crossed yet");
  const passed = record({ type: "pass_time", minutes: 2 * 1440, reason: "Two days on the road" });
  const rolls = events("kit_table_rolled");
  assert.equal(rolls.length, 2, "one roll per dawn");
  for (const roll of rolls) {
    assert.equal(roll.actor, ENGINE_ACTOR);
    assert.deepEqual(roll.payload.cause, { kind: "trigger", on: "new_day", eventSeq: passed.seq });
  }
  const moves = events("entity_moved");
  for (const move of moves) assert.equal(move.payload.cause.kind, "table");
  const lastFace = rolls.at(-1)!.payload.face;
  const where = log.project().sceneWorld!.atlas.entities.get("dragon")!.locationId;
  assert.equal(where, ["town", "temple", "ranch"][lastFace - 1]);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
  const [firstRoll] = rolls;
  const forged = log.read().filter((event) => event.seq !== firstRoll.seq);
  assert.throws(() => replay(forged, d20Ruleset), /Unexpected event or sequence/u, "replay refuses a log missing an owed roll");
});

test("entering a place rolls its scene's arrival table, and the Brain cannot skip what the engine owes", (t) => {
  const { log, events, travel } = session(t, [omen]);
  const arrived = travel("to_temple");
  const [roll] = events("kit_table_rolled");
  assert.deepEqual(roll.payload.cause, { kind: "trigger", on: "enter_location", eventSeq: arrived.seq });
  assert.equal(roll.seq, arrived.seq + 1, "rolled in the same commit");
  const tampered = log.read().map((event) => event.seq === roll.seq ? { ...event, payload: { ...roll.payload, face: 2 } } : event);
  if (roll.payload.face !== 2) assert.throws(() => replay(tampered, d20Ruleset), /mismatch/u);
});

function mage(id: string): CharacterSheet {
  return { ...hero(id), job: "sanador", jobSkills: ["curar"], mp: 4, maxMp: 4, hp: 5,
    stats: { FUE: -1, VIT: 1, AGI: 1, PER: 3, INT: 0 } };
}

function castAtTemple(t: TestContext, seed: number) {
  const run = session(t, [wildMagic], seed);
  run.record({ type: "set_sheet", playerId: "ana", sheet: mage("ana") });
  run.travel("to_temple");
  const cast = run.record({ type: "resolve_rule", action: "act", args: { actorId: "ana", targetId: "ana", presetId: "curar" } });
  const [roll] = run.events("kit_table_rolled");
  return { ...run, cast, roll };
}

test("casting a spell in the temple rolls wild magic; its effect lands on the caster, then wears off or ends early", (t) => {
  let found: ReturnType<typeof castAtTemple> | undefined;
  for (let seed = 1; seed < 64 && !found; seed++) {
    const attempt = castAtTemple(t, seed);
    if (attempt.roll.payload.face <= 10) found = attempt;
  }
  assert.ok(found, "some seed lands on blue skin");
  const { log, record, cast, roll, events } = found;
  assert.deepEqual(roll.payload.cause, { kind: "trigger", on: "spell_cast", eventSeq: cast.seq });
  assert.equal(roll.payload.actorId, "ana");
  assert.equal(log.project().sceneWorld!.tables.rolls.get(roll.seq)!.revealedSeq, roll.seq, "wild magic is plain to see");
  const [applied] = events("effect_applied");
  assert.equal(applied.seq, roll.seq + 1);
  const [effect] = activeEffects(log.project());
  assert.deepEqual(effect.target, { kind: "hero", heroId: "ana" });
  assert.equal(effect.endsAtMinute, 60);
  record({ type: "pass_time", minutes: 30, reason: "Arguing" });
  assert.equal(activeEffects(log.project()).length, 1);
  record({ type: "pass_time", minutes: 30, reason: "More arguing" });
  assert.equal(activeEffects(log.project()).length, 0, "an hour later it is gone");
  assert.deepEqual(events("effect_ended")[0].payload, { effectId: effect.id, cause: { kind: "expired" } });
  assert.throws(() => record({ type: "end_effect", effectId: effect.id, reason: "Remove curse" }), /No active effect/u);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("a DM's invention row takes one effect the Game Master proposes, on that roll only", (t) => {
  const invention: KitTable = { id: "oddity", name: "Oddity", die: 2, scope: { kind: "global" },
    entries: [{ range: [1, 2], kind: "invention" }] };
  const { log, record } = session(t, [invention, tales]);
  const rolled = record({ type: "roll_kit_table", tableId: "oddity", reason: "Something odd" });
  const effect = { name: "Hiccups", text: "Ana hiccups bubbles.", target: "party", durationMinutes: 10 };
  record({ type: "apply_invented_effect", rollSeq: rolled.seq, effect });
  assert.throws(() => record({ type: "apply_invented_effect", rollSeq: rolled.seq, effect }), /already has its invention/u);
  const rumor = record({ type: "roll_kit_table", tableId: "town_tales", reason: "Gossip" });
  assert.throws(() => record({ type: "apply_invented_effect", rollSeq: rumor.seq, effect }), /not a DM's invention/u);
  const [active] = activeEffects(log.project());
  assert.deepEqual(active.target, { kind: "party", sessionId: "first" });
  record({ type: "end_effect", effectId: active.id, reason: "Ana drinks water" });
  assert.equal(activeEffects(log.project()).length, 0);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("old saves without tables replay unchanged", (t) => {
  const { log, record } = session(t, []);
  record({ type: "pass_time", minutes: 3000, reason: "Rest" });
  assert.throws(() => record({ type: "roll_kit_table", tableId: "town_tales", reason: "x" }), /Unknown table/u);
  assert.equal(commit(log.read(), { type: "pass_time", minutes: 1, reason: "x" }, context).length, 1);
});

test("a jump past several dawns rolls each dawn in turn: a rumor table that runs dry stops, and dawn effects wear off inside the jump", (t) => {
  const news: KitTable = { id: "dawn_news", name: "Dawn News", die: 2, scope: { kind: "global" }, triggers: [{ on: "new_day" }],
    reveal: "on_roll", skipHeard: true,
    entries: [{ range: [1, 1], kind: "cue", cue: "A rider brings word from the coast." },
      { range: [2, 2], kind: "cue", cue: "Smoke rises over the hills." }] };
  const fog: KitTable = { id: "dawn_fog", name: "Dawn Fog", die: 2, scope: { kind: "global" }, triggers: [{ on: "new_day" }],
    entries: [{ range: [1, 2], kind: "effect", effect: { name: "Fog", text: "A thick fog hides the road.",
      target: "location", durationMinutes: 120 } }] };
  const { log, record, events } = session(t, [news, fog]);
  record({ type: "pass_time", minutes: 3 * 1440 + 600, reason: "Three days of rest" });
  assert.deepEqual(events("kit_table_rolled").map(({ payload }) => payload.tableId),
    ["dawn_news", "dawn_fog", "dawn_news", "dawn_fog", "dawn_fog"], "the news runs dry after two dawns");
  const book = log.project().sceneWorld!.tables;
  assert.deepEqual([...book.effects.values()].map(({ endsAtMinute }) => endsAtMinute), [1560, 3000, 4440]);
  assert.equal(events("effect_ended").length, 3, "every dawn's fog lifted before the jump ended");
  assert.equal(activeEffects(log.project()).length, 0);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});
