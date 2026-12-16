import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { propose, replay, rngDice, startRun } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import { createMonster, d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { Combatant, D20Outcome } from "@astarion/engine/rulesets/d20";
import { parseCampaignPackage } from "@astarion/package-schema";
import { d20Canon, describeVictoryOutcomes, resolveD20Tool } from "../src/d20.js";
import { tableRollResults, tableTurnOrder } from "../src/table-display.js";

const context = { sessionId: "table", actor: "dm" };
const campaign = {
  ...parseCampaignPackage(JSON.parse(readFileSync(
    new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
  ))),
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
};

function fight() {
  const log: CanonEvent[] = startRun(campaign, 42, context);
  const record = (command: Command) => {
    const event = propose(log, command, context, d20Ruleset);
    log.push(event);
    return event;
  };
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "lena", name: "Lena", job: "mago",
    stats: { FUE: -1, AGI: 2, PER: 1, VIT: 0, INT: 3 },
    trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston",
    consumables: { pocion_vida: 1, pocion_mana: 0 },
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const queen = createMonster("E", { id: "queen", name: "Reina Druida" });
  const actors: Record<string, Combatant> = {
    lena: { actorKind: "character", sheet: created.character },
    queen: { actorKind: "monster", sheet: queen },
  };
  record({ type: "set_sheet", playerId: "lena", sheet: created.character });
  const rolled = record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "lena", isPlayer: true, agi: created.character.stats.AGI },
    { id: "queen", isPlayer: false, agi: queen.agi, monster: queen },
  ] } });
  assert.equal(rolled.type, "rule_resolved");
  const outcome = rolled.payload.outcome as D20Outcome;
  assert.equal(outcome.kind, "initiative_rolled");
  const [first, second] = outcome.entries.map(({ id }) => id);
  const startTurn = (id: string) => record({ type: "resolve_rule", action: "start_turn", args: { actor: actors[id] } });
  const nextTurn = () => {
    const { event } = resolveD20Tool("next_turn", {}, log, replay(log, d20Ruleset), campaign, context.sessionId, record);
    assert.ok(event.type === "rule_resolved");
    return (event.payload.outcome as Extract<D20Outcome, { kind: "turn_started" }>).actor.sheet.id;
  };
  const turnsStarted = () => log.flatMap((event) => event.type === "turn_started" ? [event.payload.actor] : []);
  return { log, record, entries: outcome.entries, first, second, startTurn, nextTurn, turnsStarted, actors };
}

test("a turn the engine started before the session stopped is resumed, not skipped", () => {
  const { record, entries, first, second, startTurn, nextTurn, turnsStarted } = fight();
  record({ type: "start_combat", order: entries.map(({ id, total }) => ({ id, initiative: total })) });
  record({ type: "next_turn" });
  startTurn(first);
  record({ type: "next_turn" });
  assert.equal(nextTurn(), second);
  assert.deepEqual(turnsStarted(), [first, second]);
});

test("a fight saved before the turn machine continues from its current actor and round", () => {
  const { log, first, second, startTurn, nextTurn } = fight();
  const legacy = { ...context, seq: log.at(-1)!.seq + 1, rng: [], type: "initiative_set", payload: { order: [first, second] } };
  log.push(legacy as CanonEvent);
  for (const id of [first, second, first]) startTurn(id);
  assert.equal(nextTurn(), second);
  const engineTurns = log.flatMap((event) => event.type === "turn_started" ? [event.payload] : []);
  assert.deepEqual(engineTurns, [{ actor: second, round: 2 }]);
  assert.deepEqual(replay(log, d20Ruleset).sessions.get(context.sessionId)?.combat?.round, 2);
});

test("a combatant who left on their pending turn is not resumed", () => {
  const { log, record, entries, first, second, startTurn, nextTurn } = fight();
  record({ type: "start_combat", order: entries.map(({ id, total }) => ({ id, initiative: total })) });
  record({ type: "next_turn" });
  startTurn(first);
  record({ type: "next_turn" });
  record({ type: "leave_combat", id: second, reason: "fled" });
  const state = replay(log, d20Ruleset);
  const order = tableTurnOrder(d20Canon(state, log, context.sessionId, campaign), state, context.sessionId);
  assert.equal(order?.current, null);
  assert.equal(order?.next?.id, first);
  assert.deepEqual(order?.order.map(({ id }) => id), [first]);
  assert.equal(nextTurn(), first);
});

test("victory tells a faction change from before the last enemy falls", () => {
  const { log, record, entries } = fight();
  record({ type: "declare_fact", id: "guardia", name: "Guardia", kind: "npc", locationId: "southern_dungeon" });
  record({ type: "start_combat", order: [
    ...entries.map(({ id, total }) => ({ id, initiative: total })),
    { id: "guardia", initiative: 1 },
  ] });
  record({ type: "kill_npc", npcId: "queen" });
  assert.equal(replay(log).world.factions.get("druids")?.attitude, "hostile");
  record({ type: "grant_xp", playerId: "lena", amount: 9 });
  record({ type: "next_turn" });
  record({ type: "kill_npc", npcId: "guardia" });
  record({ type: "grant_xp", playerId: "lena", amount: 50 });
  record({ type: "set_inventory", playerId: "lena", itemId: "coins", quantity: 2 });
  record({ type: "end_combat", reason: "party_won" });
  record({ type: "set_scene", sceneId: "gate" });

  assert.deepEqual(describeVictoryOutcomes(log, context.sessionId, "gate"), [
    "Lena recibe 50 XP y 2 monedas.",
    "La facción Druidas se vuelve hostil hacia el grupo.",
  ]);
});

test("a recorded death save shows its difficulty and result", () => {
  const { log, actors, record } = fight();
  const lena = actors.lena;
  assert.equal(lena.actorKind, "character");
  const event = record({ type: "resolve_rule", action: "start_turn", args: {
    actor: { ...lena, sheet: { ...lena.sheet, hp: 0, caido: true } },
  } });
  const state = replay(log, d20Ruleset);
  const rolls = tableRollResults(log, event.seq - 1, context.sessionId, d20Canon(state, log, context.sessionId, campaign));
  assert.equal(rolls.length, 1);
  assert.match(rolls[0].text, /^Lena · Salvación contra la muerte: 1d20: \d+ vs CD 10 → (éxito|fallo) \([01]\/3 éxitos, [01]\/3 fallos\)$/);
});

test("a recorded heal shows applied HP and the target's resulting total", () => {
  const { log, actors, record } = fight();
  const lena = actors.lena;
  assert.equal(lena.actorKind, "character");
  const event = record({ type: "resolve_rule", action: "use_item", args: {
    actor: { ...lena.sheet, hp: lena.sheet.maxHp - 1 },
    itemId: "pocion_vida",
  } });
  const state = replay(log, d20Ruleset);
  const rolls = tableRollResults(log, event.seq - 1, context.sessionId, d20Canon(state, log, context.sessionId, campaign));
  assert.equal(rolls.length, 1);
  assert.match(rolls[0].text, /^Lena · Poción de vida sobre Lena: 2d4: .* → \+1 PV → 10\/10 PV$/);
});
