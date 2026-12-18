import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resumeRule } from "../src/index.js";
import type { RuleRequest } from "../src/index.js";
import { d10Ruleset, d10State } from "../src/rulesets/d10/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";
import { campaign as bridge } from "./dnd5e-encounter.js";

export const context = { sessionId: "bridge", actor: "dm" };
export const campaign = { ...bridge, id: "bridge_kit_d10", ruleset: { id: d10Ruleset.id, version: d10Ruleset.version } };

export const attributes = { body: 3, reflex: 4, mind: 2, will: 2, presence: 1 };

export function encounter(log: SqliteCanonLog) {
  log.initialize(campaign, 42, context);
  const rule = (action: string, args: RuleRequest["args"], rolls: number[][] = []) => {
    let event = log.record({ type: "resolve_rule", action, args, ...(rolls.length && { manual: ["ada"] }) }, context);
    for (const faces of rolls) {
      assert.equal(event.type, "roll_requested");
      const { rollId } = event.payload;
      log.record({ type: "answer_roll", rollId, answer: { faces } }, context);
      event = log.record(resumeRule(log.project(), rollId), context);
    }
    assert.equal(event.type, "rule_resolved");
    return event;
  };
  rule("create_character", { character: { id: "ada", name: "Ada", attributes, defense: 14, armor: 2, maxHp: 20,
    skills: { melee: { attribute: "body", rank: 3 } },
    attacks: { spear: { skillId: "melee", attribute: "body", damage: { count: 2, sides: 6, flat: 1 } } } } });
  rule("create_character", { character: { id: "sentinel", name: "Bridge Sentinel", kind: "monster", attributes,
    defense: 15, armor: 4, maxHp: 12 } });
  const initiative = rule("roll_initiative", { actors: ["ada", "sentinel"] }, [[10]]);
  const { initiative: order } = d10State(log.project().systemState!).turns.bridge;
  log.record({ type: "start_combat", order }, context);
  log.record({ type: "next_turn" }, context);
  const attack = rule("attack", { actorId: "ada", targetId: "sentinel", attackId: "spear" }, [[10], [7], [6, 5]]);
  log.record({ type: "end_combat", reason: "party_won" }, context);
  return { initiative, attack };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const log = new SqliteCanonLog(":memory:");
  try {
    const { attack } = encounter(log);
    const state = log.project();
    const { sentinel } = d10State(state.systemState!).actors;
    assert.equal(sentinel.dead, true);
    const { roll, amount } = attack.payload.outcome as { roll: { total: number }; amount: number };
    console.log(`Ada's player rolls a natural 10 that explodes for a ${roll.total} attack; the critical skips armor for ${amount} damage.`);
    console.log(`Bridge Sentinel defeated; replayed ${state.seq} canon events under ${state.run.ruleset.id}@${state.run.ruleset.version}.`);
  } finally {
    log.close();
  }
}
