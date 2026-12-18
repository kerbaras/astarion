import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resumeRule } from "../src/index.js";
import type { RuleRequest } from "../src/index.js";
import { bladesRuleset, bladesState } from "../src/rulesets/blades/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

export const context = { sessionId: "vault", actor: "gm" };
export const campaign = {
  schemaVersion: 2, id: "lampblack_vault", title: "The Lampblack Vault", language: "en", toneNotes: [], contentToAvoid: [],
  ruleset: { id: bladesRuleset.id, version: bladesRuleset.version },
  kit: {
    regions: [{ id: "crows_foot", name: "Crow's Foot" }],
    topologies: [{
      id: "vault", entrySceneId: "roof",
      scenes: [
        { id: "roof", name: "Counting-house roof", question: "How do you get inside?", regionId: "crows_foot",
          x: 0, y: 0, npcIds: ["warden"],
          features: [{ id: "skylight", name: "Skylight", initialState: "latched", states: ["latched"] }] },
        { id: "vault_room", name: "Vault room", question: "What do you take?", regionId: "crows_foot",
          x: 1, y: 0, terminal: true, npcIds: [], features: [] },
      ],
      routes: [
        { id: "break_in", from: "roof", to: "vault_room", method: "combat", npcId: "warden", requires: [] },
        { id: "bribe", from: "roof", to: "vault_room", method: "social", npcId: "warden", offerId: "cut", requires: [] },
        { id: "skylight", from: "roof", to: "vault_room", method: "investigation", clueId: "loose_latch", requires: [] },
      ],
    }],
    objectives: [{ id: "score", topologyId: "vault", goal: "Crack the vault", routeIds: ["break_in", "bribe", "skylight"] }],
    npcs: [{ id: "warden", name: "Vault Warden", archetype: "Bluecoat", want: "Coin", fear: "The Inspectors",
      boundary: "Never opens the vault himself", voice: "Gravel", offers: [{ id: "cut", terms: "Look away", cost: "A tenth" }] }],
    clues: [{ id: "loose_latch", fact: "The skylight latch is rusted through.",
      discoveries: [{ topologyId: "vault", sceneId: "roof", method: "inspect", featureId: "skylight" }] }],
    bosses: [], twists: [], complications: [], palettes: [],
  },
};

export const vex = { id: "vex", name: "Vex", playbook: "Cutter", actions: { skirmish: 2, prowl: 1, command: 1, attune: 1 }, armor: 1 };
export const nyx = { id: "nyx", name: "Nyx", playbook: "Lurk", actions: { prowl: 2, finesse: 1, tinker: 1, study: 1, sway: 1 } };

export function score(log: SqliteCanonLog) {
  log.initialize(campaign, 42, context);
  const rule = (action: string, args: RuleRequest["args"], roller?: string, faces?: number[]) => {
    let event = log.record({ type: "resolve_rule", action, args, ...(roller && { manual: [roller] }) }, context);
    if (faces) {
      assert.equal(event.type, "roll_requested");
      const { rollId } = event.payload;
      log.record({ type: "answer_roll", rollId, answer: { faces } }, context);
      event = log.record(resumeRule(log.project(), rollId), context);
    }
    assert.equal(event.type, "rule_resolved");
    return event;
  };
  rule("create_scoundrel", { scoundrel: vex });
  rule("create_scoundrel", { scoundrel: nyx });
  rule("create_clock", { clock: { id: "vault", name: "Crack the vault", segments: 6 } });
  rule("create_clock", { clock: { id: "alarm", name: "Bluecoats alerted", segments: 4 } });
  const prowl = rule("action_roll", { actorId: "nyx", action: "prowl", position: "risky", effect: "standard", clockId: "vault" },
    "nyx", [6, 4]);
  const slip = rule("action_roll", { actorId: "vex", action: "skirmish", position: "desperate", effect: "standard", clockId: "vault" },
    "vex", [3, 2]);
  const resist = rule("resistance_roll", { actorId: "vex", attribute: "prowess", harm: { level: 2, description: "Cracked ribs" } },
    "vex", [5, 2]);
  const alarm = rule("fortune_roll", { label: "Do the bluecoats hear?", dice: 2, clockId: "alarm" });
  const crack = rule("action_roll", { actorId: "vex", action: "skirmish", position: "risky", effect: "standard", clockId: "vault",
    push: ["dice"], assistId: "nyx" }, "vex", [6, 6, 3, 1]);
  rule("end_score", {});
  const vice = rule("indulge_vice", { actorId: "vex" });
  return { prowl, slip, resist, alarm, crack, vice };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const log = new SqliteCanonLog(":memory:");
  try {
    const { crack, resist, vice } = score(log);
    const state = log.project();
    const { scoundrels, clocks } = bladesState(state.systemState!);
    type Rolled = { roll: { faces: number[]; result: string }; effect?: string; ticks?: number; stress?: number; cleared?: number };
    const outcome = (event: typeof crack) => event.payload.outcome as Rolled;
    const faces = (event: typeof crack) => `[${outcome(event).roll.faces.join(", ")}]`;
    console.log(`Vex resists cracked ribs with Prowess ${faces(resist)}: ${outcome(resist).stress} stress, harm drops to lesser.`);
    console.log(`Vex pushes with Nyx's help ${faces(crack)}: ${outcome(crack).roll.result}, ${outcome(crack).effect} effect, ${outcome(crack).ticks} ticks.`);
    console.log(`Downtime vice ${faces(vice)}: clears ${outcome(vice).cleared} stress.`);
    console.log(`Clocks: ${Object.values(clocks).map(({ name, filled, segments }) => `${name} ${filled}/${segments}`).join(", ")}.`);
    console.log(`Vex: stress ${scoundrels.vex.stress}/${scoundrels.vex.stressMax}, lesser harm "${scoundrels.vex.harm.lesser.join(", ")}", prowess xp ${scoundrels.vex.xp.prowess}.`);
    console.log(`Replayed ${state.seq} canon events under ${state.run.ruleset.id}@${state.run.ruleset.version}.`);
  } finally {
    log.close();
  }
}
