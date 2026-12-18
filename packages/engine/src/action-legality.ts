import { idSchema } from "@astarion/package-schema";
import type { StakesCheckDefinition } from "@astarion/package-schema";
import { z } from "zod";
import type { CanonEvent, Command, RuleRequest, SceneEvent } from "./events.js";
import type { Projection } from "./projections.js";
import type { JsonValue } from "./ruleset.js";
import { CombatRangeError, combatDistance, isActorIncapacitated, resolveMove } from "./rulesets/d20/combat.js";
import { builtinPresets } from "./rulesets/d20/presets.js";
import { characterSheetSchema, combatantSchema, improvisationSchema, initiativeEntryInputSchema, statIdSchema } from "./rulesets/d20/schemas.js";
import type { Combatant, MonsterSheet } from "./rulesets/d20/schemas.js";
import { ZONE_ORDER } from "./rulesets/d20/constants.js";
import type { ZoneId } from "./rulesets/d20/constants.js";
import { defeatedNpcInScene, DEFEATED_DISPOSITION, npcInScene, projectScene } from "./scenes.js";

export class ReachAssistIncapacitatedTargetError extends Error {}

export type ActionState = {
  monsters: Map<string, MonsterSheet>;
  positions: Map<string, ZoneId>;
  reachAssists: Map<string, { helperId: string; featureId: string }>;
  engagements: Map<string, string>;
  deferredEngagementTarget?: string;
  actions: Map<string, { used: number; helped: boolean }>;
  deferredStuns: Set<string>;
  round: number;
  moved: boolean;
  started: boolean;
};

export function localActions(state: Projection, sessionId: string): ActionState {
  const world = state.sceneWorld!;
  let actions = world.actions.get(sessionId);
  if (!actions) {
    actions = { monsters: new Map(), positions: new Map(), reachAssists: new Map(), engagements: new Map(),
      actions: new Map(), deferredStuns: new Set(), round: 1, moved: false, started: false };
    world.actions.set(sessionId, actions);
  }
  return actions;
}

const actorArgs = { actorId: idSchema, targetId: idSchema.optional(), stat: statIdSchema.optional() };
const actArgs = z.strictObject({ ...actorArgs, presetId: idSchema, special: z.boolean().optional() });
const improviseArgs = z.strictObject({ ...actorArgs, improvisation: improvisationSchema, reachFeatureId: idSchema.optional(),
  quickLook: z.literal(true).optional(), failureCost: z.string().trim().min(1).max(240).optional(),
  finding: z.string().trim().min(1).max(240).optional() });
const stuntArgs = z.strictObject({
  ...actorArgs,
  source: z.strictObject({ kind: z.enum(["skill", "item", "weapon", "monster"]), id: idSchema }),
});
const startTurnArgs = z.strictObject({ actorId: idSchema });
export type SourcedActArgs = z.input<typeof actArgs>;
export type SourcedStuntArgs = z.input<typeof stuntArgs>;
const legacyActions = new Set(["attack", "use_skill", "use_item", "medicina_revive", "register_preset", "move", "apply_condition", "clear_condition"]);
const rosterArgs = z.object({ combatants: z.array(initiativeEntryInputSchema) });
const acted = z.object({ kind: z.literal("acted"), actor: combatantSchema, target: combatantSchema,
  check: z.object({ success: z.boolean() }).nullish() });

export function isSourcedAction(rule: RuleRequest): boolean {
  return rule.action === "stunt" || (rule.action === "act" && Object.hasOwn(rule.args, "actorId"));
}

export function usesActionPolicy(rule: RuleRequest): boolean {
  return isSourcedAction(rule) || rule.action === "improvise"
    || ((rule.action === "start_turn" || rule.action === "dodge") && Object.hasOwn(rule.args, "actorId"));
}

export function isCheckSuccessTransition({ target, success }: StakesCheckDefinition, featureId: string, transitionId: string) {
  return target.type === "feature" && target.featureId === featureId
    && success.some((edge) => edge.type === "feature" && edge.featureId === featureId && edge.transitionId === transitionId);
}

