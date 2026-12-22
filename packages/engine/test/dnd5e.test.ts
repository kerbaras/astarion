import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { abilities, campaign, context, encounter } from "../example/dnd5e-encounter.js";
import { replay, resumeRule, startRun, systemRegistry } from "../src/index.js";
import type { CheckOptions, RuleRequest } from "../src/index.js";
import { abilityModifier, dnd5eCatalog, dnd5eState, fromDnd5eMonster, proficiencyBonus, withDnd5eClass } from "../src/rulesets/dnd5e/index.js";
import { has } from "../src/rulesets/dnd5e/mechanics.js";
import { SqliteCanonLog } from "../src/sqlite.js";

function game(t: TestContext, checks?: Partial<CheckOptions>, input: unknown = campaign) {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  log.initialize(input, 123, context, { checks });
  const rule = (action: string, args: RuleRequest["args"], faces?: number[], ...moreFaces: number[][]) => {
    let event = log.record({ type: "resolve_rule", action, args, ...(faces && { manual: ["ada"] }) }, context);
    for (const answer of faces ? [faces, ...moreFaces] : []) {
      assert.equal(event.type, "roll_requested");
      const { rollId } = event.payload;
      log.record({ type: "answer_roll", rollId, answer: { faces: answer } }, context);
      event = log.record(resumeRule(log.project(), rollId), context);
    }
    assert.equal(event.type, "rule_resolved");
    return event.payload.outcome;
  };
  const ada = (overrides: RuleRequest["args"] = {}) => rule("create_character", { character: {
    id: "ada", name: "Ada", abilities, ac: 16, maxHp: 20, ...overrides,
  } });
  const actor = () => dnd5eState(log.project().systemState!).actors.ada;
  return { log, rule, ada, actor };
}

test("5e modifiers and proficiency scale at the SRD breakpoints", () => {
  assert.deepEqual([1, 8, 9, 10, 11, 20, 30].map(abilityModifier), [-5, -1, -1, 0, 0, 5, 10]);
  assert.deepEqual([1, 4, 5, 9, 13, 17, 20].map(proficiencyBonus), [2, 2, 3, 4, 5, 6, 6]);
});

test("SRD catalogs parse and every monster can spawn in canon", (t) => {
  assert.equal(dnd5eCatalog.classes.length, 12);
  assert.deepEqual([0, 1, 2, 3].map((level) => dnd5eCatalog.spells.filter((spell) => spell.level === level).length), [24, 49, 54, 42]);
  const { log, rule } = game(t);
  for (const entry of dnd5eCatalog.monsters) rule("create_character", { character: fromDnd5eMonster(entry) });
  const { actors } = dnd5eState(log.project().systemState!);
  for (const entry of dnd5eCatalog.monsters) assert.equal(actors[entry.id].maxHp, entry.hp);
  const warlock = dnd5eCatalog.classes.find(({ id }) => id === "warlock")!;
  const hero = withDnd5eClass(warlock, { id: "ada", name: "Ada", level: 5, abilities, ac: 16, maxHp: 30 });
  assert.deepEqual(hero.spellSlots, {});
  assert.deepEqual(hero.pactSlots, { 3: { max: 2, remaining: 2 } });
});

test("SRD monster usage retains the Boar and Giant Spider recharges", () => {
  assert.deepEqual(dnd5eCatalog.monsters.find(({ id }) => id === "boar")?.usage,
    [{ name: "Relentless", recharge: { kind: "rest", rests: ["short", "long"] } }]);
  assert.deepEqual(dnd5eCatalog.monsters.find(({ id }) => id === "giant-spider")?.usage,
    [{ name: "Web", recharge: { kind: "roll", sides: 6, minimum: 5 } }]);
});

