import { parseCampaignPackage } from "@astarion/package-schema";
import { commandSchema, eventSchemaV1 } from "./events.js";
import type { CanonEvent, Command, EventContext, RunStarted } from "./events.js";
import { CURRENT_RUNTIME_VERSION, hashCampaignPackage } from "./package-pin.js";
import { createLocation, drawTable } from "./projections.js";
import type { Projection } from "./projections.js";
import { reducerFor, replay } from "./replay.js";
import { draw } from "./rng.js";
import { resolveRule } from "./rolls.js";
import type { Ruleset } from "./ruleset.js";
import { nextTurn } from "./turns.js";

export { acceptAnswer, formatRoll, rngDice, rollModifier } from "./dice.js";
export type { Dice, RollAnswer, RollRequest, RolledDice } from "./dice.js";
export type { CanonEvent, Command, EventContext, RuleRequest } from "./events.js";
export type { Projection } from "./projections.js";
export type { RollRecord } from "./rolls.js";
export type { JsonValue, Ruleset } from "./ruleset.js";
export { joinCombat, leaveCombat, nextTurn, startCombat } from "./turns.js";
export type { Combat, TurnEntry } from "./turns.js";
export { openRoll } from "./rolls.js";
export { CURRENT_RUNTIME_VERSION, resolvePinnedCampaign } from "./package-pin.js";
export { reducerRegistry, replay } from "./replay.js";

/** The command that continues the action waiting on `rollId` once that roll is answered. */
export function resumeRule(state: Projection, rollId: string): Extract<Command, { type: "resolve_rule" }> {
  const roll = state.rolls.get(rollId);
  if (roll?.status !== "answered") throw new Error(`Roll ${rollId} is not answered`);
  const { revision: _, ...pending } = roll.pending;
  return { type: "resolve_rule", ...pending, rolls: [...(pending.rolls ?? []), rollId] };
}

export function startRun(campaignInput: unknown, seed: number, context: EventContext): CanonEvent[] {
  const campaign = parseCampaignPackage(campaignInput);
  const run: RunStarted = {
    ...context, seq: 1, rng: [],
    type: "run_started",
    payload: {
      eventVersion: 1, rngAlgorithm: "splitmix64-indexed-v1", seed, campaignId: campaign.id, ruleset: campaign.ruleset,
      runtimeVersion: CURRENT_RUNTIME_VERSION, packageHash: hashCampaignPackage(campaign), campaignPackage: campaign,
      locations: campaign.world.locations, slots: campaign.world.slots, travel: campaign.world.travel,
      tables: campaign.tables, npcs: campaign.npcs, factions: campaign.factions, consequences: campaign.consequences,
    },
  };
  const events: CanonEvent[] = [eventSchemaV1.parse(run)];
  for (const [index, slot] of run.payload.slots.entries()) {
    const { rng, location } = createLocation(run.payload, slot, index);
    events.push(eventSchemaV1.parse({
      ...context, seq: index + 2, type: "location_instantiated", payload: location, rng: [rng],
    }));
  }
  return events;
}

export function propose(
  log: readonly unknown[], input: Command, context: EventContext, ruleset?: Ruleset,
): CanonEvent {
  const state = replay(log, ruleset);
  if ((state.run.runtimeVersion ?? 1) !== CURRENT_RUNTIME_VERSION) {
    throw new Error("This engine runtime is available for replay only");
  }
  const reducer = reducerFor(log[0]);
  const command = commandSchema.parse(input);
  const { type, ...payload } = command;
  const envelope = { ...context, seq: state.seq + 1, rng: [] };
  const candidate = (() => {
    switch (type) {
      case "move_party": return { ...envelope, type: "party_moved", payload };
      case "kill_npc": return { ...envelope, type: "npc_killed", payload };
      case "bring_npc_to_party": return { ...envelope, type: "npc_arrived", payload };
      case "record_stalled_exploration": return { ...envelope, type: "exploration_stalled", payload };
      case "set_sheet": return { ...envelope, type: "sheet_set", payload };
      case "set_inventory": return { ...envelope, type: "inventory_set", payload };
      case "grant_xp": return { ...envelope, type: "xp_granted", payload };
      case "set_quest": return { ...envelope, type: "quest_set", payload };
      case "set_scene": return { ...envelope, type: "scene_set", payload };
      case "start_combat": return { ...envelope, type: "combat_started", payload };
      case "next_turn": {
        const combat = state.sessions.get(context.sessionId)?.combat;
        if (!combat) throw new Error("No combat in progress");
        return { ...envelope, type: "turn_started", payload: nextTurn(combat) };
      }
      case "join_combat": return { ...envelope, type: "combatant_joined", payload };
      case "leave_combat": return { ...envelope, type: "combatant_left", payload };
      case "end_combat": return { ...envelope, type: "combat_ended", payload };
      case "declare_fact": return { ...envelope, type: "fact_declared", payload };
      case "resolve_rule": {
        const { type: _, ...request } = command;
        const revision = request.rolls?.length ? state.rolls.get(request.rolls[0])?.pending.revision
          : ruleset?.revisionFor?.(request.action);
        const rule = { ...request, ...(revision !== undefined && { revision }) };
        const resolution = resolveRule(state, ruleset, rule);
        if (resolution.kind === "roll_needed") {
          return {
            ...envelope, type: "roll_requested",
            payload: { rollId: `roll-${envelope.seq}`, request: resolution.request, pending: rule },
          };
        }
        return { ...envelope, type: "rule_resolved", payload: { ...rule, outcome: resolution.outcome }, rng: resolution.rng };
      }
      case "answer_roll": {
        const { rollId, answer } = command;
        const roll = state.rolls.get(rollId);
        if (roll?.status !== "pending") throw new Error(`Roll ${rollId} is not waiting for an answer`);
        if (answer) return { ...envelope, type: "roll_answered", payload: { rollId, by: "player", answer } };
        const rng = Array.from({ length: roll.request.count },
          (_, i) => draw(state.run.seed, state.nextDrawIndex + i, roll.request.sides));
        return {
          ...envelope, type: "roll_answered", rng,
          payload: { rollId, by: "engine", answer: { faces: rng.map(({ value }) => value) } },
        };
      }
      case "cancel_roll": return { ...envelope, type: "roll_cancelled", payload };
      case "roll_dice": {
        const { count, sides } = command;
        const rng = Array.from({ length: count }, (_, i) => draw(state.run.seed, state.nextDrawIndex + i, sides));
        return { ...envelope, type: "dice_rolled", payload, rng };
      }
      case "roll_table": {
        const { tableId } = command;
        const { rng, entryIndex } = drawTable(state.run, tableId, state.nextDrawIndex);
        return { ...envelope, type: "table_rolled", payload: { tableId, entryIndex }, rng: [rng] };
      }
    }
  })();
  const event = reducer.parse(candidate);
  if (event.type === "run_started") throw new Error("A command cannot start a run");
  reducer.apply(state, event, ruleset);
  return event;
}
