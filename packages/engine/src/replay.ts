import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { applyActionEvent, usesActionPolicy } from "./action-legality.js";
import { applyAssetShown, revealDefaultAssets } from "./assets.js";
import { applyBossTactic } from "./boss-tactics.js";
import { applyDirectorEvent, projectDirector } from "./director.js";
import { eventSchemaV1, eventSchemaV2, eventSchemaV3 } from "./events.js";
import type { CanonEvent, RunStarted, WorldGenerated } from "./events.js";
import { applyEscapeCombat, applyFlee, isFleeRule } from "./flee.js";
import { CURRENT_RUNTIME_VERSION, SCENE_RUNTIME_VERSION, verifyPackagePin } from "./package-pin.js";
import { applyEntityMove, applyLocationSceneChange } from "./locations.js";
import { applyLocationCreated, applySceneCreated, applySceneRevised } from "./scene-authoring.js";
import { applyContentSpawned } from "./spawn.js";
import { applyEventV1, initialStateV1 } from "./projections.js";
import type { Projection } from "./projections.js";
import type { Ruleset } from "./ruleset.js";
import { d20Ruleset } from "./rulesets/d20/index.js";
import { applySceneEvent, initialStateV2 } from "./scenes.js";
import {
  acceptTableMove, applyEffect, applyEffectEnd, applyTableReveal, applyTableRoll, applyTimePassed, guardOwedTableWork,
  oweTriggeredRolls, partyPlace,
} from "./tables.js";
import { applyStakesOutcome, authorizeStakesRoll, declareCheckHelp, STAKES_CHECK, stakesRuleset } from "./stakes-checks.js";
import { rulesetFor, systemRegistry } from "./system-registry.js";
import { applyGeneratedWorld } from "./world-generation.js";
import { applyBeatClosed, applyNpcAmbushed, applyTriggerFired, applyTriggerSubscribed, oweReactions, reactionDepth } from "./triggers.js";

type CanonReducer = {
  parse: (input: unknown) => CanonEvent;
  initialize: (event: RunStarted) => Projection;
  apply: (state: Projection, event: Exclude<CanonEvent, RunStarted>, ruleset?: Ruleset) => void;
  rulesets: ReadonlyMap<string, Ruleset>;
};

type KitEvent = Exclude<CanonEvent, RunStarted | WorldGenerated>;

/** Applies a kit event, then owes the table rolls it triggers; until those are committed nothing else may be. */
function applyKitEvent(state: Projection, event: KitEvent, ruleset?: Ruleset) {
  guardOwedTableWork(state, event);
  const depth = reactionDepth(state);
  const locationBefore = partyPlace(state, event.sessionId).locationId;
  const sceneBefore = state.sessions.get(event.sessionId)?.sceneId;
  applyKitEventOnly(state, event, ruleset);
  if (sceneBefore !== state.sessions.get(event.sessionId)?.sceneId) revealDefaultAssets(state, event.sessionId, event.seq);
  oweTriggeredRolls(state, event, locationBefore, ruleset);
  oweReactions(state, event, depth, { locationId: locationBefore, sceneId: sceneBefore });
}

function applyKitEventOnly(state: Projection, event: KitEvent, ruleset?: Ruleset) {
  switch (event.type) {
    case "scene_entered":
    case "scene_exited":
    case "local_moved":
    case "scene_traveled":
    case "feature_transitioned":
    case "clue_revealed":
    case "clue_handed_off":
    case "body_looted":
    case "npc_robbed":
    case "ware_bought":
    case "npc_disposition_changed":
    case "npc_utterance":
    case "npc_promised":
    case "clock_advanced":
      return applySceneEvent(state, event);
    case "boss_tactic_used":
      return applyBossTactic(state, event);
    case "location_scene_changed":
      return applyLocationSceneChange(state, event);
    case "scene_created":
      return applySceneCreated(state, event);
    case "scene_revised":
      return applySceneRevised(state, event);
    case "content_spawned":
      return applyContentSpawned(state, event);
    case "location_created":
      return applyLocationCreated(state, event);
    case "trigger_subscribed":
      return applyTriggerSubscribed(state, event);
    case "beat_closed":
      return applyBeatClosed(state, event);
    case "trigger_fired":
      return applyTriggerFired(state, event);
    case "npc_ambushed":
      return applyNpcAmbushed(state, event);
    case "entity_moved":
      acceptTableMove(state, event);
      return applyEntityMove(state, event);
    case "kit_table_rolled":
      return applyTableRoll(state, event);
    case "table_result_revealed":
      return applyTableReveal(state, event);
    case "asset_shown":
      return applyAssetShown(state, event);
    case "effect_applied":
      return applyEffect(state, event);
    case "effect_ended":
      return applyEffectEnd(state, event);
    case "time_passed":
      return applyTimePassed(state, event);
    case "exploration_turn_completed":
    case "pressure_pause_set":
    case "spotlight_declined":
      return applyDirectorEvent(state, event);
    case "quest_set": {
      const sceneId = state.sessions.get(event.sessionId)?.sceneId;
      const scene = sceneId ? state.sceneWorld?.scenes.get(sceneId) : undefined;
      const previous = state.world.quests.get(event.payload.questId);
      applyEventV1(state, event, ruleset);
      applyEscapeCombat(state, event);
      if (scene && !isDeepStrictEqual(previous, event.payload.flag)) scene.progressSeq = event.seq;
      return;
    }
    case "check_help_declared":
      if (ruleset?.system) throw new Error("This ruleset does not use d20 authored checks");
      return declareCheckHelp(state, event);
    case "roll_requested":
      if (ruleset?.system && event.payload.pending.action === STAKES_CHECK) {
        throw new Error("This ruleset does not use d20 authored checks");
      }
      return applyEventV1(state, event, event.payload.pending.action === STAKES_CHECK
        ? stakesRuleset(state, event.payload.pending, event)
        : ruleset ?? (isFleeRule(state, event.payload.pending.action) || usesActionPolicy(event.payload.pending) ? d20Ruleset : undefined));
    case "combat_fled":
    case "rule_resolved":
      if (event.type === "rule_resolved" && event.payload.action === STAKES_CHECK) {
        if (ruleset?.system) throw new Error("This ruleset does not use d20 authored checks");
        applyEventV1(state, event, stakesRuleset(state, event.payload, event));
        return applyStakesOutcome(state, event);
      }
      if (isFleeRule(state, event.payload.action)) {
        applyEventV1(state, event, ruleset ?? d20Ruleset);
        return applyFlee(state, event);
      }
      if (event.type === "combat_fled") throw new Error("Huir requires an adventure kit using d20");
      break;
    case "roll_answered":
    case "roll_cancelled":
      authorizeStakesRoll(state, event);
      return applyEventV1(state, event, ruleset);
    case "scene_set":
      throw new Error("Adventure kits require authored scene entry and exit");
  }
  applyEventV1(state, event, ruleset ?? (event.type === "rule_resolved" && usesActionPolicy(event.payload) ? d20Ruleset : undefined));
  applyEscapeCombat(state, event);
  if (!ruleset?.system) applyActionEvent(state, event);
  if (event.type === "combat_started") {
    const director = projectDirector(state, event.sessionId);
    if (director) delete director.invitation;
  }
}