test("SRD monks pick one artisan's tool or musical instrument, not a disguise or forgery kit", () => {
  const tools = dnd5eCatalog.classes.find(({ id }) => id === "monk")!.proficiencyChoices.find(({ count }) => count === 1)!;
  assert.equal(tools.options.length, 27);
  assert.ok(tools.options.includes("Carpenter's Tools"));
  assert.ok(tools.options.includes("Flute"));
  assert.ok(!tools.options.includes("Disguise Kit") && !tools.options.includes("Forgery Kit"));
});

test("a catalog fighter and giant rat complete a pinned, replayable 5e fight", (t) => {
  const { log, rule, actor } = game(t);
  const fighter = dnd5eCatalog.classes.find(({ id }) => id === "fighter")!;
  const rat = dnd5eCatalog.monsters.find(({ id }) => id === "giant-rat")!;
  rule("create_character", { character: withDnd5eClass(fighter, {
    id: "ada", name: "Ada", abilities, ac: 16, maxHp: 11,
    attacks: { spear: { kind: "melee", ability: "str", proficient: true,
      damage: [{ type: "piercing", dice: { count: 1, sides: 6 }, addAbility: true }] } },
  }) });
  rule("create_character", { character: fromDnd5eMonster(rat) });
  rule("roll_initiative", { actors: ["ada", rat.id] }, [20]);
  const order = dnd5eState(log.project().systemState!).turns.bridge.initiative;
  log.record({ type: "start_combat", order }, context);
  log.record({ type: "next_turn" }, context);
  rule("attack", { actorId: "ada", targetId: rat.id, attackId: "spear", distance: 5 }, [20], [4, 4]);
  const state = log.project();
  assert.equal(dnd5eState(state.systemState!).actors[rat.id].death.dead, true);
  assert.deepEqual(actor().hitDice, [{ sides: 10, max: 1, remaining: 1 }]);
  log.record({ type: "end_combat", reason: "party_won" }, context);
  assert.deepEqual(replay(log.read()).systemState, log.project().systemState);
});

test("5e uses skill expertise, saving throw proficiency and canceling advantage", (t) => {
  const { ada, rule, actor } = game(t);
  ada({ level: 5, skills: { athletics: 2 }, saves: ["dex"] });
  const check = rule("check", { actorId: "ada", skill: "athletics", dc: 20, advantage: true }, [3, 11]);
  assert.deepEqual(check, { kind: "check", roll: { faces: [3, 11], face: 11, total: 20, mode: "advantage" },
    total: 20, success: true, inspirationGranted: false, updates: [actor()] });
  rule("condition", { targetId: "ada", condition: "restrained", operation: "apply" });
  const save = rule("saving_throw", { actorId: "ada", ability: "dex", dc: 13, advantage: true }, [8]);
  assert.deepEqual((save as { roll: unknown }).roll, { faces: [8], face: 8, total: 13, mode: "normal" });
  rule("condition", { targetId: "ada", condition: "stunned", operation: "apply" });
  const failed = rule("saving_throw", { actorId: "ada", ability: "dex", dc: 1 });
  assert.equal((failed as { success: boolean }).success, false);
});

test("5e check house rules default off and are pinned when enabled", (t) => {
  const args = { actorId: "ada", ability: "wis", dc: 30 };
  const standard = game(t);
  standard.ada();
  assert.equal((standard.rule("check", args, [20]) as { success: boolean }).success, false);
  assert.equal(standard.actor().inspiration, 0);
  const house = game(t, { natural20Passes: true, inspirationCap: 1 });
  house.ada();
  assert.equal((house.rule("check", args, [1]) as { success: boolean }).success, false);
  assert.equal(house.actor().inspiration, 1);
  const result = house.rule("check", { ...args, useInspiration: true }, [2, 20]);
  assert.equal((result as { success: boolean }).success, true);
  assert.equal(house.actor().inspiration, 0);
  assert.deepEqual(house.log.project().run.ruleset, campaign.ruleset);
});