export function validateActionCommand(state: Projection, command: Command, sessionId: string, systemOwned = false) {
  if (!state.sceneWorld) return;
  if (!systemOwned && command.type === "resolve_rule") {
    if (Object.hasOwn(command.args, "kind")) throw new Error("Rule args cannot override the requested action");
    if (legacyActions.has(command.action) || (command.action === "act" && !isSourcedAction(command))) {
      throw new Error("Adventure kits require canonical act, stunt or move_local commands");
    }
    if (command.action === "start_turn" || command.action === "dodge") startTurnArgs.parse(command.args);
  }
  if (!systemOwned && command.type === "next_turn") {
    const combat = state.sessions.get(sessionId)?.combat;
    if (combat?.order.some(({ id, active }) => active && id === combat.actor) && !localActions(state, sessionId).started) {
      throw new Error("Resolve turn start before advancing");
    }
  }
  if (command.type === "move_party") throw new Error("Adventure kits require explicit travel");
  if (command.type === "stunt" || command.type === "transition_feature") {
    const featureId = command.type === "stunt" ? command.source.id : command.featureId;
    const checks = state.sceneWorld.scenes.get(command.sceneId)?.definition.checks;
    const gate = checks?.find((check) => isCheckSuccessTransition(check, featureId, command.transitionId));
    if (gate) throw new Error(`Feature transition ${command.transitionId} requires authored check ${gate.id}`);
  }
  if ((command.type === "enter_scene" || command.type === "exit_scene") && state.sessions.get(sessionId)?.combat) {
    throw new Error("Cannot change scenes during combat");
  }
  if (command.type === "enter_scene" && command.routeId && state.party.size > 0
    && state.sceneWorld.topology.routes.some((route) => route.id === command.routeId && route.method === "travel")) {
    throw new Error("Use explicit travel for a party on a travel route");
  }
}

function combatant(state: Projection, sessionId: string, id: string): Combatant {
  const local = localActions(state, sessionId);
  const character = characterSheetSchema.safeParse(state.party.get(id)?.sheet);
  const monster = local.monsters.get(id);
  const actor: Combatant | undefined = character.success && character.data.id === id
    ? { actorKind: "character", sheet: character.data }
    : monster && { actorKind: "monster", sheet: monster };
  if (!actor) throw new Error(`Unknown combatant: ${id}`);
  const zone = local.positions.get(id);
  if (zone) actor.sheet = { ...actor.sheet, zone };
  return actor;
}

export function spendAction(local: ActionState, id: string, helped = false) {
  const prior = local.actions.get(id);
  local.actions.set(id, { used: (prior?.used ?? 0) + 1, helped: helped || Boolean(prior?.helped) });
}

export function applyTurnStun(local: ActionState, id: string, losesAction: boolean) {
  const helped = local.actions.get(id)?.helped;
  const deferred = local.deferredStuns.delete(id);
  if ((losesAction && helped) || (deferred && (helped || losesAction))) local.deferredStuns.add(id);
  if ((losesAction || deferred) && !helped) spendAction(local, id);
}

function ready(state: Projection, sessionId: string, id: string, use: "action" | "move" | "quickLook"): Combatant {
  const session = state.sessions.get(sessionId);
  if (!session?.sceneId) throw new Error("No active scene");
  const actor = combatant(state, sessionId, id);
  if (isActorIncapacitated(actor)) throw new Error("An incapacitated combatant cannot act");
  const combat = session.combat;
  if (combat) {
    if (combat.actor !== id || !combat.order.some((entry) => entry.active && entry.id === id)) {
      throw new Error(`It is not ${id}'s combat turn`);
    }
    const local = localActions(state, sessionId);
    if (!local.started) throw new Error("Resolve turn start before acting or moving");
    if (use === "move" && local.moved) throw new Error("Already moved this turn");
    const max = actor.actorKind === "monster" ? actor.sheet.actionsPerRound : 1;
    if (use === "action" && (local.actions.get(id)?.used ?? 0) >= max) throw new Error("No combat actions remaining");
  } else if (actor.actorKind === "monster") throw new Error("Monster actions require active combat");
  return actor;
}

