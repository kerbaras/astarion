import { parseAdventurePackage } from "@astarion/package-schema";
import { validateActionCommand } from "./action-legality.js";
export { hasFeatureReach, isCheckSuccessTransition, ReachAssistIncapacitatedTargetError } from "./action-legality.js";
import { bossTactic } from "./boss-tactics.js";
import { DEFAULT_CHECK_OPTIONS } from "./check-options.js";
import type { CheckOptions } from "./check-options.js";
import { proposeDirector } from "./director.js";
import { commandSchema, eventSchemaV1, eventSchemaV3, worldGeneratedSchema } from "./events.js";
import type { CanonEvent, Command, EventContext, RuleRequest, RunStarted } from "./events.js";
import { isFleeRule } from "./flee.js";
import { dueSceneTriggers, entityMove, proposedSceneChange, sceneTriggerEvent } from "./locations.js";
import { CURRENT_RUNTIME_VERSION, LEGACY_RUNTIME_VERSION, SCENE_RUNTIME_VERSION, hashCampaignPackage } from "./package-pin.js";
import { createLocation, drawTable } from "./projections.js";
import type { Projection } from "./projections.js";
import { reducerFor, replay } from "./replay.js";
import { draw } from "./rng.js";
import { resolveRule } from "./rolls.js";
import type { Ruleset } from "./ruleset.js";
import { bodyLoot, npcPurse, resolveNpcDialogue } from "./scenes.js";
import { bindStakesCheck, STAKES_CHECK, stakesRuleset } from "./stakes-checks.js";
import { rulesetFor } from "./system-registry.js";
import { nextTurn } from "./turns.js";
import { owedTableEvent, proposeTableRoll, requestedTable } from "./tables.js";
import { generateWorld } from "./world-generation.js";

export { acceptAnswer, formatRoll, rngDice, rollModifier } from "./dice.js";
export { agentEffectSchema, createLocationSchema, sceneEditCommandSchema, spawnSchema, SPAWN_PRICE_BANDS, subscriptionSchema } from "./events.js";
export type { SceneEditCommand } from "./events.js";
export type { Dice, RollAnswer, RollRequest, RolledDice } from "./dice.js";
export type {
  CanonEvent, Command, CreateLocation, EntityMoveCause, Spawn, EventContext, LocationSceneCause, Navigation, NpcDialogueCommand, RuleRequest, SceneCommand, SceneEvent, WorldGenerated,
} from "./events.js";
export type { SourcedActArgs, SourcedStuntArgs } from "./action-legality.js";
export { ambushBudget } from "./ambush.js";
export type { AmbushBudget, AmbushHero } from "./ambush.js";
export { bossTactic } from "./boss-tactics.js";
export { dangerTier, spawnableMonsters, spawnBlocker, withPlannedContent } from "./spawn.js";
export { triggerProblem } from "./triggers.js";
export type { ActiveTrigger } from "./triggers.js";
export { availableAssets, shownAssets } from "./assets.js";
export type { ShownAsset } from "./assets.js";
export { FleeCarryOutOfRangeError } from "./flee.js";
export type { FleeOutcome } from "./flee.js";
export { DEFAULT_CHECK_OPTIONS, pinnedCheckOptions } from "./check-options.js";
export type { CheckOptions } from "./check-options.js";
export { inspirationBalance } from "./inspiration.js";
export type { DirectorCommand, DirectorEvent } from "./events.js";
export { projectDirector } from "./director.js";
export { isActionRecord, openAction } from "./projections.js";
export type { ActionRecord, Projection } from "./projections.js";
export type { RollRecord } from "./rolls.js";
export type { JsonValue, Ruleset, SystemContext, SystemSheet, SystemTable } from "./ruleset.js";
export { rulesetFor, systemRegistry } from "./system-registry.js";
export { joinCombat, leaveCombat, nextTurn, startCombat } from "./turns.js";
export type { Combat, TurnEntry } from "./turns.js";
export { openRoll } from "./rolls.js";
export { CURRENT_RUNTIME_VERSION, LEGACY_RUNTIME_VERSION, SCENE_RUNTIME_VERSION, resolvePinnedCampaign } from "./package-pin.js";
export { reducerRegistry, replay } from "./replay.js";
export {
  applyEntityMove, applyLocationSceneChange, arrivalSceneId, conditionHolds, createAtlas, dueSceneTriggers, locationExits, sceneLocation,
  navigationExitOpen, navigationPathOpen, sessionsAtLocation,
} from "./locations.js";
export { navigationSchema } from "./events.js";
export type { Atlas, EntityState, LocationExit, LocationState } from "./locations.js";
export {
  MINUTES_PER_DAY, activeEffects, heardEntries, partyPlace, tableInScope, tablesInScope,
} from "./tables.js";
export type { ActiveEffect, EffectTargetRef, OwedTableWork, TableBook, TableRoll } from "./tables.js";
export { DEFEATED_DISPOSITION, bodyLoot, clueProp, dealStruck, defeatedNpcInScene, effectiveNpcWant, escortedNpcs, npcInScene, npcPurse, objectiveOutcome, openEnding, presentHeroes, projectScene, resolveNpcDialogue, routeBlocker, sceneResolutionRoute } from "./scenes.js";
export { ClueAlreadyKnownError, StakesCheckAlreadySucceededError, StakesCheckClueAlreadyKnownError, stakesCheckBlocker } from "./stakes-checks.js";
export type { StakesCheckOutcome } from "./stakes-checks.js";

