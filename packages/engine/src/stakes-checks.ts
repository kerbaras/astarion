import { isDeepStrictEqual } from "node:util";
import { idSchema } from "@astarion/package-schema";
import type { StakesCheckDefinition } from "@astarion/package-schema";
import { z } from "zod";
import { consumeFeatureReach, hasFeatureReach } from "./action-legality.js";
import { pinnedCheckOptions } from "./check-options.js";
import type { Command, EventContext, EventV2, RuleRequest, SceneEvent } from "./events.js";
import { earnsInspiration, grantInspiration } from "./inspiration.js";
import type { Projection } from "./projections.js";
import { resolveRule } from "./rolls.js";
import type { Ruleset } from "./ruleset.js";
import { resolveCheck } from "./rulesets/d20/checks.js";
import type { CheckOutcome } from "./rulesets/d20/checks.js";
import { D20_RULESET_ID, D20_RULESET_VERSION } from "./rulesets/d20/constants.js";
import { characterSheetSchema, checkProposalSchema } from "./rulesets/d20/schemas.js";
import { applySceneEvent, npcInScene } from "./scenes.js";
import type { SceneWorld } from "./scenes.js";

export const STAKES_CHECK = "stakes_check";
export class ClueAlreadyKnownError extends Error {}

const bindingSchema = z.strictObject({
  playerId: idSchema, checkId: idSchema, sceneId: idSchema, sessionId: idSchema,
  visitSeq: z.int().positive(), targetState: z.string(), helpSeq: z.int().positive().optional(),
  helpSeqs: z.array(z.int().positive()).min(2).optional(),
});
type Binding = z.infer<typeof bindingSchema>;
type Edge = StakesCheckDefinition["success"][number];
type Scope = EventContext & { seq: number };
export type StakesCheckOutcome = Omit<CheckOutcome, "kind"> & {
  kind: "stakes_check_resolved";
  checkId: string;
  target: StakesCheckDefinition["target"];
  reason: string;
  participants: string[];
  effects: Edge[];
  complicationIds: string[];
  targetStateAfter: string;
  inspirationGranted?: boolean;
};

export class StakesCheckAlreadySucceededError extends Error {
  constructor(readonly playerId: string) {
    super("Cannot retry a check that already succeeded");
  }
}

export class StakesCheckClueAlreadyKnownError extends ClueAlreadyKnownError {
  constructor(clueId: string, readonly discovery: { method: string; sourceId: string }) {
    super(`Clue ${clueId} is already known to all participants`);
  }
}

export function reservedStakesClocks(state: Projection, sceneId: string): Set<string> {
  const reserved = new Set<string>();
  for (const roll of state.rolls.values()) {
    if (roll.pending.action !== STAKES_CHECK || (roll.status !== "pending" && roll.status !== "answered")) continue;
    const binding = bindingSchema.parse(roll.pending.args);
    if (binding.sceneId !== sceneId) continue;
    const current = findSceneCheck(state, binding.sessionId, binding.checkId);
    if (!current || !matchesCheckBinding(binding, binding.sessionId, current)) continue;
    const check = current.definition;
    if (check.target.type === "clock") reserved.add(check.target.clockId);
    for (const edge of [...check.success, ...check.failure, ...check.natural20, ...check.natural1]) {
      if (edge.type === "clock") reserved.add(edge.clockId);
    }
  }
  return reserved;
}

function findSceneCheck(state: Projection, sessionId: string, checkId: string) {
  const world = state.sceneWorld;
  const session = state.sessions.get(sessionId);
  const sceneId = session?.sceneId;
  const scene = sceneId ? world?.scenes.get(sceneId) : undefined;
  const visit = world?.visits.get(sessionId)?.at(-1);
  const definition = scene?.definition.checks?.find(({ id }) => id === checkId);
  if (!world || !definition || !sceneId || !visit) return;
  if (!scene) return;
  if (definition.target.type === "npc" && !npcInScene(world, sessionId, sceneId, definition.target.npcId)) return;
  return { world, scene, definition, sceneId, visitSeq: visit.entered.seq, inCombat: Boolean(session?.combat) };
}

