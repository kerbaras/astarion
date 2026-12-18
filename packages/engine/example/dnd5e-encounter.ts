import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resumeRule } from "../src/index.js";
import type { RuleRequest } from "../src/index.js";
import { dnd5eRuleset, dnd5eState } from "../src/rulesets/dnd5e/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

export const context = { sessionId: "bridge", actor: "dm" };
export const campaign = {
  schemaVersion: 2, id: "bridge_kit", title: "The Lantern Bridge", language: "en", toneNotes: [], contentToAvoid: [],
  ruleset: { id: dnd5eRuleset.id, version: dnd5eRuleset.version },
  kit: {
    regions: [{ id: "foothills", name: "Foothills" }],
    topologies: [{
      id: "bridge", entrySceneId: "bridge",
      scenes: [
        { id: "bridge", name: "Lantern Bridge", question: "What guards the crossing?", regionId: "foothills",
          x: 0, y: 0, npcIds: ["sentinel"],
          features: [{ id: "stairs", name: "River stairs", initialState: "hidden", states: ["hidden"] }] },
        { id: "road", name: "Old Road", question: "Where to next?", regionId: "foothills",
          x: 1, y: 0, terminal: true, npcIds: [], features: [] },
      ],
      routes: [
        { id: "fight", from: "bridge", to: "road", method: "combat", npcId: "sentinel", requires: [] },
        { id: "parley", from: "bridge", to: "road", method: "social", npcId: "sentinel", offerId: "trade", requires: [] },
        { id: "bypass", from: "bridge", to: "road", method: "investigation", clueId: "river_path", requires: [] },
      ],
    }],
    objectives: [{ id: "crossing", topologyId: "bridge", goal: "Cross the bridge", routeIds: ["fight", "parley", "bypass"] }],
    npcs: [{ id: "sentinel", name: "Bridge Sentinel", archetype: "Guard", want: "A working lantern", fear: "The dark",
      boundary: "No free passage", voice: "Quiet", offers: [{ id: "trade", terms: "Cross", cost: "A lantern" }] }],
    clues: [{ id: "river_path", fact: "The stairs lead to a ford.",
      discoveries: [{ topologyId: "bridge", sceneId: "bridge", method: "inspect", featureId: "stairs" }] }],
    bosses: [], twists: [], complications: [], palettes: [],
  },
};

export const abilities = { str: 16, dex: 14, con: 12, int: 10, wis: 10, cha: 8 };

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
  rule("create_character", { character: { id: "ada", name: "Ada", abilities, ac: 16, maxHp: 20,
    attacks: { spear: { kind: "melee", ability: "str", proficient: true,
      damage: [{ type: "piercing", dice: { count: 1, sides: 6 }, addAbility: true }] } } } });
  rule("create_character", { character: { id: "sentinel", name: "Bridge Sentinel", kind: "monster", abilities, ac: 13, maxHp: 12 } });
  const initiative = rule("roll_initiative", { actors: ["ada", "sentinel"] }, [[20]]);
  const order = dnd5eState(log.project().systemState!).turns.bridge.initiative;
  log.record({ type: "start_combat", order }, context);
  log.record({ type: "next_turn" }, context);
  const attack = rule("attack", { actorId: "ada", targetId: "sentinel", attackId: "spear", distance: 5 }, [[20], [5, 4]]);
  log.record({ type: "end_combat", reason: "party_won" }, context);
  return { initiative, attack };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const log = new SqliteCanonLog(":memory:");
  try {
    const { attack } = encounter(log);
    const state = log.project();
    const { sentinel } = dnd5eState(state.systemState!).actors;
    assert.equal(sentinel.death.dead, true);
    const { total } = attack.payload.outcome as { total: number };
    console.log(`Ada's player rolls a natural 20 and 2d6 for the critical hit: ${total} piercing damage.`);
    console.log(`Bridge Sentinel defeated; replayed ${state.seq} canon events under ${state.run.ruleset.id}@${state.run.ruleset.version}.`);
  } finally {
    log.close();
  }
}