/** The command that continues the action waiting on `rollId` once that roll is answered. */
export function resumeRule(state: Projection, rollId: string): Extract<Command, { type: "resolve_rule" }> {
  const roll = state.rolls.get(rollId);
  if (roll?.status !== "answered") throw new Error(`Roll ${rollId} is not answered`);
  const { revision: _, ...pending } = roll.pending;
  return { type: "resolve_rule", ...pending, rolls: [...(pending.rolls ?? []), rollId] };
}

export type RunSelection = { topologyId?: string; checks?: Partial<CheckOptions> };

export function startRun(campaignInput: unknown, seed: number, context: EventContext, selection?: RunSelection): CanonEvent[] {
  const campaign = (() => {
    try {
      return parseAdventurePackage(campaignInput);
    } catch (error) {
      if (typeof campaignInput !== "object" || campaignInput === null
        || !("schemaVersion" in campaignInput) || campaignInput.schemaVersion !== 2) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot generate adventure kit for seed ${seed}: ${detail}`, { cause: error });
    }
  })();
  const registered = rulesetFor(campaign.ruleset);
  const pin = { packageHash: hashCampaignPackage(campaign), campaignPackage: campaign };
  const envelope = { ...context, seq: 1, rng: [], type: "run_started" as const };
  const setup = {
    eventVersion: 1 as const, rngAlgorithm: "splitmix64-indexed-v1" as const, seed, campaignId: campaign.id,
    ruleset: campaign.ruleset, ...pin,
  };
  if (campaign.schemaVersion === 2) {
    const topologyId = selection?.topologyId;
    const generated = generateWorld(campaign.kit, seed, topologyId);
    return [eventSchemaV3.parse({
      ...envelope, payload: {
        ...setup, runtimeVersion: CURRENT_RUNTIME_VERSION, ...(topologyId !== undefined && { topologyId }),
        checkOptions: { ...(registered?.system?.defaultChecks ?? DEFAULT_CHECK_OPTIONS), ...selection?.checks },
        locations: [], slots: [], travel: [], tables: [], npcs: [], factions: [], consequences: [],
      },
    }), worldGeneratedSchema.parse({ ...context, seq: 2, type: "world_generated", ...generated })];
  }
  if (selection?.topologyId !== undefined) throw new Error("Legacy campaigns do not use topologies");
  if (selection?.checks) throw new Error("Legacy campaigns do not pin check options");
  const run: RunStarted = {
    ...envelope,
    payload: {
      ...setup, runtimeVersion: LEGACY_RUNTIME_VERSION,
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
  return proposeOnto(log, input, context, ruleset).event;
}

/**
 * The events a canon log appends for one command: the command's own event, then what the engine owes for it (table
 * rolls it triggered and their effects and moves, expired effects) and the scene switches of every kit trigger it made
 * due, each stamped by the engine and replay-checked.
 */
export function commit(
  log: readonly unknown[], input: Command, context: EventContext, ruleset?: Ruleset,
): CanonEvent[] {
  const { state, reducer, event, selected } = proposeOnto(log, input, context, ruleset);
  const events = [event];
  const engine = { sessionId: context.sessionId, actor: ENGINE_ACTOR };
  const followUp = () => {
    const owed = owedTableEvent(state, engine);
    if (owed) return owed;
    const [trigger] = dueSceneTriggers(state);
    return trigger && sceneTriggerEvent(state, trigger, engine);
  };
  for (let next = followUp(); next; next = followUp()) {
    const followed = reducer.parse(next);
    if (followed.type === "run_started") throw new Error("An engine follow-up cannot start a run");
    reducer.apply(state, followed, selected);
    events.push(followed);
  }
  return events;
}

/** Actor stamped on events the engine commits on its own, such as kit scene triggers. */
export const ENGINE_ACTOR = "engine";

function proposeOnto(log: readonly unknown[], input: Command, context: EventContext, ruleset?: Ruleset) {
  const state = replay(log, ruleset);
  const selected = rulesetFor(state.run.ruleset, ruleset);
  const version = state.run.runtimeVersion ?? LEGACY_RUNTIME_VERSION;
  if (version !== LEGACY_RUNTIME_VERSION && version !== SCENE_RUNTIME_VERSION && version !== CURRENT_RUNTIME_VERSION) {
    throw new Error("This engine runtime is available for replay only");
  }
  const reducer = reducerFor(log[0]);
  const command = commandSchema.parse(input);
  validateActionCommand(state, command, context.sessionId, selected?.system !== undefined);
  const { type, ...payload } = command;
  const envelope = { ...context, seq: state.seq + 1, rng: [] };
  const resolve = (rule: RuleRequest) => {
    if (selected?.system && rule.action === STAKES_CHECK) throw new Error("This ruleset does not use d20 authored checks");
    const verifier = rule.action === STAKES_CHECK ? stakesRuleset(state, rule, envelope) : selected;
    const resolution = resolveRule(state, verifier, rule, context.sessionId);
    if (resolution.kind === "roll_needed") {
      return {
        ...envelope, type: "roll_requested",
        payload: { rollId: `roll-${envelope.seq}`, request: resolution.request, pending: rule },
      };
    }
    const outcome = resolution.outcome;
    const retreated = isFleeRule(state, rule.action) && outcome !== null && typeof outcome === "object"
      && "retreated" in outcome && outcome.retreated === true;
    return { ...envelope, type: retreated ? "combat_fled" : "rule_resolved", payload: { ...rule, outcome }, rng: resolution.rng };
  };
  const candidate = (() => {
    switch (type) {
      case "complete_exploration_turn":
      case "set_pressure_paused":
      case "decline_spotlight":
        return proposeDirector(state, command, context);
      case "change_location_scene": return {
        ...envelope, type: "location_scene_changed",
        payload: proposedSceneChange(state, command.locationId, command.sceneId, command.reason),
      };
      case "create_scene": return { ...envelope, type: "scene_created", payload };
      case "revise_scene": return { ...envelope, type: "scene_revised", payload };
      case "spawn": return { ...envelope, type: "content_spawned", payload };
      case "create_location": return { ...envelope, type: "location_created", payload };
      case "subscribe": return { ...envelope, type: "trigger_subscribed", payload };
      case "close_beat": return { ...envelope, type: "beat_closed", payload: { beat: (state.sceneWorld?.triggers.beat ?? 0) + 1 } };
      case "move_entity": return {
        ...envelope, type: "entity_moved",
        payload: entityMove(state, command.entityId, command.locationId, {
          kind: "proposal", reason: command.reason, ...(command.navigation && { navigation: command.navigation }),
        }),
      };
      case "roll_kit_table": {
        const { tableId, occasion, actorId, reason } = command;
        if (Boolean(tableId) === Boolean(occasion)) throw new Error("Roll a table by tableId or by occasion, not both");
        if (actorId && !state.party.has(actorId)) throw new Error(`Unknown hero: ${actorId}`);
        const table = requestedTable(state, context.sessionId, command);
        const own = tableId && table.triggers?.find(({ on }) => on !== "gather_rumors");
        if (own) throw new Error(`Table ${tableId} rolls itself on ${own.on}; the engine rolls it when that happens`);
        return proposeTableRoll(state, { ...context, seq: envelope.seq }, table, { kind: "request", reason, ...(occasion && { occasion }) }, actorId);
      }
      case "reveal_table_result": return { ...envelope, type: "table_result_revealed", payload };
      case "show_asset": return { ...envelope, type: "asset_shown", payload };
      case "apply_invented_effect": return {
        ...envelope, type: "effect_applied", payload: { rollSeq: command.rollSeq, source: "invention", effect: command.effect },
      };
      case "apply_effect": return { ...envelope, type: "effect_applied", payload: { source: "agent", effect: payload } };
      case "end_effect": return {
        ...envelope, type: "effect_ended", payload: { effectId: command.effectId, cause: { kind: "proposal", reason: command.reason } },
      };
      case "pass_time": return { ...envelope, type: "time_passed", payload };
      case "move_party": return { ...envelope, type: "party_moved", payload };
      case "kill_npc": return { ...envelope, type: "npc_killed", payload };
      case "bring_npc_to_party": return { ...envelope, type: "npc_arrived", payload };
      case "record_stalled_exploration": return { ...envelope, type: "exploration_stalled", payload };
      case "set_sheet": return { ...envelope, type: "sheet_set", payload };
      case "set_inventory": return { ...envelope, type: "inventory_set", payload };
      case "grant_xp": return { ...envelope, type: "xp_granted", payload };
      case "set_quest": return { ...envelope, type: "quest_set", payload };
      case "set_scene": return { ...envelope, type: "scene_set", payload };
      case "enter_scene": return { ...envelope, type: "scene_entered", payload };
      case "exit_scene": return { ...envelope, type: "scene_exited", payload };
      case "transition_feature": return { ...envelope, type: "feature_transitioned", payload };
      case "stunt": return { ...envelope, type: "feature_transitioned", payload: {
        sceneId: command.sceneId, cause: command.cause, featureId: command.source.id,
        transitionId: command.transitionId, actorId: command.actorId,
      } };
      case "move_local": return { ...envelope, type: "local_moved", payload };
      case "travel": return { ...envelope, type: "scene_traveled", payload };
      case "reveal_clue": return { ...envelope, type: "clue_revealed", payload };
      case "handoff_clue": return { ...envelope, type: "clue_handed_off", payload };
      case "loot_body": {
        const loot = state.sceneWorld ? bodyLoot(state.sceneWorld, context.sessionId, command.sceneId, command.npcId) : [];
        if (!loot.length) throw new Error(`Body ${command.npcId} has no loot to take`);
        return { ...envelope, type: "body_looted", payload: { ...payload, loot } };
      }
      case "steal_from_npc": {
        const loot = state.sceneWorld ? npcPurse(state.sceneWorld, context.sessionId, command.sceneId, command.npcId, command.itemId) : [];
        if (!loot.length) {
          throw new Error(command.itemId ? `NPC ${command.npcId} does not carry ${command.itemId}` : `NPC ${command.npcId} carries nothing to take`);
        }
        return { ...envelope, type: "npc_robbed", payload: { ...payload, loot } };
      }
      case "buy_ware": {
        const ware = state.sceneWorld?.npcs.get(command.npcId)?.wares?.find(({ id }) => id === command.wareId);
        if (!ware) throw new Error(`NPC ${command.npcId} does not sell ${command.wareId}`);
        return { ...envelope, type: "ware_bought", payload: { ...payload, price: ware.price } };
      }
      case "change_npc_disposition": return { ...envelope, type: "npc_disposition_changed", payload };
      case "record_npc_utterance": return { ...envelope, type: "npc_utterance", payload };
      case "record_npc_promise": return { ...envelope, type: "npc_promised", payload };
      case "npc_dialogue": {
        const { type: _, ...dialogue } = command;
        const ceasefire = dialogue.response.kind === "deal" && state.sessions.get(context.sessionId)?.combat?.order
          .some(({ id, active }) => id === dialogue.npcId && active);
        return {
          ...envelope, type: "npc_utterance",
          payload: { ...dialogue, ...resolveNpcDialogue(state, context.sessionId, dialogue), ...(ceasefire && { ceasefire: true }) },
        };
      }
      case "advance_clock": return { ...envelope, type: "clock_advanced", payload };
      case "use_boss_tactic": {
        const tactic = bossTactic(state, context.sessionId, command.actorId);
        if (!tactic) throw new Error("No boss tactic is available now");
        return { ...envelope, type: "boss_tactic_used", payload: tactic };
      }
      case "declare_check_help": return { ...envelope, type: "check_help_declared", payload };
      case "resolve_stakes_check": {
        if (selected?.system) throw new Error("This ruleset does not use d20 authored checks");
        return resolve(bindStakesCheck(state, command, context));
      }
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
        if (request.action === STAKES_CHECK && !request.rolls?.length) {
          throw new Error("Start an authored check with resolve_stakes_check");
        }
        if (!selected?.system && version >= SCENE_RUNTIME_VERSION && request.action === "check" && !request.rolls?.length) {
          throw new Error("Adventure kits require an authored check");
        }
        const revision = request.rolls?.length ? state.rolls.get(request.rolls[0])?.pending.revision
          : selected?.revisionFor?.(request.action);
        const rule = { ...request, ...(revision !== undefined && { revision }) };
        return resolve(rule);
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
      case "accept_action": return { ...envelope, type: "action_accepted", payload };
      case "resolve_action": return { ...envelope, type: "action_resolved", payload };
      case "reject_action": return { ...envelope, type: "action_rejected", payload };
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
  reducer.apply(state, event, selected);
  return { state, reducer, event, selected };
}
