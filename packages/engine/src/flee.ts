import { idSchema } from "@astarion/package-schema";
import { z } from "zod";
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
import { characterSheetSchema, initiativeProposalSchema } from "./rulesets/d20/schemas.js";
import type { Combatant, MonsterSheet } from "./rulesets/d20/schemas.js";
import { projectScene } from "./scenes.js";
import { leaveCombat } from "./turns.js";

const fleeArgsSchema = z.strictObject({ actorId: idSchema, exitId: idSchema, helpedBy: idSchema.optional() });

type EscapePosition = { sceneId: string; exitId: string; destinationId: string };
type EscapeCombat = {
  monsters: Map<string, MonsterSheet>;
  engagements: [string, string][];
  deferredTarget: string | null;
  round: number;
  spent: Map<string, "action" | "help">;
  deferredStuns: Set<string>;
  dodging: Set<string>;
};

export type EscapeState = {
  escapeCombat?: EscapeCombat;
  escapePositions?: Map<string, EscapePosition>;
};

type FleeOutcome = {
  kind: "flee_resolved";
  actorId: string;
  position: EscapePosition;
  enemyId: string | null;
  escaped: boolean;
  check: CheckOutcome | null;
  retaliation: AttackOutcome | null;
  attackBlocked: boolean;
  retreated: boolean;
};

type RuleEvent = Extract<CanonEvent, { type: "rule_resolved" | "combat_fled" }>;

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
  const { actorId, exitId, helpedBy } = fleeArgsSchema.parse(rule.args);
  const session = state.sessions.get(sessionId);
  const turn = session?.combat;
  const fight = session?.escapeCombat;
  const active = (id: string) => turn?.order.some((entry) => entry.active && entry.id === id);
  const hero = (id: string) => characterSheetSchema.safeParse(state.party.get(id)?.sheet).data;
  const sheet = hero(actorId);
  if (!turn || !fight || !sheet || turn.actor !== actorId || !active(actorId)) {
    throw new Error("Huir requiere el turno de un héroe que siga en combate");
  }
  const actor = { actorKind: "character", sheet } as const;
  if (!isStanding(actor) || hasStun(actor) || fight.spent.has(actorId) || fight.deferredStuns.has(actorId)) {
    throw new Error("No le queda una acción para huir");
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
    const enemy = fight.monsters.get(id);
    return active && enemy && enemy.hp > 0 ? [{ enemy, order }] : [];
  });
  for (const { enemy } of enemies) {
    const restriction = enemy.isBoss ? enemy.escapeRestriction : undefined;
    if (restriction?.exitIds.includes(exitId)) throw new Error(`Salida bloqueada: ${restriction.cue}`);
  }

  const engaged = (a: string, b: string) => fight.engagements.some((pair) => pair.includes(a) && pair.includes(b));
  const enemy = enemies.filter(({ enemy }) => engaged(actorId, enemy.id))
    .sort((a, b) => b.enemy.agi - a.enemy.agi || a.order - b.order
      || (a.enemy.id < b.enemy.id ? -1 : a.enemy.id > b.enemy.id ? 1 : 0))[0]?.enemy;

  if (helpedBy) {
    const helper = hero(helpedBy);
    const assisting = helper ? { actorKind: "character", sheet: helper } as const : null;
    if (!enemy || helpedBy === actorId || !active(helpedBy) || !assisting || !isStanding(assisting)
      || hasStun(assisting) || fight.spent.has(helpedBy) || fight.deferredStuns.has(helpedBy)
      || (assisting.sheet.zone !== sheet.zone && !engaged(helpedBy, enemy.id))) {
      throw new Error("Ese héroe no puede ayudar en esta huida");
    }
  }

  const check = enemy ? resolveCheck({ kind: "check", character: sheet, stat: "AGI", difficulty: enemy.def, helpedBy }, dice) : null;
  const escaped = check?.success ?? true;
  let retaliation: AttackOutcome | null = null;
  let attackBlocked = false;
  if (!escaped && enemy) {
    const attacker = { actorKind: "monster", sheet: enemy } as const;
    const inMelee = fight.deferredTarget !== actorId;
    attackBlocked = hasStun(attacker) || combatDistance(enemy.zone, sheet.zone, inMelee) !== 0;
    if (!attackBlocked) {
      retaliation = resolveAttack({ kind: "attack", attacker, target: actor, engaged: inMelee,
        disadvantage: fight.dodging.has(actorId) }, dice);
    }
  }
  const retreated = escaped && turn.order.every(({ id, active }) => !active || id === actorId || !state.party.has(id));
  return {
    kind: "flee_resolved", actorId, position: { sceneId: scene.id, exitId, destinationId: exit.to },
    enemyId: enemy?.id ?? null, escaped, check, retaliation, attackBlocked, retreated,
  };
}