function sceneCheck(state: Projection, sessionId: string, checkId: string) {
  const current = findSceneCheck(state, sessionId, checkId);
  if (!current) throw new Error(`No authored check ${checkId} in the active scene`);
  if (current.inCombat) throw new Error("Authored scene checks require exploration, not an active combat");
  return current;
}

function matchesCheckBinding(binding: Binding, sessionId: string, current: ReturnType<typeof sceneCheck>) {
  return binding.sessionId === sessionId && binding.sceneId === current.sceneId && binding.visitSeq === current.visitSeq
    && binding.targetState === targetState(current.world, binding, current.definition.target);
}

function targetState(world: SceneWorld, binding: Pick<Binding, "sceneId" | "sessionId">,
  target: StakesCheckDefinition["target"]): string {
  const scene = world.scenes.get(binding.sceneId)!;
  switch (target.type) {
    case "feature": return scene.features.get(target.featureId)!.state;
    case "npc": return world.npcs.get(target.npcId)!.disposition;
    case "clock": return String(scene.clocks.get(target.clockId)!.progress);
    case "clue": return String(world.clues.get(target.clueId)!.discoveries.some((entry) =>
      entry.sceneId === binding.sceneId && entry.sessionId === binding.sessionId));
  }
}

function standingHero(state: Projection, id: string) {
  const sheet = characterSheetSchema.safeParse(state.party.get(id)?.sheet);
  return sheet.success && sheet.data.id === id && sheet.data.hp > 0 && !sheet.data.caido && !sheet.data.deathSaves.dead
    && !sheet.data.conditions.some(({ kind }) => kind === "aturdido") ? sheet.data : undefined;
}

function hasCheckReach(state: Projection, sessionId: string, heroId: string, { scene, definition }: ReturnType<typeof sceneCheck>) {
  if (definition.requiresReach && definition.target.type === "feature") {
    const { featureId } = definition.target;
    return hasFeatureReach(state, sessionId, heroId, featureId, scene.features.get(featureId)!.zone!);
  }
  return true;
}

function requireCheckReach(state: Projection, sessionId: string, heroId: string, current: ReturnType<typeof sceneCheck>) {
  if (!hasCheckReach(state, sessionId, heroId, current)) throw new Error("Feature is out of range");
}

function checkHelpers(state: Projection, current: ReturnType<typeof sceneCheck>, binding: Binding, sequences: number[]) {
  const helpers = sequences.map((seq) => {
    const help = current.world.checkHelp.get(seq);
    if (!help || help.sessionId !== binding.sessionId || help.visitSeq !== current.visitSeq
      || help.targetState !== binding.targetState || help.payload.checkId !== binding.checkId
      || help.payload.playerId !== binding.playerId || !standingHero(state, help.actor)) {
      throw new Error("No valid help declaration for this check");
    }
    return help.actor;
  });
  if (new Set(helpers).size !== helpers.length) throw new Error("A hero cannot help twice on the same check");
  return helpers;
}

export function declareCheckHelp(state: Projection, event: Extract<EventV2, { type: "check_help_declared" }>) {
  const { sessionId, actor, payload: { playerId, checkId, participation } } = event;
  const current = sceneCheck(state, sessionId, checkId);
  const { world, definition, sceneId, visitSeq } = current;
  if (event.rng.length !== 0 || !definition.help || participation !== definition.help
    || playerId === actor || !standingHero(state, actor) || !standingHero(state, playerId)) {
    throw new Error("Invalid help: a different eligible hero must declare the authored participation");
  }
  requireCheckReach(state, sessionId, actor, current);
  world.checkHelp.set(event.seq, {
    ...event, visitSeq, targetState: targetState(world, { sceneId, sessionId }, definition.target),
  });
  state.seq = event.seq;
}

