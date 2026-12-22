import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { attributes, campaign, context, encounter } from "../example/d10-encounter.js";
import { replay, resumeRule, startRun, systemRegistry } from "../src/index.js";
import type { CheckOptions, RuleRequest } from "../src/index.js";
import { d10State } from "../src/rulesets/d10/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

type Roll = { faces: number[]; face: number; extra: number | null; total: number; critical: boolean; fumble: boolean };
type Outcome = { roll: Roll; success: boolean; inspirationGranted: boolean; hit: boolean; amount: number; soaked: number };

function game(t: TestContext, checks?: Partial<CheckOptions>) {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  log.initialize(campaign, 123, context, { checks });
  const rule = (action: string, args: RuleRequest["args"], rolls?: number[][], manual = ["ada"]) => {
    let event = log.record({ type: "resolve_rule", action, args, ...(rolls && { manual }) }, context);
    for (const faces of rolls ?? []) {
      assert.equal(event.type, "roll_requested");
      const { rollId } = event.payload;
      log.record({ type: "answer_roll", rollId, answer: { faces } }, context);
      event = log.record(resumeRule(log.project(), rollId), context);
    }
    assert.equal(event.type, "rule_resolved");
    return event.payload.outcome as Outcome;
  };
  const create = (id: string, overrides: RuleRequest["args"] = {}) => rule("create_character", { character: {
    id, name: id, attributes, defense: 14, maxHp: 20, skills: { stealth: { attribute: "reflex", rank: 2 } },
    attacks: { blade: { attribute: "body", damage: { count: 1, sides: 6, flat: 2 } } }, ...overrides,
  } });
  const actor = (id = "ada") => d10State(log.project().systemState!).actors[id];
  return { log, rule, create, actor };
}

test("a d10 check adds attribute and skill, explodes on a natural 10 and fumbles on a natural 1", (t) => {
  const { create, rule } = game(t);
  create("ada");
  const args = { actorId: "ada", skillId: "stealth", difficulty: 15 };
  assert.deepEqual(rule("check", args, [[8]]).roll,
    { faces: [8], face: 8, extra: null, total: 14, mode: "normal", critical: false, fumble: false });
  const exploded = rule("check", args, [[10], [9]]);
  assert.deepEqual([exploded.roll.total, exploded.success], [25, true]);
  const fumbled = rule("check", { ...args, attribute: "body", difficulty: 1 }, [[1], [6]]);
  assert.deepEqual([fumbled.roll.total, fumbled.success], [0, false]);
});

test("advantage keeps the higher d10 before it explodes, and a wounded actor takes -2", (t) => {
  const { create, rule } = game(t);
  create("ada", { hp: 10 });
  const result = rule("check", { actorId: "ada", attribute: "mind", difficulty: 30, advantage: true, modifier: 1 }, [[3, 10], [4]]);
  assert.deepEqual(result.roll, { faces: [3, 10], face: 10, extra: 4, total: 15, mode: "advantage", critical: true, fumble: false });
  const plain = rule("check", { actorId: "ada", attribute: "mind", difficulty: 1, advantage: false, disadvantage: false }, [[5]]);
  assert.equal(plain.roll.face, 5);
  const initiative = rule("roll_initiative", { actors: ["ada"] }, [[3]]) as unknown as { rolls: { initiative: number }[] };
  assert.equal(initiative.rolls[0].initiative, 5);
});

test("d10 sheets reject skill and attack IDs too long for a roll label", (t) => {
  const { create } = game(t);
  const id = `a${"x".repeat(64)}`;
  assert.throws(() => create("ada", { attacks: { [id]: { damage: { count: 1, sides: 6 } } } }), /64/);
  assert.throws(() => create("ada", { skills: { [id]: { attribute: "mind", rank: 1 } } }), /64/);
});

test("d10 house rules default off and are pinned when enabled", (t) => {
  const args = { actorId: "ada", attribute: "will", difficulty: 40 };
  const standard = game(t);
  standard.create("ada");
  assert.equal(standard.rule("check", args, [[10], [1]]).success, false);
  assert.equal(standard.actor().inspiration, 0);
  assert.throws(() => standard.rule("check", { ...args, useInspiration: true }), /no inspiration/);
  const house = game(t, { natural20Passes: true, inspirationCap: 1 });
  house.create("ada");
  assert.equal(house.rule("check", args, [[2]]).inspirationGranted, true);
  assert.equal(house.actor().inspiration, 1);
  const inspired = house.rule("check", { ...args, useInspiration: true }, [[4, 10], [1]]);
  assert.deepEqual([inspired.roll.face, inspired.success, house.actor().inspiration], [10, true, 0]);
});

test("an opposed d10 check needs a higher total than the resisting roll", (t) => {
  const { create, rule } = game(t);
  create("ada");
  create("guard", { kind: "monster", skills: { notice: { attribute: "mind", rank: 4 } } });
  const args = { actorId: "ada", skillId: "stealth", opponent: { actorId: "guard", skillId: "notice" } };
  const tie = rule("opposed_check", args, [[6], [6]], ["ada", "guard"]);
  assert.deepEqual([tie.roll.total, (tie as unknown as { opposed: Roll }).opposed.total, tie.success], [12, 12, false]);
  assert.equal(rule("opposed_check", args, [[7], [6]], ["ada", "guard"]).success, true);
  assert.throws(() => rule("opposed_check", { ...args, opponent: { actorId: "ada", attribute: "mind" } }), /two actors/);
});