function activeTarget(state: Projection, sessionId: string, id: string) {
  const target = combatant(state, sessionId, id);
  const session = state.sessions.get(sessionId);
  const combat = session?.combat;
  if (combat
    ? !combat.order.some((entry) => entry.active && entry.id === id)
    : target.actorKind === "monster" || session?.leftBehind?.has(id)) {
    throw new Error(`Target ${id} is not present`);
  }
  return target;
}

export function engaged(local: ActionState, a: string, b: string) {
  return local.engagements.get(a) === b || local.engagements.get(b) === a;
}

export function authorizeRule(state: Projection, sessionId: string, rule: RuleRequest): Pick<RuleRequest, "action" | "args"> {
  if (!state.sceneWorld || !usesActionPolicy(rule)) return rule;
  if (rule.action === "start_turn") {
    const { actorId } = startTurnArgs.parse(rule.args);
    if (state.sessions.get(sessionId)?.combat?.actor !== actorId) throw new Error(`It is not ${actorId}'s combat turn`);
    if (localActions(state, sessionId).started) throw new Error("Combat turn effects already resolved");
    return { action: rule.action, args: { actor: combatant(state, sessionId, actorId) } };
  }
  if (rule.action === "dodge") {
    const { actorId } = startTurnArgs.parse(rule.args);
    if (!state.sessions.get(sessionId)?.combat) throw new Error("Dodging requires active combat");
    return { action: rule.action, args: { actor: ready(state, sessionId, actorId, "action") } };
  }
  const input = rule.action === "improvise" ? improviseArgs.parse(rule.args)
    : rule.action === "stunt" ? stuntArgs.parse(rule.args) : actArgs.parse(rule.args);
  const { actorId, targetId, stat } = input;
  const improvised = "improvisation" in input;
  const quickLook = improvised && input.quickLook === true;
  if (quickLook) {
    const { roll, target, effects, range, itemId, consumedItemIds, requiredItems, requiredSkills, onFailure } = input.improvisation;
    if (!targetId || targetId === actorId || target !== "any" || roll?.kind !== "check" || roll.stat !== "PER"
      || roll.skill !== "percibir" || effects.length || range || itemId || consumedItemIds || requiredItems || requiredSkills
      || onFailure || input.failureCost || input.reachFeatureId || stat) throw new Error("A quick look must be an unmodified Perception check without effects");
  }
  const actor = ready(state, sessionId, actorId, quickLook ? "quickLook" : "action");
  if (improvised && state.sessions.get(sessionId)?.leftBehind?.has(actorId)) {
    throw new Error(`Actor ${actorId} is not present`);
  }
  let action = improvised ? input.improvisation : sourcedPreset(input, actor);
  const roll = action.roll;
  if (improvised && input.failureCost && roll?.kind !== "check") throw new Error("Only an improvised check has a failure cost");
  const local = localActions(state, sessionId);
  const combat = state.sessions.get(sessionId)?.combat;
  if ((roll?.kind === "attack" || (improvised && action.target === "enemy")) && !combat) throw new Error("Attacks require active combat");
  let target: Combatant | undefined;
  if (targetId !== undefined) {
    const sceneId = state.sessions.get(sessionId)?.sceneId;
    const bystander = improvised && !combat && !state.party.has(targetId) && sceneId
      ? npcInScene(state.sceneWorld, sessionId, sceneId, targetId) : undefined;
    const feature = improvised && !state.party.has(targetId) && !local.monsters.has(targetId) && !bystander
      ? projectScene(state, sessionId)?.features.get(targetId) : undefined;
    if (feature) {
      if (combat || action.target !== "any" || action.effects.length || (improvised && input.reachFeatureId)) {
        throw new Error("A scene feature target requires a narrative exploration action");
      }
      if (feature.zone !== undefined) requireFeatureReach(state, sessionId, actorId, feature.id, feature.zone);
      action = { ...action, target: "self" };
    } else if (bystander && (bystander.disposition !== DEFEATED_DISPOSITION
      || (sceneId && defeatedNpcInScene(state.sceneWorld, sessionId, sceneId, targetId)))
      && action.target === "any" && action.effects.length === 0) {
      action = { ...action, target: "self" };
    } else {
      target = activeTarget(state, sessionId, targetId);
    }
  } else if (improvised && action.target === "any" && action.effects.length === 0 && roll?.kind !== "attack") {
    action = { ...action, target: "self" };
  }
  if (improvised && input.reachFeatureId) {
    const feature = projectScene(state, sessionId)?.features.get(input.reachFeatureId);
    if (combat || actor.actorKind !== "character" || target?.actorKind !== "character" || actorId === targetId
      || input.improvisation.target !== "ally" || roll?.kind !== "check" || input.improvisation.effects.length
      || feature?.zone === undefined) {
      throw new Error("A reach assist needs a checked exploration action, a standing ally and a feature with a position");
    }
    if (isActorIncapacitated(target) || target.sheet.hp <= 0) {
      throw new ReachAssistIncapacitatedTargetError(`${target.sheet.name} no está en condiciones de aprovechar la ayuda`);
    }
    if (actor.sheet.zone !== target.sheet.zone) throw new Error("A reach assist needs both heroes in the same zone");
  }
  if (rule.inspiration && (roll?.kind !== "attack" || actor.actorKind !== "character")) {
    throw new Error("Inspiración only grants Ventaja on a hero's attack");
  }
  const flanked = target && combat?.order.some(({ id, active }) => {
    if (!active || id === actorId || !engaged(local, id, target.sheet.id)) return false;
    const ally = combatant(state, sessionId, id);
    return ally.actorKind === actor.actorKind && ally.sheet.hp > 0 && !isActorIncapacitated(ally);
  });
  const notActed = target && combat && combat.order.findIndex(({ id }) => id === target.sheet.id)
    > combat.order.findIndex(({ id }) => id === actorId);
  if (quickLook && target && combatDistance(actor.sheet.zone, target.sheet.zone, engaged(local, actorId, target.sheet.id)) > ZONE_ORDER.cerca) {
    action = { ...action, range: "lejos" };
  }
  const args: Record<string, JsonValue> = {
    actor, [improvised ? "improvisation" : "preset"]: action,
    ...(stat && { stat }), ...(rule.inspiration && { advantage: true }),
    ...("special" in input && input.special && { special: true }),
    ...(roll?.kind === "attack" && target && state.sessions.get(sessionId)?.escapeCombat?.dodging.has(target.sheet.id)
      && { disadvantage: true }),
    ...(target && {
      target, engaged: engaged(local, actorId, target.sheet.id), unseenOrFlanked: Boolean(flanked || notActed),
    }),
  };
  return { action: improvised ? "improvise" : "act", args };
}

