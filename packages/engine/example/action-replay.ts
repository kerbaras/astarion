import assert from "node:assert/strict";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { projectScene, replay } from "../src/index.js";
import type { Command, SourcedStuntArgs } from "../src/index.js";
import { createMonster, d20Ruleset } from "../src/rulesets/d20/index.js";
import type { D20Outcome } from "../src/rulesets/d20/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const campaign: CampaignPackageV2 = {
  schemaVersion: 2, id: "vault_demo", title: "The Vault",
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  language: "en", toneNotes: [], contentToAvoid: [],
  kit: {
    regions: [{ id: "south", name: "South" }],
    topologies: [{
      id: "vault", entrySceneId: "vault",
      scenes: [
        { id: "vault", name: "Vault", regionId: "south", x: 0, y: 0, question: "How do we get past the guard?",
          npcIds: ["guard"], features: [{ id: "door", name: "Side Door", initialState: "shut", states: ["shut"] }] },
        { id: "yard", name: "Yard", regionId: "south", x: 0, y: 1, question: "What lies beyond?",
          terminal: true, npcIds: [], features: [] },
      ],
      routes: [
        { id: "fight", from: "vault", to: "yard", method: "combat", npcId: "guard", requires: [] },
        { id: "talk", from: "vault", to: "yard", method: "social", npcId: "guard", offerId: "pass", requires: [] },
        { id: "sneak", from: "vault", to: "yard", method: "stealth", featureId: "door", requires: [] },
        { id: "walk", from: "vault", to: "yard", method: "travel", requires: [] },
      ],
    }],
    npcs: [{ id: "guard", name: "Guard", archetype: "Sentry", want: "Keep watch", fear: "The dark",
      boundary: "No threats", voice: "Clipped", offers: [{ id: "pass", terms: "Show a pass", cost: "Hand it over" }] }],
    objectives: [{ id: "exit", topologyId: "vault", goal: "Reach the yard", routeIds: ["fight", "talk", "sneak"] }],
    clues: [], complications: [], twists: [], bosses: [], palettes: [],
  },
};

const context = { sessionId: "action_demo", actor: "dm" };
const scope = { sceneId: "vault", cause: { sourceId: "demo" } };
const log = new SqliteCanonLog(":memory:", d20Ruleset);
const record = (command: Command) => log.record(command, context);

try {
  log.initialize(campaign, 42, context);
  record({ type: "enter_scene", ...scope });
  const event = record({ type: "resolve_rule", action: "create_character", args: {
    id: "lyra", name: "Lyra", job: "mago", startingWeapon: "baston",
    stats: { INT: 3, AGI: 2, VIT: 1, PER: 0, FUE: -1 },
    trainedSkills: ["saber_arcano", "investigar", "percibir"],
  } });
  assert.equal(event.type, "rule_resolved");
  const created = event.payload.outcome as D20Outcome;
  assert.equal(created.kind, "character_created");
  const hero = { ...created.character, mp: 0 };
  record({ type: "set_sheet", playerId: hero.id, sheet: hero });
  const guard = createMonster("E", { id: "guard", name: "Guard", zone: "cerca" });
  const rolled = record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: hero.id, agi: hero.stats.AGI, isPlayer: true },
    { id: guard.id, agi: guard.agi, isPlayer: false, monster: guard },
  ] } });
  assert.equal(rolled.type, "rule_resolved");
  const initiative = rolled.payload.outcome as D20Outcome;
  assert.equal(initiative.kind, "initiative_rolled");
  record({ type: "start_combat", order: initiative.entries.map(({ id, total }) => ({ id, initiative: total })) });
  record({ type: "next_turn" });
  if (initiative.order[0] !== hero.id) {
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: initiative.order[0] } });
    record({ type: "next_turn" });
  }
  record({ type: "resolve_rule", action: "start_turn", args: { actorId: hero.id } });

  const before = log.project();
  console.log(`Runtime ${before.run.runtimeVersion}; scene ${before.sessions.get(context.sessionId)?.sceneId}`);
  const stunt: SourcedStuntArgs = { actorId: hero.id, targetId: guard.id, source: { kind: "skill", id: "proyectil_arcano" } };
  assert.throws(() => record({ type: "resolve_rule", action: "stunt", args: stunt, manual: [hero.id] }), (error: Error) => {
    console.log(`stunt refused: ${error.message}`);
    return /Not enough MP/.test(error.message);
  });
  const rejected = log.project();
  assert.equal(rejected.nextDrawIndex, before.nextDrawIndex);
  assert.equal(rejected.seq, before.seq);
  assert.equal(rejected.rolls.size, before.rolls.size);
  console.log(`stunt dice rolled: ${rejected.nextDrawIndex - before.nextDrawIndex}; canon events added: ${rejected.seq - before.seq}`);

  const moved = record({ type: "move_local", ...scope, actorId: hero.id, action: "step",
    targetZone: "cuerpo_a_cuerpo", targetId: guard.id });
  assert.equal(moved.type, "local_moved");
  const after = replay(log.read(), "pinned");
  const scene = projectScene(after, context.sessionId);
  const zone = scene?.positions.get(hero.id);
  const engaged = after.sceneWorld?.actions.get(context.sessionId)?.engagements.get(hero.id);
  assert.equal(zone, "cuerpo_a_cuerpo");
  assert.equal(engaged, guard.id);
  assert.equal(scene?.id, projectScene(before, context.sessionId)?.id);
  console.log(`move_local: ${hero.id} ${hero.zone} → ${zone}; engaged with ${engaged}; scene ${scene?.id} unchanged (replayed)`);

  assert.throws(() => record({ type: "travel", ...scope, routeId: "walk", actorIds: [hero.id] }), (error: Error) => {
    console.log(`travel refused: ${error.message}`);
    return /during combat/.test(error.message);
  });
} finally {
  log.close();
}