export function bindStakesCheck(
  state: Projection, command: Extract<Command, { type: "resolve_stakes_check" }>, context: EventContext,
): RuleRequest {
  const { sessionId } = context;
  const { playerId, checkId, helpSeq, helpSeqs, manual, inspiration } = command;
  const current = sceneCheck(state, sessionId, checkId);
  const { world, definition, sceneId, visitSeq } = current;
  const binding = {
    sessionId, sceneId, visitSeq, playerId, checkId,
    targetState: targetState(world, { sceneId, sessionId }, definition.target),
  };
  if (helpSeq !== undefined && helpSeqs !== undefined) throw new Error("Conflicting help declarations");
  const sequences = helpSeqs ?? (helpSeq === undefined ? [] : [helpSeq]);
  const reachableHelp = definition.requiresReach && sequences.length
    ? checkHelpers(state, current, binding, sequences).flatMap((heroId, i) =>
        hasCheckReach(state, sessionId, heroId, current) ? [sequences[i]] : [])
    : sequences;
  return {
    action: STAKES_CHECK,
    args: {
      ...binding,
      ...(reachableHelp.length === 1 && { helpSeq: reachableHelp[0] }),
      ...(reachableHelp.length > 1 && { helpSeqs: reachableHelp }),
    },
    ...(manual && { manual: [playerId] }),
    ...(inspiration && { inspiration }),
  };
}

function applyEffects(
  state: Projection, binding: Binding, scope: Scope, participants: string[], effects: Edge[],
  satisfiedSideEffects?: ReadonlyMap<Edge, string>,
) {
  const world = state.sceneWorld!;
  const scene = world.scenes.get(binding.sceneId)!;
  const start = scene.consequences.length;
  const base = { ...scope, rng: [] };
  const location = { sceneId: binding.sceneId, cause: { sourceId: binding.checkId } };
  const applied: Edge[] = [];
  let skippedClocks = 0;
  for (let effect of effects) {
    let event: SceneEvent;
    switch (effect.type) {
      case "feature": {
        const { featureId, transitionId } = effect;
        const destination = satisfiedSideEffects?.get(effect);
        if (destination !== undefined && scene.features.get(featureId)?.state === destination) continue;
        event = { ...base, type: "feature_transitioned", payload: { ...location, featureId, transitionId } };
        break;
      }
      case "clock": {
        const { clockId } = effect;
        const clock = scene.clocks.get(clockId);
        if (satisfiedSideEffects && clock) {
          const amount = Math.min(effect.amount, clock.segments - clock.progress);
          if (amount === 0) {
            skippedClocks++;
            continue;
          }
          effect = { ...effect, amount };
        }
        const { amount } = effect;
        event = { ...base, type: "clock_advanced", payload: { ...location, clockId, amount } };
        break;
      }
      case "npc": {
        const { npcId, from, disposition } = effect;
        if (world.npcs.get(npcId)?.disposition !== from) throw new Error(`NPC ${npcId} is not ${from}`);
        event = { ...base, type: "npc_disposition_changed", payload: { ...location, npcId, disposition } };
        break;
      }
      case "clue": {
        const { clueId, method, sourceId } = effect;
        const discoveries = world.clues.get(clueId)?.discoveries.filter((entry) => entry.sessionId === scope.sessionId) ?? [];
        const known = new Set(discoveries.flatMap(({ recipients }) => recipients));
        const recipients = participants.filter((id) => !known.has(id));
        if (!recipients.length) throw new StakesCheckClueAlreadyKnownError(clueId,
          discoveries.filter(({ recipients }) => recipients.includes(participants[0])).at(-1)!);
        event = { ...base, type: "clue_revealed", payload: { ...location, clueId, method, sourceId, recipients } };
        break;
      }
    }
    applySceneEvent(state, event);
    applied.push(effect);
  }
  return {
    effects: applied,
    skipped: effects.length - applied.length,
    skippedClocks,
    complicationIds: scene.consequences.slice(start).map(({ id }) => id),
  };
}

