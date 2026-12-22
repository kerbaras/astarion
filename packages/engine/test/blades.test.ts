import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { campaign, context, nyx, score, vex } from "../example/blades-score.js";
import type { Dice } from "../src/dice.js";
import { replay, resumeRule, systemRegistry } from "../src/index.js";
import type { RuleRequest } from "../src/index.js";
import { attributeRating, bladesState, rollPool } from "../src/rulesets/blades/index.js";
import type { Scoundrel } from "../src/rulesets/blades/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const fixed = (...faces: number[]): Dice => ({ roll: ({ count }) => {
  const rolled = faces.splice(0, count);
  return { faces: rolled, total: rolled.reduce((sum, face) => sum + face, 0) };
} });

function game(t: TestContext) {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  log.initialize(campaign, 123, context);
  const rule = (action: string, args: RuleRequest["args"], faces?: number[], roller = "vex") => {
    let event = log.record({ type: "resolve_rule", action, args, ...(faces && { manual: [roller] }) }, context);
    if (faces) {
      assert.equal(event.type, "roll_requested");
      const { rollId } = event.payload;
      log.record({ type: "answer_roll", rollId, answer: { faces } }, context);
      event = log.record(resumeRule(log.project(), rollId), context);
    }
    assert.equal(event.type, "rule_resolved");
    return event.payload.outcome as Record<string, unknown>;
  };
  const state = () => bladesState(log.project().systemState!);
  const sheet = (id: string): Scoundrel => state().scoundrels[id];
  rule("create_scoundrel", { scoundrel: vex });
  rule("create_scoundrel", { scoundrel: nyx });
  rule("create_clock", { clock: { id: "vault", name: "Crack the vault", segments: 8 } });
  return { log, rule, state, sheet };
}

test("Blades is registered and pools read the highest die, criticals and zero dice", () => {
  assert.equal(systemRegistry.has("blades-in-the-dark@1.0.0"), true);
  assert.deepEqual(rollPool(fixed(6, 6, 2), "vex", "skirmish", 3), { dice: 3, faces: [6, 6, 2], highest: 6, result: "critical" });
  assert.equal(rollPool(fixed(1, 6), "vex", "skirmish", 2).result, "success");
  assert.equal(rollPool(fixed(5, 2), "vex", "skirmish", 2).result, "partial");
  assert.equal(rollPool(fixed(3), "vex", "skirmish", 1).result, "failure");
  assert.deepEqual(rollPool(fixed(6, 6), "vex", "skirmish", 0), { dice: 0, faces: [6, 6], highest: 6, result: "success" });
  assert.deepEqual(rollPool(fixed(6, 2), "vex", "skirmish", -1), { dice: 0, faces: [6, 2], highest: 2, result: "failure" });
});

test("action rolls count assists, pushes and harm, scale effect and tick clocks", (t) => {
  const { rule, sheet, state } = game(t);
  const pushed = rule("action_roll", { actorId: "vex", action: "skirmish", position: "desperate", effect: "standard",
    push: ["dice"], assistId: "nyx", clockId: "vault" }, [6, 6, 1, 2]);
  assert.deepEqual(pushed, { kind: "action_roll", action: "skirmish", position: "desperate", effect: "great",
    roll: { dice: 4, faces: [6, 6, 1, 2], highest: 6, result: "critical" }, trauma: false, ticks: 3,
    scoundrels: [sheet("vex"), sheet("nyx")], clocks: [state().clocks.vault] });
  assert.equal(sheet("vex").stress, 2);
  assert.equal(sheet("nyx").stress, 1);
  assert.deepEqual(sheet("vex").xp, { insight: 0, prowess: 1, resolve: 0 });
  assert.equal(state().clocks.vault.filled, 3);
  const failed = rule("action_roll", { actorId: "vex", action: "command", position: "risky", effect: "great", clockId: "vault" }, [3]);
  assert.deepEqual([failed.ticks, state().clocks.vault.filled], [0, 3]);

  rule("harm", { actorId: "vex", level: 1, description: "Bruised" });
  rule("harm", { actorId: "vex", level: 2, description: "Deep cut" });
  const hurt = rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    push: ["effect"], clockId: "vault" }, [5]);
  assert.deepEqual([hurt.effect, (hurt.roll as { dice: number }).dice, hurt.ticks], ["standard", 1, 2]);
  assert.equal(state().clocks.vault.filled, 5);
  const unrelated = rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    harmApplies: false }, [5, 1]);
  assert.deepEqual([unrelated.effect, (unrelated.roll as { dice: number }).dice], ["standard", 2]);
  rule("harm", { actorId: "vex", level: 3, description: "Shattered leg" });
  assert.equal((rule("action_roll", { actorId: "vex", action: "command", position: "risky", effect: "standard",
    harmApplies: false }, [4]).roll as { dice: number }).dice, 1);
  assert.throws(() => rule("action_roll", { actorId: "vex", action: "prowl", position: "risky", effect: "standard" }),
    /needs help to act with severe harm/);
  const alone = rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    push: ["help", "dice", "effect"] }, [4, 2]);
  assert.deepEqual([alone.effect, (alone.roll as { dice: number }).dice, alone.trauma, sheet("vex").trauma], ["standard", 2, true, 1]);
  const zero = rule("action_roll", { actorId: "nyx", action: "wreck", position: "controlled", effect: "limited" }, [6, 2], "nyx");
  assert.deepEqual(zero.roll, { dice: 0, faces: [6, 2], highest: 2, result: "failure" });
});