function sourcedPreset(input: z.infer<typeof actArgs> | z.infer<typeof stuntArgs>, actor: Combatant) {
  const source = "source" in input ? input.source : undefined;
  const id = source?.kind === "weapon" || source?.kind === "monster" ? "atacar"
    : "presetId" in input ? input.presetId : input.source.id;
  const preset = builtinPresets(actor).find((entry) => entry.id === id);
  if (!preset || (source && (
    (source.kind === "weapon" && (actor.actorKind !== "character" || actor.sheet.weapon !== source.id))
    || (source.kind === "monster" && (actor.actorKind !== "monster" || source.id !== input.actorId))
    || (source.kind === "skill" && preset.kind !== "skill")
    || (source.kind === "item" && preset.kind !== "item")
  ))) throw new Error(`Unsupported or unowned action source: ${source?.id ?? id}`);
  return preset;
}

function saveCombatant(state: Projection, sessionId: string, actor: Combatant) {
  if (actor.actorKind === "monster") {
    localActions(state, sessionId).monsters.set(actor.sheet.id, actor.sheet);
  } else {
    const player = state.party.get(actor.sheet.id)!;
    const original = characterSheetSchema.parse(player.sheet);
    state.party.set(actor.sheet.id, { ...player, sheet: { ...actor.sheet, zone: original.zone } });
  }
}

