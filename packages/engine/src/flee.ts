import { idSchema } from "@astarion/package-schema";
import { z } from "zod";
import { applyTurnStun, clearEngagements, engaged, localActions, spendAction, usesActionPolicy } from "./action-legality.js";
import type { Dice } from "./dice.js";
import type { CanonEvent, RuleRequest } from "./events.js";
import { CURRENT_RUNTIME_VERSION, SCENE_RUNTIME_VERSION } from "./package-pin.js";
import type { Projection } from "./projections.js";
import { resolveCheck } from "./rulesets/d20/checks.js";
import type { CheckOutcome } from "./rulesets/d20/checks.js";
import { combatDistance, isActorIncapacitated, resolveAttack } from "./rulesets/d20/combat.js";
import type { AttackOutcome } from "./rulesets/d20/combat.js";
import { D20_RULESET_ID } from "./rulesets/d20/constants.js";
import type { D20Outcome } from "./rulesets/d20/index.js";
import { characterSheetSchema } from "./rulesets/d20/schemas.js";
import type { Combatant } from "./rulesets/d20/schemas.js";
import { pinnedCheckOptions } from "./check-options.js";
import { projectScene } from "./scenes.js";
import { leaveCombat } from "./turns.js";

const fleeArgsSchema = z.strictObject({ actorId: idSchema, exitId: idSchema, helpedBy: idSchema.optional(), carryId: idSchema.optional() });

type EscapePosition = { sceneId: string; exitId: string; destinationId: string };
type EscapeCombat = {
  dodging: Set<string>;
};

export type EscapeState = {
  escapeCombat?: EscapeCombat;
  escapePositions?: Map<string, EscapePosition>;
  /** Heroes a retreat left behind, by the scene they stay in until the table arrives there again. */
  leftBehind?: Map<string, string>;
};

export type FleeOutcome = {
  kind: "flee_resolved";
  actorId: string;
  carryId?: string;
  position: EscapePosition;
  enemyId: string | null;
  escaped: boolean;
  check: CheckOutcome | null;
  retaliation: AttackOutcome | null;
  attackBlocked: boolean;
  retreated: boolean;
};

type RuleEvent = Extract<CanonEvent, { type: "rule_resolved" | "combat_fled" }>;

export class FleeCarryOutOfRangeError extends Error {}

export function isFleeRule(state: Projection, action: string) {
  const { runtimeVersion, ruleset } = state.run;
  return (runtimeVersion === SCENE_RUNTIME_VERSION || runtimeVersion === CURRENT_RUNTIME_VERSION)
    && ruleset.id === D20_RULESET_ID && action === "flee";
}

function isStanding(combatant: Combatant) {
  return combatant.sheet.hp > 0 && !isActorIncapacitated(combatant);
}

function hasStun(combatant: Combatant) {
  return combatant.sheet.conditions.some(({ kind }) => kind === "aturdido");
}