test("stress overflow marks trauma, harm rolls upward and retirement or death ends play", (t) => {
  const { rule, sheet } = game(t);
  rule("stress", { actorId: "vex", amount: 8 });
  assert.deepEqual(rule("stress", { actorId: "vex", amount: 1 }), { kind: "stress", trauma: true, scoundrels: [sheet("vex")] });
  assert.deepEqual([sheet("vex").stress, sheet("vex").trauma], [0, 1]);
  for (let trauma = 2; trauma <= 4; trauma++) rule("stress", { actorId: "vex", amount: 10 });
  assert.equal(sheet("vex").retired, true);
  assert.throws(() => rule("stress", { actorId: "vex", amount: 1 }), /out of the game/);

  assert.deepEqual([1, 1, 1, 2, 2].map((level) => rule("harm", { actorId: "nyx", level, description: "Wound" }).level), [1, 1, 2, 2, 3]);
  assert.deepEqual(sheet("nyx").harm, { lesser: ["Wound", "Wound"], moderate: ["Wound", "Wound"], severe: ["Wound"] });
  assert.equal(rule("harm", { actorId: "nyx", level: 1, description: "Graze" }).level, 4);
  assert.equal(sheet("nyx").dead, true);
});

test("resistance costs six minus the highest die, armor resists once per score", (t) => {
  const { rule, sheet } = game(t);
  assert.equal(attributeRating(sheet("vex"), "prowess"), 2);
  const resisted = rule("resistance_roll", { actorId: "vex", attribute: "prowess", harm: { level: 3, description: "Stabbed" } }, [4, 2]);
  assert.deepEqual([resisted.stress, resisted.harm, sheet("vex").stress, sheet("vex").harm.moderate], [2, 2, 2, ["Stabbed"]]);
  const critical = rule("resistance_roll", { actorId: "vex", attribute: "prowess" }, [6, 6]);
  assert.deepEqual([critical.stress, sheet("vex").stress], [-1, 1]);
  assert.deepEqual(rule("use_armor", { actorId: "vex", harm: { level: 1, description: "Scratch" } }).harm, null);
  assert.deepEqual(sheet("vex").harm.lesser, []);
  assert.throws(() => rule("use_armor", { actorId: "vex" }), /no armor left/);
  rule("end_score", {});
  assert.equal(sheet("vex").armorUsed, 0);
});

test("vice clears stress and flags overindulgence, recovery fills the healing clock", (t) => {
  const { rule, sheet } = game(t);
  rule("stress", { actorId: "vex", amount: 4 });
  assert.equal(attributeRating(sheet("vex"), "insight"), 0);
  assert.deepEqual(rule("indulge_vice", { actorId: "vex" }, [3, 5]), { kind: "indulge_vice",
    roll: { dice: 0, faces: [3, 5], highest: 3, result: "failure" }, cleared: 3, overindulged: false, scoundrels: [sheet("vex")] });
  const binge = rule("indulge_vice", { actorId: "nyx" }, [6], "nyx");
  assert.deepEqual([binge.cleared, binge.overindulged, sheet("nyx").stress], [0, true, 0]);
  const relief = rule("indulge_vice", { actorId: "vex" }, [6, 4]);
  assert.deepEqual([relief.cleared, relief.overindulged, sheet("vex").stress], [1, true, 0]);

  rule("harm", { actorId: "vex", level: 1, description: "Bruised" });
  rule("harm", { actorId: "vex", level: 3, description: "Broken arm" });
  assert.equal(rule("recover", { actorId: "vex", healerId: "nyx" }, [5], "nyx").ticks, 2);
  assert.equal(sheet("vex").healing, 2);
  rule("recover", { actorId: "vex", dice: 1 }, [6], "gm");
  assert.deepEqual([sheet("vex").healing, sheet("vex").harm], [1, { lesser: [], moderate: ["Broken arm"], severe: [] }]);
});