export const reducerRegistry: ReadonlyMap<number, CanonReducer> = new Map<number, CanonReducer>([
  [1, {
    parse: (input) => eventSchemaV1.parse(input),
    initialize: initialStateV1,
    apply: (state, event, ruleset) => {
      if (event.type === "world_generated") throw new Error("Runtime 1 does not support generated worlds");
      applyEventV1(state, event, ruleset);
    },
    rulesets: systemRegistry,
  }],
  [SCENE_RUNTIME_VERSION, {
    parse: (input) => eventSchemaV2.parse(input),
    initialize: (event) => {
      if (event.payload.runtimeVersion !== SCENE_RUNTIME_VERSION) throw new Error("Expected a runtime 2 run header");
      return initialStateV2({ ...event, payload: event.payload });
    },
    apply: (state, event, ruleset) => {
      if (event.type === "world_generated") throw new Error("Runtime 2 does not support generated worlds");
      applyKitEvent(state, event, ruleset);
    },
    rulesets: systemRegistry,
  }],
  [CURRENT_RUNTIME_VERSION, {
    parse: (input) => eventSchemaV3.parse(input),
    initialize: initialStateV1,
    apply: (state, event, ruleset) => {
      if (event.type === "world_generated") {
        if (event.seq !== 2) throw new Error("world_generated must be the second event");
        return applyGeneratedWorld(state, event);
      }
      if (!state.generatedWorld) throw new Error("Canon log is missing world_generated");
      applyKitEvent(state, event, ruleset);
    },
    rulesets: systemRegistry,
  }],
]);

const runHeaderSchema = z.object({
  type: z.literal("run_started"),
  payload: z.object({ runtimeVersion: z.int().positive().optional() }),
});

export function reducerFor(header: unknown): CanonReducer {
  const run = runHeaderSchema.safeParse(header);
  if (!run.success) throw new Error("Canon must start with an unrolled run_started event at sequence 1");
  const version = run.data.payload.runtimeVersion ?? 1;
  const reducer = reducerRegistry.get(version);
  if (!reducer) throw new Error(`Unsupported engine runtime version: ${version}`);
  return reducer;
}

export function replay(log: readonly unknown[], ruleset?: Ruleset | "pinned"): Projection {
  const reducer = reducerFor(log[0]);
  const first = reducer.parse(log[0]);
  if (first.type !== "run_started" || first.seq !== 1 || first.rng.length !== 0) {
    throw new Error("Canon must start with an unrolled run_started event at sequence 1");
  }
  verifyPackagePin(first.payload);
  const state = reducer.initialize(first);
  const registered = rulesetFor(first.payload.ruleset, ruleset);
  const verifier = ruleset !== undefined || registered?.system ? registered : undefined;
  for (let i = 1; i < log.length; i++) {
    const event = reducer.parse(log[i]);
    if (event.type === "run_started" || event.seq !== state.seq + 1) {
      throw new Error(`Unexpected event or sequence: ${event.type} at ${event.seq}`);
    }
    reducer.apply(state, event, verifier);
  }
  if (state.nextSlotIndex !== state.run.slots.length) {
    throw new Error("Canon log is missing procedural locations");
  }
  if (state.run.runtimeVersion === CURRENT_RUNTIME_VERSION && !state.generatedWorld) {
    throw new Error("Canon log is missing world_generated");
  }
  return state;
}