test("5e damage applies typed affinities before temporary HP and supports death saves", (t) => {
  const { ada, rule, actor } = game(t);
  ada({ maxHp: 15, tempHp: 2, resistances: [{ type: "fire" }], immunities: [{ type: "poison" }],
    vulnerabilities: [{ type: "cold" }], conditionImmunities: ["poisoned"] });
  rule("condition", { targetId: "ada", condition: "poisoned", operation: "apply" });
  assert.deepEqual(actor().conditions, []);
  rule("damage", { targetId: "ada", damage: [
    { type: "fire", amount: 3 }, { type: "fire", amount: 3 }, { type: "poison", amount: 15 }, { type: "cold", amount: 2 },
  ] });
  assert.deepEqual([actor().hp, actor().tempHp], [10, 0]);
  rule("damage", { targetId: "ada", damage: [{ type: "force", amount: 10 }] });
  assert.equal(actor().hp, 0);
  rule("death_save", { actorId: "ada" }, [1]);
  assert.equal(actor().death.failures, 2);
  rule("death_save", { actorId: "ada" }, [20]);
  assert.deepEqual([actor().hp, actor().death.failures], [1, 0]);
  rule("damage", { targetId: "ada", damage: [{ type: "force", amount: 16 }] });
  assert.equal(actor().death.dead, true);
});

test("dropping to 0 HP knocks a surviving combatant unconscious and prone until they recover or stand", (t) => {
  const { ada, rule, actor } = game(t);
  ada({ hp: 5 });
  rule("damage", { targetId: "ada", damage: [{ type: "bludgeoning", amount: 5 }] });
  assert.equal(has(actor(), "unconscious"), true);
  assert.equal(has(actor(), "prone"), true);
  rule("heal", { targetId: "ada", amount: 1 });
  assert.equal(has(actor(), "unconscious"), false);
  assert.equal(has(actor(), "prone"), true);
});

test("dropping to 0 HP respects prone and unconscious immunities", (t) => {
  for (const immunity of ["prone", "unconscious"]) {
    const { ada, rule, actor } = game(t);
    ada({ hp: 5, conditionImmunities: [immunity] });
    rule("damage", { targetId: "ada", damage: [{ type: "bludgeoning", amount: 5 }] });
    assert.equal(actor().hp, 0);
    assert.equal(has(actor(), "unconscious"), immunity !== "unconscious");
    assert.equal(has(actor(), "prone"), false);
    rule("heal", { targetId: "ada", amount: 1 });
    assert.equal(has(actor(), "prone"), false);
  }
});

test("an unconsciousness-immune actor at 0 HP cannot act or rest, and healing clears death saves", (t) => {
  const { log, ada, rule, actor } = game(t);
  ada({ hp: 5, conditionImmunities: ["unconscious"], hitDice: [{ sides: 8, max: 1, remaining: 1 }] });
  rule("roll_initiative", { actors: ["ada"] });
  const { initiative: order } = dnd5eState(log.project().systemState!).turns.bridge;
  log.record({ type: "start_combat", order }, context);
  rule("damage", { targetId: "ada", damage: [{ type: "bludgeoning", amount: 5 }] });
  log.record({ type: "next_turn" }, context);
  assert.equal(has(actor(), "unconscious"), false);
  assert.throws(() => rule("cast_spell", { actorId: "ada", spellId: "light", level: 0 }), /incapacitated/);
  assert.throws(() => log.record({ type: "next_turn" }, context), /Resolve the current death save/);
  rule("death_save", { actorId: "ada" }, [5]);
  assert.equal(actor().death.failures, 1);
  log.record({ type: "end_combat", reason: "ended" }, context);
  assert.throws(() => rule("rest", { actorId: "ada", kind: "short", hitDice: [8] }), /cannot rest now/);
  assert.throws(() => rule("rest", { actorId: "ada", kind: "long" }), /cannot rest now/);
  rule("heal", { targetId: "ada", amount: 1 });
  assert.deepEqual([actor().hp, actor().death.failures], [1, 0]);
  rule("rest", { actorId: "ada", kind: "long" });
  assert.deepEqual([actor().hp, actor().death.failures], [20, 0]);
});