test("Blades validates arguments and the table's clocks", (t) => {
  const { rule } = game(t);
  assert.throws(() => rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    push: ["dice"], devilsBargain: true }), /not both/);
  assert.throws(() => rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    push: ["effect", "effect"] }), /each benefit once/);
  assert.throws(() => rule("create_scoundrel", { scoundrel: { id: "full", name: "Full", stress: 9 } }), /full stress track/);
  assert.throws(() => rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard",
    assistId: "vex" }), /cannot assist their own roll/);
  assert.throws(() => rule("create_clock", { clock: { id: "odd", name: "Odd", segments: 5 } }), /4, 6, 8 or 12/);
  assert.throws(() => rule("create_scoundrel", { scoundrel: vex }), /Duplicate scoundrel/);
  assert.throws(() => rule("recover", { actorId: "vex" }), /healer or a fortune dice pool/);
  assert.throws(() => rule("tick_clock", { clockId: "missing", ticks: 1 }), /Unknown clock/);
  assert.throws(() => rule("sneak", {}), /Unknown Blades action/);
  assert.deepEqual(rule("tick_clock", { clockId: "vault", ticks: 12 }).clocks, [{ id: "vault", name: "Crack the vault", segments: 8, filled: 8 }]);
});

test("a scripted Blades score records player dice and exactly replays a mixed dice source", (t) => {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const { slip, resist, alarm, crack, vice } = score(log);
  const events = log.read();
  const state = log.project();
  const { scoundrels, clocks } = bladesState(state.systemState!);
  assert.equal(crack.rng.length, 0);
  assert.equal(alarm.rng.length, 2);
  assert.equal(vice.rng.length, 2);
  assert.equal((slip.payload.outcome as { ticks: number }).ticks, 0);
  assert.deepEqual([resist.payload.outcome].map((outcome) => outcome as { stress: number; harm: number })
    .map(({ stress, harm }) => [stress, harm]), [[1, 1]]);
  assert.equal((crack.payload.outcome as { roll: { result: string } }).roll.result, "critical");
  assert.equal(clocks.vault.filled, 4);
  assert.deepEqual(scoundrels.vex.harm.lesser, ["Cracked ribs"]);
  assert.deepEqual(scoundrels.vex.xp, { insight: 0, prowess: 1, resolve: 0 });
  assert.deepEqual(replay(JSON.parse(JSON.stringify(events)), "pinned"), state);
  const tampered = events.map((event) => event.seq === crack.seq
    ? { ...crack, payload: { ...crack.payload, outcome: { ...crack.payload.outcome as object, ticks: 6 } } } : event);
  assert.throws(() => replay(tampered), /Rule replay mismatch/);
});

test("names Blades rolls for the table in Spanish, never by action id", () => {
  const table = systemRegistry.get("blades-in-the-dark@1.0.0")!.system!.table!;
  assert.equal(table.rollLabel?.("prowl"), "Merodear");
  assert.equal(table.rollLabel?.("prowess resistance"), "Resistencia con Destreza");
  assert.equal(table.rollLabel?.("Ronda de la guardia"), undefined);
  const roll = { dice: 0, faces: [3, 1], highest: 1, result: "failure" };
  assert.deepEqual(table.describeRoll?.("action_roll", { kind: "action_roll", action: "prowl", roll }),
    { label: "Merodear", faces: [3, 1], kept: 1, result: "fallo" });
  assert.equal(table.describeRoll?.("resistance_roll", { kind: "resistance_roll", roll })?.label, "Resistencia");
  assert.equal(table.describeRoll?.("fortune_roll", { kind: "fortune_roll", label: "Ronda de la guardia", roll })?.label,
    "Ronda de la guardia");
});