export function clearEngagements(local: ActionState, id: string) {
  for (const [from, to] of local.engagements) {
    if (from === id || to === id) local.engagements.delete(from);
  }
}

export function applyLocalMove(state: Projection, event: Extract<SceneEvent, { type: "local_moved" }>) {
  const { sessionId, payload } = event;
  const actor = ready(state, sessionId, payload.actorId, "move");
  const local = localActions(state, sessionId);
  const combat = state.sessions.get(sessionId)?.combat;
  if (payload.action === "step" && payload.reposition) {
    if (!combat || payload.targetId || payload.targetZone !== actor.sheet.zone) {
      throw new Error("Repositioning requires stepping within the same zone without engaging in combat");
    }
    if (actor.sheet.conditions.some(({ kind }) => kind === "derribado" || kind === "aturdido")) {
      throw new Error("An incapacitated combatant cannot reposition");
    }
    local.moved = true;
    return;
  }
  const target = payload.action === "step" && payload.targetId ? activeTarget(state, sessionId, payload.targetId) : undefined;
  if (target && (!combat || target.actorKind === actor.actorKind || isActorIncapacitated(target))) {
    throw new Error("Engagement requires an active enemy in combat");
  }
  if (target?.sheet.zone === "lejos") {
    throw new CombatRangeError("Enemy is too far away to engage", combatDistance(actor.sheet.zone, target.sheet.zone, false));
  }
  const disengaging = payload.action === "step" && payload.targetZone === "cerca" && !target
    && (local.engagements.has(payload.actorId) || [...local.engagements.values()].includes(payload.actorId));
  if (payload.action === "step" && actor.sheet.zone === payload.targetZone && !disengaging
    && (!target || engaged(local, payload.actorId, target.sheet.id))) throw new Error("Choose a different position");
  const fearSourceId = actor.sheet.conditions.find(({ kind }) => kind === "asustado")?.sourceId;
  const fearSourceZone = combat?.order.some(({ id, active }) => id === fearSourceId && active) && fearSourceId
    ? combatant(state, sessionId, fearSourceId).sheet.zone : null;
  if (target && target.sheet.id === fearSourceId) throw new Error("Cannot engage the source of fear");
  const outcome = resolveMove({
    kind: "move", actor, action: payload.action, fearSourceZone,
    ...(payload.action === "step" && { targetZone: payload.targetZone }),
    ...(target && { engageTargetId: target.sheet.id, engageTargetZone: target.sheet.zone }),
  });
  if (outcome.action === "step") {
    clearReachAssists(local, payload.actorId);
    local.positions.set(payload.actorId, outcome.actor.sheet.zone);
    clearEngagements(local, payload.actorId);
    if (outcome.engageTargetId) local.engagements.set(payload.actorId, outcome.engageTargetId);
  } else saveCombatant(state, sessionId, outcome.actor);
  if (combat) local.moved = true;
}

function clearReachAssists(local: ActionState, actorId: string) {
  local.reachAssists.delete(actorId);
  for (const [beneficiary, { helperId }] of local.reachAssists) {
    if (helperId === actorId) local.reachAssists.delete(beneficiary);
  }
}