/** Why `playerId` cannot attempt `checkId` right now, or undefined when the attempt is legal. */
export function stakesCheckBlocker(state: Projection, context: EventContext, playerId: string, checkId: string,
  help: Pick<Extract<Command, { type: "resolve_stakes_check" }>, "helpSeq" | "helpSeqs"> = {}) {
  try {
    const { helpSeq, helpSeqs } = help;
    stakesRuleset(state, bindStakesCheck(state, { type: "resolve_stakes_check", playerId, checkId, helpSeq, helpSeqs }, context),
      { ...context, seq: state.seq + 1 });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function stakesRuleset(state: Projection, rule: RuleRequest, scope: Scope): Ruleset {
  const binding = bindingSchema.parse(rule.args);
  const { checkId, playerId, helpSeq, helpSeqs } = binding;
  if (helpSeq !== undefined && helpSeqs !== undefined) throw new Error("Conflicting help declarations");
  const sequences = helpSeqs ?? (helpSeq === undefined ? [] : [helpSeq]);
  const current = sceneCheck(state, scope.sessionId, checkId);
  const { world, scene, definition, sceneId } = current;
  if (!matchesCheckBinding(binding, scope.sessionId, current)) {
    throw new Error("The check belongs to a different scene or its target has changed");
  }
  if (rule.revision !== undefined || (rule.manual && !isDeepStrictEqual(rule.manual, [playerId]))
    || (rule.rolls && !rule.manual)) throw new Error("Invalid stakes check roll source");
  const progressSince = (seq: number) => Math.max(scene.progressSeq, scene.sessionProgress.get(binding.sessionId) ?? 0) > seq;
  for (const { seq, result } of state.ruleResults) {
    if (result.action !== STAKES_CHECK) continue;
    const previous = bindingSchema.parse(result.args);
    if (previous.sessionId !== binding.sessionId || previous.sceneId !== sceneId || previous.checkId !== checkId) continue;
    const outcome = result.outcome as StakesCheckOutcome;
    if (outcome.success && outcome.targetStateAfter === binding.targetState) {
      throw new StakesCheckAlreadySucceededError(previous.playerId);
    }
    // Another hero, newly declared Ayuda or progress since the miss (a clue, a feature, an NPC) changes the attempt.
    if (previous.playerId === playerId && previous.targetState === binding.targetState && !progressSince(seq)
      && (!sequences.length || previous.helpSeq !== undefined || previous.helpSeqs !== undefined)) {
      throw new Error(previous.helpSeq === undefined && previous.helpSeqs === undefined
        ? "Cannot retry the same unchanged check without new Ayuda"
        : "Cannot retry the same unchanged check");
    }
  }
  for (const [id, roll] of state.rolls) {
    if (roll.pending.action !== STAKES_CHECK || rule.rolls?.includes(id)) continue;
    const pending = bindingSchema.parse(roll.pending.args);
    if (pending.sessionId !== binding.sessionId) continue;
    const sameCheck = pending.sceneId === sceneId && pending.checkId === checkId;
    if (roll.status === "cancelled" && roll.result && sameCheck && pending.playerId === playerId
      && pending.targetState === binding.targetState) {
      throw new Error("Cannot retry the same unchanged check after its dice were answered");
    }
    if ((roll.status === "pending" || roll.status === "answered") && (pending.playerId === playerId || sameCheck)) {
      throw new Error("A roll for this check or hero is already open");
    }
  }
  const character = standingHero(state, playerId);
  if (!character) throw new Error(`Hero ${playerId} cannot attempt this check`);
  requireCheckReach(state, scope.sessionId, playerId, current);
  const helpers = checkHelpers(state, current, binding, sequences);
  for (const helper of helpers) requireCheckReach(state, scope.sessionId, helper, current);
  const participants = [playerId, ...helpers];
  const proposal = checkProposalSchema.parse({
    kind: "check", character, stat: definition.stat, skill: definition.skill, difficulty: definition.dc,
    helpedBy: helpers[0], ...(rule.inspiration && { advantage: true }),
  });
  const { target, success: onSuccess, failure: onFailure, natural20, natural1 } = definition;
  const satisfiedSideEffects = new Map<Edge, string>();
  for (const effect of [...onSuccess, ...onFailure, ...natural20, ...natural1]) {
    if (effect.type !== "feature" || (target.type === "feature" && target.featureId === effect.featureId)) continue;
    const feature = scene.features.get(effect.featureId);
    const transition = feature?.transitions?.find(({ id }) => id === effect.transitionId);
    if (transition && feature?.state === transition.to) satisfiedSideEffects.set(effect, transition.to);
  }
  const prepare = (effects: Edge[]) => {
    const draft = { ...state, sceneWorld: structuredClone(world), sessions: new Map(state.sessions) };
    return { ...applyEffects(draft, binding, scope, participants, effects, satisfiedSideEffects), world: draft.sceneWorld! };
  };
  const success = prepare(onSuccess);
  if (!success.effects.length && success.skippedClocks) throw new Error("Check has no meaningful success stakes");
  const failure = prepare(onFailure);
  if (!success.effects.length || (!failure.effects.length && !failure.skippedClocks) || isDeepStrictEqual(success.world, failure.world)) {
    throw new Error("Check has no meaningful stakes");
  }
  const { natural20Passes, inspirationCap } = pinnedCheckOptions(state.run);
  const nat20 = prepare([...onSuccess, ...natural20]);
  const nat1 = prepare([...onFailure, ...natural1]);
  if ((natural20.length > 0 && nat20.skipped === success.skipped && isDeepStrictEqual(success.world, nat20.world))
    || (nat1.skipped === failure.skipped && isDeepStrictEqual(failure.world, nat1.world))) {
    throw new Error("Check has no meaningful critical stakes");
  }
  return {
    id: D20_RULESET_ID,
    version: D20_RULESET_VERSION,
    resolve(_proposal, dice): StakesCheckOutcome {
      const result = resolveCheck(proposal, dice, natural20Passes);
      const { effects, complicationIds, world } = result.criticalSuccess ? nat20
        : result.failForwardComplication ? nat1 : result.success ? success : failure;
      return {
        ...result, kind: "stakes_check_resolved", checkId, target: definition.target, reason: definition.reason,
        participants, effects, complicationIds, targetStateAfter: targetState(world, binding, definition.target),
        ...(inspirationCap > 0 && { inspirationGranted: !result.success && earnsInspiration(state, rule, playerId) }),
      };
    },
  };
}

export function applyStakesOutcome(state: Projection, event: Extract<EventV2, { type: "rule_resolved" }>) {
  const binding = bindingSchema.parse(event.payload.args);
  const { participants, effects, inspirationGranted } = event.payload.outcome as StakesCheckOutcome;
  if (inspirationGranted) grantInspiration(state, binding.playerId);
  const { seq, sessionId, actor } = event;
  const definition = sceneCheck(state, sessionId, binding.checkId).definition;
  if (definition.requiresReach && definition.target.type === "feature") {
    for (const participant of participants) consumeFeatureReach(state, sessionId, participant, definition.target.featureId);
  }
  applyEffects(state, binding, { seq, sessionId, actor }, participants, effects);
  for (const [id, help] of state.sceneWorld!.checkHelp) {
    if (help.sessionId === sessionId && help.visitSeq === binding.visitSeq && help.payload.checkId === binding.checkId) {
      state.sceneWorld!.checkHelp.delete(id);
    }
  }
}

export function authorizeStakesRoll(
  state: Projection, event: Extract<EventV2, { type: "roll_answered" | "roll_cancelled" }>,
) {
  const roll = state.rolls.get(event.payload.rollId);
  if (roll?.pending.action !== STAKES_CHECK) return;
  if (bindingSchema.parse(roll.pending.args).sessionId !== event.sessionId) throw new Error("Roll belongs to another session");
  if (event.type === "roll_answered" && event.payload.by === "player" && event.actor !== roll.request.roller) {
    throw new Error("Only the roll owner can submit its dice");
  }
  if (event.type === "roll_cancelled" && roll.status === "answered") {
    const rule = { ...roll.pending, rolls: [...(roll.pending.rolls ?? []), event.payload.rollId] };
    let stillLegal = false;
    try {
      stillLegal = resolveRule(state, stakesRuleset(state, rule, event), rule, event.sessionId).kind === "resolved";
    } catch {
      // A stale request can be cleared without replacing its answered dice.
    }
    if (stillLegal) throw new Error("An answered check must commit its outcome");
  }
}