export function applyFlee(state: Projection, event: RuleEvent) {
  const result = event.payload.outcome as FleeOutcome;
  if ((event.type === "combat_fled") !== result.retreated) throw new Error("Retreat event does not match the escape");
  const session = state.sessions.get(event.sessionId)!;
  const fight = session.escapeCombat!;
  const { actorId, check, position, retaliation } = result;
  fight.spent.set(actorId, "action");
  if (check?.helpedBy) fight.spent.set(check.helpedBy, "help");
  if (retaliation) state.party.get(actorId)!.sheet = retaliation.target.sheet;
  if (!result.escaped) return;
  (session.escapePositions ??= new Map()).set(actorId, position);
  fight.engagements = fight.engagements.filter((pair) => !pair.includes(actorId));
  if (result.retreated) {
    delete session.combat;
    session.initiative = [];
  } else {
    session.combat = leaveCombat(session.combat!, { id: actorId, reason: "fled" });
    session.initiative = session.initiative.filter((id) => id !== actorId);
  }
}

export function applyEscapeCombat(state: Projection, event: Exclude<CanonEvent, { type: "run_started" }>) {
  if (state.run.ruleset.id !== D20_RULESET_ID) return;
  const session = state.sessions.get(event.sessionId)!;
  if (event.type === "combat_started" || event.type === "combatant_joined") {
    const ids = event.type === "combat_started" ? event.payload.order.map(({ id }) => id) : [event.payload.id];
    for (const id of ids) session.escapePositions?.delete(id);
  }
  if (event.type === "combatant_joined" || event.type === "combatant_left") {
    session.initiative = session.initiative.filter((id) => !session.escapePositions?.has(id));
  }
  if (event.type === "rule_resolved" && event.payload.action === "roll_initiative") {
    const initiative = initiativeProposalSchema.parse({ kind: "roll_initiative", ...event.payload.args });
    session.escapeCombat = {
      monsters: new Map(initiative.combatants.flatMap(({ monster }) => monster ? [[monster.id, monster]] : [])),
      engagements: [], deferredTarget: null, round: 1, spent: new Map(), deferredStuns: new Set(), dodging: new Set(),
    };
  }
  const fight = session.escapeCombat;
  if (!fight || !session.combat) return;
  if (event.type === "turn_started") {
    if (event.payload.round !== fight.round) {
      fight.spent.clear();
      fight.round = event.payload.round;
    }
    fight.dodging.delete(event.payload.actor);
    fight.deferredTarget = null;
  } else if (event.type === "combatant_left") {
    fight.engagements = fight.engagements.filter((pair) => !pair.includes(event.payload.id));
  } else if (event.type === "rule_resolved") {
    const outcome = event.payload.outcome as D20Outcome;
    const update = (actor?: Combatant | null) => {
      if (actor?.actorKind === "monster") fight.monsters.set(actor.sheet.id, actor.sheet);
    };
    switch (outcome.kind) {
      case "moved":
        update(outcome.actor);
        if (outcome.action === "step") {
          const id = outcome.actor.sheet.id;
          fight.engagements = fight.engagements.filter((pair) => !pair.includes(id));
          if (outcome.engageTargetId) {
            fight.engagements.push([id, outcome.engageTargetId]);
            if (outcome.deferredEngagement) fight.deferredTarget = outcome.engageTargetId;
          }
        }
        break;
      case "turn_started": {
        update(outcome.actor);
        const id = outcome.actor.sheet.id;
        const spentHelping = fight.spent.get(id) === "help";
        const deferredStun = fight.deferredStuns.delete(id);
        if (outcome.losesAction && (spentHelping || deferredStun)) fight.deferredStuns.add(id);
        if ((outcome.losesAction || deferredStun) && !spentHelping) fight.spent.set(id, "action");
        break;
      }
      case "condition_updated": update(outcome.target); break;
      case "attack_resolved":
        update(outcome.target);
        if (outcome.special) fight.monsters.set(outcome.attackerId, outcome.special.attacker);
        fight.spent.set(outcome.attackerId, "action");
        break;
      case "acted":
        update(outcome.actor);
        update(outcome.target);
        fight.spent.set(outcome.actor.sheet.id, "action");
        if (outcome.check?.helpedBy) fight.spent.set(outcome.check.helpedBy, "help");
        break;
      case "check_resolved":
        fight.spent.set(outcome.actorId, "action");
        if (outcome.helpedBy) fight.spent.set(outcome.helpedBy, "help");
        break;
      case "dodged":
        fight.dodging.add(outcome.actorId);
        fight.spent.set(outcome.actorId, "action");
        break;
      case "skill_used": update(outcome.target); fight.spent.set(outcome.actor.id, "action"); break;
      case "item_used": fight.spent.set(outcome.actor.id, "action"); break;
      case "medicina_revive_resolved": fight.spent.set(outcome.check.actorId, "action"); break;
    }
  }
}