export function hasFeatureReach(state: Projection, sessionId: string, actorId: string, featureId: string, featureZone: ZoneId) {
  const actor = combatant(state, sessionId, actorId);
  const local = localActions(state, sessionId);
  if (actor.sheet.zone === featureZone) return true;
  const assist = local.reachAssists.get(actorId);
  const helper = assist?.featureId === featureId && combatant(state, sessionId, assist.helperId);
  return Boolean(helper && helper.actorKind === "character" && helper.sheet.hp > 0 && !isActorIncapacitated(helper));
}

export function requireFeatureReach(state: Projection, sessionId: string, actorId: string, featureId: string, featureZone: ZoneId) {
  if (!hasFeatureReach(state, sessionId, actorId, featureId, featureZone)) throw new Error("Feature is out of range");
}

export function consumeFeatureReach(state: Projection, sessionId: string, actorId: string, featureId: string) {
  const assists = state.sceneWorld?.actions.get(sessionId)?.reachAssists;
  if (assists?.get(actorId)?.featureId === featureId) assists.delete(actorId);
}

export function authorizeFeatureStunt(
  state: Projection, sessionId: string, actorId: string, featureId: string, featureZone: ZoneId = "cuerpo_a_cuerpo",
) {
  ready(state, sessionId, actorId, "action");
  requireFeatureReach(state, sessionId, actorId, featureId, featureZone);
  consumeFeatureReach(state, sessionId, actorId, featureId);
  if (state.sessions.get(sessionId)?.combat) spendAction(localActions(state, sessionId), actorId);
}

export function applyActionEvent(state: Projection, event: Exclude<CanonEvent, { type: "run_started" }>) {
  const { sessionId } = event;
  switch (event.type) {
    case "rule_resolved": {
      const rule = event.payload;
      if (isSourcedAction(rule) || rule.action === "improvise") {
        const { actor, target, check } = acted.parse(rule.outcome);
        saveCombatant(state, sessionId, actor);
        saveCombatant(state, sessionId, target);
        if (rule.action === "improvise" && typeof rule.args.reachFeatureId === "string" && check?.success) {
          localActions(state, sessionId).reachAssists.set(target.sheet.id, { helperId: actor.sheet.id, featureId: rule.args.reachFeatureId });
        }
        if (state.sessions.get(sessionId)?.combat && !(rule.action === "improvise" && rule.args.quickLook === true)) {
          spendAction(localActions(state, sessionId), actor.sheet.id);
        }
      } else if (rule.action === "roll_initiative") {
        const result = rosterArgs.safeParse(rule.args);
        if (!result.success) return;
        const local = localActions(state, sessionId);
        for (const { monster } of result.data.combatants) {
          if (!monster) continue;
          const hp = local.monsters.get(monster.id)?.hp ?? monster.hp;
          local.monsters.set(monster.id, { ...monster, hp });
        }
      } else if (rule.action === "start_turn" && usesActionPolicy(rule)) {
        const outcome = z.object({ kind: z.literal("turn_started"), actor: combatantSchema, losesAction: z.boolean() }).parse(rule.outcome);
        if (state.sessions.get(sessionId)?.combat?.actor === outcome.actor.sheet.id) {
          saveCombatant(state, sessionId, outcome.actor);
          const local = localActions(state, sessionId);
          local.started = true;
          applyTurnStun(local, outcome.actor.sheet.id, outcome.losesAction);
        }
      }
      break;
    }
    case "combat_ended":
      localActions(state, sessionId).engagements.clear();
      break;
    case "combatant_left":
      clearEngagements(localActions(state, sessionId), event.payload.id);
      break;
    case "combat_started":
    case "turn_started": {
      const local = localActions(state, sessionId);
      delete local.deferredEngagementTarget;
      const round = state.sessions.get(sessionId)!.combat!.round;
      if (event.type === "combat_started" || local.round !== round) local.actions.clear();
      if (event.type === "combat_started") {
        local.deferredStuns.clear();
        local.reachAssists.clear();
      }
      local.round = round;
      local.moved = false;
      local.started = false;
      break;
    }
  }
}