test("5e short and long rests manage hit dice, slots and recharge pools", (t) => {
  const { ada, rule, actor } = game(t);
  ada({ level: 4, hp: 5, hitDice: [{ sides: 8, max: 4, remaining: 3 }], spellSlots: { "2": { max: 2, remaining: 2 } },
    pactSlots: { "1": { max: 1, remaining: 0 } }, resources: { surge: { pool: { max: 1, remaining: 0 }, recharge: "short" } } });
  rule("cast_spell", { actorId: "ada", spellId: "example_spell", level: 1, slotLevel: 2 });
  rule("rest", { actorId: "ada", kind: "short", hitDice: [8] }, [5]);
  assert.deepEqual([actor().hp, actor().hitDice[0].remaining, actor().spellSlots["2"]?.remaining,
    actor().pactSlots["1"]?.remaining, actor().resources.surge.pool.remaining], [11, 2, 1, 1, 1]);
  rule("rest", { actorId: "ada", kind: "long" });
  assert.deepEqual([actor().hp, actor().hitDice[0].remaining, actor().spellSlots["2"]?.remaining], [20, 4, 2]);
});

test("a 5e cast triggers the scoped spell table at the expended slot level", (t) => {
  const [topology] = campaign.kit.topologies;
  const { log, rule, ada } = game(t, undefined, { ...campaign, kit: { ...campaign.kit, topologies: [{
    ...topology, tables: [{
      id: "wild_magic", name: "Wild Magic", die: 4, scope: { kind: "scene", sceneId: "bridge" },
      triggers: [{ on: "spell_cast", minLevel: 2 }], entries: [{ range: [1, 4], kind: "cue", cue: "The lantern sparks." }],
    }],
  }] } });
  log.record({ type: "enter_scene", sceneId: "bridge", cause: { sourceId: "fixture" } }, context);
  ada({ spellSlots: { "2": { max: 1, remaining: 1 } } });
  rule("cast_spell", { actorId: "ada", spellId: "light", level: 0 });
  assert.equal(log.read().some(({ type }) => type === "kit_table_rolled"), false);
  rule("cast_spell", { actorId: "ada", spellId: "example_spell", level: 1, slotLevel: 2 });
  const [cast, roll] = log.read().slice(-2);
  assert.equal(cast.type, "rule_resolved");
  assert.equal(roll.type, "kit_table_rolled");
  assert.equal(roll.payload.actorId, "ada");
  assert.deepEqual(roll.payload.cause, { kind: "trigger", on: "spell_cast", eventSeq: cast.seq });
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("the current 5e actor cannot act after leaving combat", (t) => {
  const { log, rule, ada } = game(t);
  ada();
  rule("roll_initiative", { actors: ["ada"] });
  const { initiative: order } = dnd5eState(log.project().systemState!).turns.bridge;
  log.record({ type: "start_combat", order }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "leave_combat", id: "ada", reason: "fled" }, context);
  assert.equal(log.project().sessions.get(context.sessionId)?.combat?.actor, "ada");
  assert.throws(() => rule("cast_spell", { actorId: "ada", spellId: "light", level: 0 }), /no action available/);
});

test("petrification blocks poison damage and new poisoning, and suspends existing poison", (t) => {
  const { ada, rule, actor } = game(t);
  ada({ conditions: ["petrified"] });
  const condition = (condition: string, operation: string) => rule("condition", { targetId: "ada", condition, operation });
  rule("damage", { targetId: "ada", damage: [{ type: "poison", amount: 8 }, { type: "piercing", amount: 8 }] });
  assert.equal(actor().hp, 16);
  assert.equal((condition("poisoned", "apply") as { immune: boolean }).immune, true);
  assert.deepEqual(actor().conditions, ["petrified"]);
  condition("petrified", "remove");
  condition("poisoned", "apply");
  condition("petrified", "apply");
  assert.equal(has(actor(), "poisoned"), false);
  condition("petrified", "remove");
  assert.equal(has(actor(), "poisoned"), true);
});

test("a scripted 5e encounter records a player's crit and exactly replays a mixed dice source", (t) => {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const { attack, initiative } = encounter(log);
  const events = log.read();
  const state = log.project();
  assert.equal(initiative.rng.length, 1);
  assert.equal(attack.rng.length, 0);
  assert.equal((attack.payload.outcome as { critical: boolean }).critical, true);
  assert.equal(dnd5eState(state.systemState!).actors.sentinel.death.dead, true);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(events)), "pinned"), state);
  const tampered = events.map((event) => event.seq === attack.seq
    ? { ...attack, payload: { ...attack.payload, outcome: { total: 99 } } } : event);
  assert.throws(() => replay(tampered), /Rule replay mismatch/);
  const [header, ...rest] = events;
  assert.equal(header.type, "run_started");
  assert.throws(() => replay([{ ...header, payload: { ...header.payload, ruleset: { id: "astarion-d20", version: "0.3.0" } } }, ...rest]),
    /Campaign package ruleset pin mismatch/);
  assert.throws(() => startRun({ ...campaign, ruleset: { ...campaign.ruleset, version: "99" } }, 42, context), /Unsupported ruleset/);
  const implicit = replay(startRun({ ...campaign, ruleset: undefined }, 42, context));
  assert.deepEqual(implicit.run.ruleset, { id: "astarion-d20", version: "0.3.0" });
});