test("d10 attacks soak armor, a critical ignores it, and a natural 1 always misses", (t) => {
  const { create, rule, actor } = game(t);
  create("ada");
  create("ogre", { kind: "monster", defense: 0, armor: 3, maxHp: 30 });
  const args = { actorId: "ada", targetId: "ogre", attackId: "blade" };
  const soaked = rule("attack", args, [[5], [4]]);
  assert.deepEqual([soaked.hit, soaked.soaked, soaked.amount, actor("ogre").hp], [true, 3, 3, 27]);
  const critical = rule("attack", args, [[10], [2], [4]]);
  assert.deepEqual([critical.soaked, critical.amount, actor("ogre").hp], [0, 6, 21]);
  const fumble = rule("attack", { ...args, modifier: 20 }, [[1], [1]]);
  assert.deepEqual([fumble.roll.total, fumble.hit, actor("ogre").hp], [23, false, 21]);
  assert.throws(() => create("bad", { attacks: { kick: { skillId: "brawl", damage: { count: 1, sides: 4 } } } }), /Unknown skill/);
});

test("a d10 character goes down at 0 HP and dies from further damage; a monster dies at 0", (t) => {
  const { create, rule, actor } = game(t);
  create("ada", { armor: 2 });
  create("rat", { kind: "monster", maxHp: 3 });
  rule("damage", { targetId: "ada", amount: 22 });
  assert.deepEqual([actor().hp, actor().dead], [0, false]);
  assert.throws(() => rule("check", { actorId: "ada", attribute: "body", difficulty: 5 }), /ada is down/);
  rule("heal", { targetId: "ada", amount: 4 });
  rule("damage", { targetId: "ada", amount: 4, ignoreArmor: true });
  rule("damage", { targetId: "ada", amount: 1, ignoreArmor: true });
  assert.deepEqual([actor().hp, actor().dead], [0, true]);
  rule("heal", { targetId: "ada", amount: 5 });
  assert.equal(actor().hp, 0);
  rule("damage", { targetId: "rat", amount: 3, ignoreArmor: true });
  assert.equal(actor("rat").dead, true);
  create("bea", { maxHp: 5 });
  rule("damage", { targetId: "bea", amount: 10, ignoreArmor: true });
  assert.equal(actor("bea").dead, true);
});

test("d10 initiative orders combat and allows one attack per turn", (t) => {
  const { log, create, rule } = game(t);
  create("ada");
  create("ogre", { kind: "monster", attributes: { ...attributes, reflex: 1 }, maxHp: 30, defense: 0 });
  const { initiative } = rule("roll_initiative", { actors: ["ada", "ogre"] }, [[3]]) as unknown as { initiative: unknown };
  const { initiative: order } = d10State(log.project().systemState!).turns.bridge;
  assert.deepEqual(order, initiative);
  assert.equal(order[0].id === "ada" ? order[0].initiative : order[1].initiative, 7);
  log.record({ type: "start_combat", order }, context);
  log.record({ type: "next_turn" }, context);
  const first = order[0].id;
  const other = first === "ada" ? "ogre" : "ada";
  rule("attack", { actorId: first, targetId: other, attackId: "blade" });
  assert.throws(() => rule("attack", { actorId: first, targetId: other, attackId: "blade" }), /no action available/);
  assert.throws(() => rule("attack", { actorId: other, targetId: first, attackId: "blade" }), /no action available/);
  log.record({ type: "next_turn" }, context);
  rule("attack", { actorId: other, targetId: first, attackId: "blade" });
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("a scripted d10 encounter records a player's exploding crit and exactly replays a mixed dice source", (t) => {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const { attack, initiative } = encounter(log);
  const events = log.read();
  const state = log.project();
  assert.equal(initiative.rng.length, 1);
  assert.equal(attack.rng.length, 0);
  assert.deepEqual(attack.payload.outcome, {
    kind: "attack", roll: { faces: [10], face: 10, extra: 7, total: 23, mode: "normal", critical: true, fumble: false },
    defense: 15, hit: true, critical: true, raw: 12, soaked: 0, amount: 12,
    updates: (attack.payload.outcome as { updates: unknown }).updates,
  });
  assert.equal(d10State(state.systemState!).actors.sentinel.dead, true);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(events)), "pinned"), state);
  const tampered = events.map((event) => event.seq === attack.seq
    ? { ...attack, payload: { ...attack.payload, outcome: { amount: 99 } } } : event);
  assert.throws(() => replay(tampered), /Rule replay mismatch/);
  assert.throws(() => startRun({ ...campaign, ruleset: { ...campaign.ruleset, version: "99" } }, 42, context), /Unsupported ruleset/);
});

test("the d10 sheet names attributes in Spanish, never by engine key", (t) => {
  const { log, create } = game(t);
  create("ada");
  const [sheet] = systemRegistry.get("astarion-d10@1.0.0")!.system!.table!.sheets(log.project());
  assert.deepEqual(sheet.attributes.map(({ id, label }) => [id, label]),
    Object.entries({ body: "Cuerpo", reflex: "Reflejos", mind: "Mente", will: "Voluntad", presence: "Presencia" })
      .filter(([id]) => Object.hasOwn(attributes, id)));
});