export function resolveFlee(state: Projection, sessionId: string, rule: RuleRequest, dice: Dice): FleeOutcome {
  const { actorId, exitId, helpedBy, carryId } = fleeArgsSchema.parse(rule.args);
  const session = state.sessions.get(sessionId);
  const turn = session?.combat;
  const fight = session?.escapeCombat;
  const local = localActions(state, sessionId);
  const active = (id: string) => turn?.order.some((entry) => entry.active && entry.id === id);
  const zone = (id: string, base: Combatant["sheet"]["zone"]) => local.positions.get(id) ?? base;
  const hero = (id: string) => {
    const sheet = characterSheetSchema.safeParse(state.party.get(id)?.sheet).data;
    return sheet && { ...sheet, zone: zone(id, sheet.zone) };
  };
  const sheet = hero(actorId);
  if (!turn || !fight || !sheet || turn.actor !== actorId || !active(actorId)) {
    throw new Error("Huir requiere el turno de un héroe que siga en combate");
  }
  const actor = { actorKind: "character", sheet } as const;
  if (!isStanding(actor) || hasStun(actor) || local.actions.has(actorId) || local.deferredStuns.has(actorId)) {
    throw new Error("No le queda una acción para huir");
  }
  if (carryId) {
    const ally = hero(carryId);
    const slot = turn.order.find(({ id }) => id === carryId);
    if (carryId === actorId || !ally?.caido || ally.hp > 0 || ally.deathSaves.dead
      || slot?.active === false || session.escapePositions?.has(carryId)) {
      throw new Error("Solo podés cargar a un aliado caído que siga en la escena.");
    }
    if (ally.zone !== sheet.zone) throw new FleeCarryOutOfRangeError(`${ally.name} está fuera de alcance`);
  }
  if (rule.manual?.some((id) => id !== actorId)) throw new Error("Solo el héroe puede tirar su prueba de Huir");
  if ([...state.rolls].some(([id, roll]) => roll.request.roller === actorId
    && (roll.status === "pending" || roll.status === "answered") && !rule.rolls?.includes(id))) {
    throw new Error("El héroe tiene una tirada pendiente");
  }

  const scene = projectScene(state, sessionId);
  const visits = state.sceneWorld?.visits.get(sessionId) ?? [];
  const exit = scene?.reachableExits.find((route) => route.id === exitId
    && (route.method === "travel" || visits.some((visit) => visit.routeId === route.id)));
  if (!scene || !exit) throw new Error("Esa salida no está disponible desde esta escena");

  const enemies = turn.order.flatMap(({ id, active }, order) => {
    const enemy = local.monsters.get(id);
    return active && enemy && enemy.hp > 0 ? [{ enemy: { ...enemy, zone: zone(id, enemy.zone) }, order }] : [];
  });
  for (const { enemy } of enemies) {
    const restriction = enemy.isBoss ? enemy.escapeRestriction : undefined;
    if (restriction?.exitIds.includes(exitId)) throw new Error(`Salida bloqueada: ${restriction.cue}`);
  }

  const enemy = enemies.filter(({ enemy }) => engaged(local, actorId, enemy.id))
    .sort((a, b) => b.enemy.agi - a.enemy.agi || a.order - b.order
      || (a.enemy.id < b.enemy.id ? -1 : a.enemy.id > b.enemy.id ? 1 : 0))[0]?.enemy;

  if (helpedBy) {
    const helper = hero(helpedBy);
    const assisting = helper ? { actorKind: "character", sheet: helper } as const : null;
    if (!enemy || helpedBy === actorId || !active(helpedBy) || !assisting || !isStanding(assisting)
      || hasStun(assisting) || local.actions.has(helpedBy) || local.deferredStuns.has(helpedBy)
      || (assisting.sheet.zone !== sheet.zone && !engaged(local, helpedBy, enemy.id))) {
      throw new Error("Ese héroe no puede ayudar en esta huida");
    }
  }

  const check = enemy ? resolveCheck({ kind: "check", character: sheet, stat: "AGI", difficulty: enemy.def, helpedBy }, dice,
    pinnedCheckOptions(state.run).natural20Passes) : null;
  const escaped = check?.success ?? true;
  let retaliation: AttackOutcome | null = null;
  let attackBlocked = false;
  if (!escaped && enemy) {
    const attacker = { actorKind: "monster", sheet: enemy } as const;
    const inMelee = local.deferredEngagementTarget !== actorId;
    attackBlocked = hasStun(attacker) || combatDistance(enemy.zone, sheet.zone, inMelee) !== 0;
    if (!attackBlocked) {
      retaliation = resolveAttack({ kind: "attack", attacker, target: actor, engaged: inMelee,
        disadvantage: fight.dodging.has(actorId) }, dice);
    }
  }
  const retreated = escaped && turn.order.every(({ id, active }) => !active || id === actorId || id === carryId || !state.party.has(id));
  return {
    kind: "flee_resolved", actorId, ...(carryId && { carryId }), position: { sceneId: scene.id, exitId, destinationId: exit.to },
    enemyId: enemy?.id ?? null, escaped, check, retaliation, attackBlocked, retreated,
  };
}