test("the 5e sheet names abilities and conditions in Spanish, never by engine key", (t) => {
  const { log, ada } = game(t);
  ada({ conditions: ["prone", "poisoned"] });
  const [sheet] = systemRegistry.get("dnd5e@1.0.0")!.system!.table!.sheets(log.project());
  assert.deepEqual(sheet.attributes.map(({ id, label }) => [id, label]), [["str", "Fuerza"], ["dex", "Destreza"],
    ["con", "Constitución"], ["int", "Inteligencia"], ["wis", "Sabiduría"], ["cha", "Carisma"]]);
  assert.deepEqual(sheet.conditions, ["Derribado", "Envenenado"]);
});

test("5e names its rolls in Spanish, never by engine key", () => {
  const table = systemRegistry.get("dnd5e@1.0.0")!.system!.table!;
  const labels = {
    perception: "Percepción", sleight_of_hand: "Juego de manos", dex: "Destreza", "wis save": "Salvación de Sabiduría",
    longsword: "Espada larga", "fire-bolt": "Rayo de fuego", "Magic Missile": "Proyectil mágico",
    "Sacred Flame save": "Salvación contra Llama sagrada", "slashing damage": "Daño cortante",
    "Fire Bolt damage": "Daño de Rayo de fuego", "death save": "Salvación contra la muerte", initiative: "Iniciativa",
    modifier: "modificador", "damage modifier": "modificador de daño",
  };
  for (const [label, name] of Object.entries(labels)) assert.equal(table.rollLabel?.(label), name, label);
  assert.equal(table.rollLabel?.("Ronda de la guardia"), undefined);
  assert.equal(table.rollName?.("check", { actorId: "ada", skill: "perception", dc: 12 }), "Percepción");
  assert.equal(table.rollName?.("check", { actorId: "ada", ability: "str", dc: 12 }), "Fuerza");
  assert.equal(table.rollName?.("saving_throw", { actorId: "ada", ability: "dex", dc: 12 }), "Salvación de Destreza");
  assert.equal(table.rollName?.("attack", { actorId: "ada", attackId: "longsword" }), "Espada larga");
  assert.equal(table.rollName?.("attack", { actorId: "rat", attackId: "bite" }), "Ataque");
  assert.equal(table.rollName?.("cast_spell", { actorId: "ada", spellId: "fire-bolt" }), "Rayo de fuego");
  assert.equal(table.rollName?.("death_save", { actorId: "ada" }), "Salvación contra la muerte");
});