export function applyFlee(state: Projection, event: RuleEvent) {
  const result = event.payload.outcome as FleeOutcome;
  if ((event.type === "combat_fled") !== result.retreated) throw new Error("Retreat event does not match the escape");
  const session = state.sessions.get(event.sessionId)!;
  const local = localActions(state, event.sessionId);
  const { actorId, carryId, check, position, retaliation } = result;
  spendAction(local, actorId);
  if (check?.helpedBy) spendAction(local, check.helpedBy, true);
  if (retaliation) {
    const player = state.party.get(actorId)!;
    player.sheet = { ...retaliation.target.sheet, zone: characterSheetSchema.parse(player.sheet).zone };
  }
  if (!result.escaped) return;
  for (const id of carryId ? [actorId, carryId] : [actorId]) {
    (session.escapePositions ??= new Map()).set(id, position);
    clearEngagements(local, id);
    local.positions.delete(id);
    if (session.combat?.order.some((entry) => entry.id === id && entry.active)) {
      session.combat = leaveCombat(session.combat, { id, reason: "fled" });
      session.initiative = session.initiative.filter((entry) => entry !== id);
    }
  }
  if (result.retreated) {
    local.engagements.clear();
    delete local.deferredEngagementTarget;
    delete session.combat;
    session.initiative = [];
  }
}

export function applyEscapeCombat(state: Projection, event: Exclude<CanonEvent, { type: "run_started" }>) {
  if (state.run.ruleset.id !== D20_RULESET_ID) return;
  const session = state.sessions.get(event.sessionId)!;
  if (event.type === "combat_started") delete session.escapePositions;
  if (event.type === "combatant_joined") session.escapePositions?.delete(event.payload.id);
  if (event.type === "combatant_joined" || event.type === "combatant_left") {
    session.initiative = session.initiative.filter((id) => !session.escapePositions?.has(id));
  }
  if (event.type === "rule_resolved" && event.payload.action === "roll_initiative") {
    session.escapeCombat = { dodging: new Set() };
  }
  const fight = session.escapeCombat;
  if (!fight || !session.combat) return;
  if (event.type === "turn_started") {
    fight.dodging.delete(event.payload.actor);
  } else if (event.type === "rule_resolved") {
    const outcome = event.payload.outcome as D20Outcome;
    const local = localActions(state, event.sessionId);
    const update = (actor?: Combatant | null) => {
      if (actor?.actorKind === "monster" && !usesActionPolicy(event.payload)) local.monsters.set(actor.sheet.id, actor.sheet);
    };
    switch (outcome.kind) {
      case "moved":
        update(outcome.actor);
        if (outcome.action === "step") {
          const id = outcome.actor.sheet.id;
          clearEngagements(local, id);
          if (outcome.engageTargetId) {
            local.engagements.set(id, outcome.engageTargetId);
            if (outcome.deferredEngagement) local.deferredEngagementTarget = outcome.engageTargetId;
          }
        }
        break;
      case "turn_started": {
        update(outcome.actor);
        if (!usesActionPolicy(event.payload)) applyTurnStun(local, outcome.actor.sheet.id, outcome.losesAction);
        break;
      }
      case "condition_updated": update(outcome.target); break;
      case "attack_resolved":
        update(outcome.target);
        if (outcome.special) local.monsters.set(outcome.attackerId, outcome.special.attacker);
        spendAction(local, outcome.attackerId);
        break;
      case "acted":
        update(outcome.actor);
        update(outcome.target);
        if (!usesActionPolicy(event.payload)) spendAction(local, outcome.actor.sheet.id);
        if (outcome.check?.helpedBy) spendAction(local, outcome.check.helpedBy, true);
        break;
      case "check_resolved":
        spendAction(local, outcome.actorId);
        if (outcome.helpedBy) spendAction(local, outcome.helpedBy, true);
        break;
      case "dodged":
        fight.dodging.add(outcome.actorId);
        spendAction(local, outcome.actorId);
        break;
      case "skill_used": update(outcome.target); spendAction(local, outcome.actor.id); break;
      case "item_used": spendAction(local, outcome.actor.id); break;
      case "medicina_revive_resolved": spendAction(local, outcome.check.actorId); break;
    }
  }
}
