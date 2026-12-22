import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import type { Dice } from "../../dice.js";
import type { JsonValue, Ruleset, SystemContext } from "../../ruleset.js";
import { actions } from "./schemas.js";
import type { Attribute, Character } from "./schemas.js";

export { ATTRIBUTES, characterSchema } from "./schemas.js";
export type { Attribute, Character } from "./schemas.js";

type Turn = { initiative: { id: string; initiative: number }[]; actor: string | null; spentAction: boolean };
export type D10State = { actors: Record<string, Character>; turns: Record<string, Turn> };
type Proposal = { action: string; args: Record<string, JsonValue> };
type Term = { label: string; value: number };
type RollInput = { advantage?: boolean; disadvantage?: boolean; useInspiration?: true; modifier?: number };
type Trait = { skillId?: string; attribute?: Attribute; modifier?: number };

export const WOUNDED_PENALTY = -2;

const ATTRIBUTE_LABELS: Record<Attribute, string> = {
  body: "Cuerpo", reflex: "Reflejos", mind: "Mente", will: "Voluntad", presence: "Presencia",
};

const get = <T>(record: Record<string, T>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;
const freshTurn = (initiative: Turn["initiative"]): Turn => ({ initiative, actor: null, spentAction: false });

export function d10State(value: JsonValue): D10State {
  return value === null ? { actors: {}, turns: {} } : value as D10State;
}

/** At or below half HP a standing actor takes the wounded penalty on every roll. */
export const wounded = (actor: Character) => actor.hp > 0 && actor.hp * 2 <= actor.maxHp;
const incapacitated = (actor: Character) => actor.hp === 0 || actor.dead;

function combatant(state: D10State, id: string): Character {
  const actor = get(state.actors, id);
  if (!actor) throw new Error(`Unknown d10 actor: ${id}`);
  return actor;
}

function active(actor: Character) {
  if (incapacitated(actor)) throw new Error(`${actor.id} is ${actor.dead ? "dead" : "down"}`);
}

function canUseAction(actor: Character, context: SystemContext, turn?: Turn) {
  active(actor);
  if (context.combat && (context.combat.actor !== actor.id || turn?.actor !== actor.id || turn.spentAction
    || !context.combat.order.some((entry) => entry.id === actor.id && entry.active))) {
    throw new Error(`${actor.id} has no action available on this turn`);
  }
}

function spendInspiration(actor: Character, use: boolean | undefined, context: SystemContext) {
  if (!use) return actor;
  if (!context.checks.inspirationCap || !actor.inspiration) throw new Error(`${actor.id} has no inspiration to spend`);
  return { ...actor, inspiration: actor.inspiration - 1 };
}

function traitTerms(actor: Character, { skillId, attribute, modifier = 0 }: Trait): Term[] {
  const skill = skillId === undefined ? undefined : get(actor.skills, skillId);
  if (skillId !== undefined && !skill) throw new Error(`${actor.id} has no skill ${skillId}`);
  const base = attribute ?? skill!.attribute;
  return [
    { label: base, value: actor.attributes[base] },
    { label: "skill", value: skill?.rank ?? 0 },
    { label: "situation", value: modifier },
    { label: "wounded", value: wounded(actor) ? WOUNDED_PENALTY : 0 },
  ].filter(({ value }) => value !== 0);
}

/**
 * Rolls 1d10 plus the terms. A natural 10 explodes (roll another d10 and add it); a natural 1 fumbles
 * (roll another d10 and subtract it). Advantage rolls 2d10 and keeps the higher before either applies.
 */
export function rollD10(dice: Dice, roller: string, label: string, terms: Term[], advantage?: boolean, disadvantage?: boolean) {
  const keep = !advantage === !disadvantage ? undefined : advantage ? "highest" : "lowest";
  const { faces, total } = dice.roll({ roller, label, count: keep ? 2 : 1, sides: 10, ...(keep && { keep }), terms });
  if (keep && !faces) throw new Error("Advantage or disadvantage requires individual dice");
  const face = keep === "highest" ? Math.max(...faces!) : keep === "lowest" ? Math.min(...faces!) : total;
  const extra = face === 10 || face === 1
    ? dice.roll({ roller, label: `${label} ${face === 10 ? "explosion" : "fumble"}`, count: 1, sides: 10, terms: [] }).total
    : null;
  const bonus = terms.reduce((sum, { value }) => sum + value, 0);
  return {
    faces, face, extra, total: face + (face === 1 ? -extra! : extra ?? 0) + bonus,
    mode: keep === "highest" ? "advantage" : keep === "lowest" ? "disadvantage" : "normal",
    critical: face === 10, fumble: face === 1,
  };
}

function traitRoll(dice: Dice, actor: Character, label: string, input: RollInput & Trait, extra: Term[] = []) {
  return rollD10(dice, actor.id, label, [...traitTerms(actor, input), ...extra],
    input.advantage || input.useInspiration, input.disadvantage);
}

function rewardFailure(actor: Character, failed: boolean, context: SystemContext) {
  const inspirationGranted = failed && actor.kind === "character" && actor.inspiration < context.checks.inspirationCap;
  return { inspirationGranted, actor: inspirationGranted ? { ...actor, inspiration: actor.inspiration + 1 } : actor };
}

/** Monsters die at 0 HP. A character goes down at 0 and dies from any further damage or from overflow of a full HP track. */
export function applyDamage(actor: Character, amount: number): Character {
  if (actor.dead || amount === 0) return actor;
  const hp = Math.max(0, actor.hp - amount);
  const dead = hp === 0 && (actor.kind === "monster" || actor.hp === 0 || amount - actor.hp >= actor.maxHp);
  return { ...actor, hp, dead };
}

function attack(input: z.infer<typeof actions.attack>, state: D10State, dice: Dice, context: SystemContext, turn?: Turn): JsonValue {
  const attacker = combatant(state, input.actorId);
  const target = combatant(state, input.targetId);
  canUseAction(attacker, context, turn);
  if (target.dead) throw new Error(`${target.id} cannot be targeted`);
  if (context.combat && !context.combat.order.some(({ id, active }) => id === target.id && active)) {
    throw new Error(`${target.id} is not an active combatant`);
  }
  const profile = get(attacker.attacks, input.attackId);
  if (!profile) throw new Error(`Unknown attack: ${input.attackId}`);
  const actor = spendInspiration(attacker, input.useInspiration, context);
  const roll = traitRoll(dice, actor, input.attackId, { ...input, skillId: profile.skillId, attribute: profile.attribute },
    profile.bonus ? [{ label: "weapon", value: profile.bonus }] : []);
  const hit = !roll.fumble && roll.total >= target.defense;
  if (!hit) return { kind: "attack", roll, defense: target.defense, hit, critical: false, updates: [actor] };
  const { count, sides, flat } = profile.damage;
  const raw = Math.max(0, (count ? dice.roll({
    roller: actor.id, label: `${input.attackId} damage`, count, sides, terms: [{ label: "damage modifier", value: flat }],
  }).total : 0) + flat);
  const soaked = roll.critical ? 0 : Math.min(raw, target.armor);
  const injured = applyDamage(target.id === actor.id ? actor : target, raw - soaked);
  return { kind: "attack", roll, defense: target.defense, hit, critical: roll.critical, raw, soaked, amount: raw - soaked,
    updates: target.id === actor.id ? [injured] : [actor, injured] };
}

function resolve({ action, args }: Proposal, dice: Dice, revision = 0, context?: SystemContext): JsonValue {
  if (!context) throw new Error("d10 rules require a canon system context");
  if (revision !== 0) throw new Error(`Unsupported d10 action revision: ${revision}`);
  const state = d10State(context.state);
  const turn = get(state.turns, context.sessionId);
  switch (action) {
    case "create_character": {
      const { character } = actions.create_character.parse(args);
      if (get(state.actors, character.id)) throw new Error(`Duplicate d10 actor: ${character.id}`);
      const hp = character.hp ?? character.maxHp;
      const actor: Character = { ...character, hp, dead: hp === 0 && character.kind === "monster", inspiration: 0 };
      return { kind: action, updates: [actor] };
    }
    case "check": {
      const input = actions.check.parse(args);
      const actor = spendInspiration(combatant(state, input.actorId), input.useInspiration, context);
      active(actor);
      const roll = traitRoll(dice, actor, input.skillId ?? input.attribute!, input);
      const success = roll.total >= input.difficulty || (context.checks.natural20Passes && roll.critical);
      const reward = rewardFailure(actor, !success, context);
      return { kind: action, roll, difficulty: input.difficulty, success,
        inspirationGranted: reward.inspirationGranted, updates: [reward.actor] };
    }
    case "opposed_check": {
      const input = actions.opposed_check.parse(args);
      if (input.opponent.actorId === input.actorId) throw new Error("An opposed check needs two actors");
      const actor = spendInspiration(combatant(state, input.actorId), input.useInspiration, context);
      const opponent = combatant(state, input.opponent.actorId);
      active(actor);
      active(opponent);
      const roll = traitRoll(dice, actor, input.skillId ?? input.attribute!, input);
      const resisted = traitRoll(dice, opponent, input.opponent.skillId ?? input.opponent.attribute!, input.opponent);
      const success = roll.total > resisted.total;
      const reward = rewardFailure(actor, !success, context);
      return { kind: action, roll, opposed: resisted, success, inspirationGranted: reward.inspirationGranted, updates: [reward.actor] };
    }
    case "attack": return attack(actions.attack.parse(args), state, dice, context, turn);
    case "damage": {
      const { targetId, amount, ignoreArmor } = actions.damage.parse(args);
      const target = combatant(state, targetId);
      const soaked = ignoreArmor ? 0 : Math.min(amount, target.armor);
      return { kind: action, raw: amount, soaked, amount: amount - soaked, updates: [applyDamage(target, amount - soaked)] };
    }
    case "heal": {
      const { targetId, amount } = actions.heal.parse(args);
      const actor = combatant(state, targetId);
      return { kind: action, updates: [actor.dead ? actor : { ...actor, hp: Math.min(actor.maxHp, actor.hp + amount) }] };
    }
    case "roll_initiative": {
      const { actors } = actions.roll_initiative.parse(args);
      if (context.combat || new Set(actors).size !== actors.length) throw new Error("Initiative requires distinct actors outside combat");
      const rolls = actors.map((id) => {
        const actor = combatant(state, id);
        if (actor.dead) throw new Error(`${id} is dead`);
        const terms = [{ label: "reflex", value: actor.attributes.reflex }, { label: "wounded", value: wounded(actor) ? WOUNDED_PENALTY : 0 }]
          .filter(({ value }) => value !== 0);
        const { total } = dice.roll({ roller: id, label: "initiative", count: 1, sides: 10, terms });
        return { id, initiative: terms.reduce((sum, { value }) => sum + value, total) };
      });
      return { kind: action, initiative: [...rolls].sort((a, b) => b.initiative - a.initiative), rolls };
    }
    default: throw new Error(`Unknown d10 action: ${action}`);
  }
}

export const d10Ruleset = {
  id: "astarion-d10",
  version: "1.0.0",
  resolve,
  system: {
    defaultChecks: { natural20Passes: false, inspirationCap: 0 },
    table: {
      label: "Astarion 1d10",
      die: 10,
      instructions: 'Para una prueba, usá systemAction:{action:"check",args:{attribute:"mind",difficulty:12}}; para un ataque elegí attackId.',
      actions: { check: actions.check, opposed_check: actions.opposed_check, attack: actions.attack },
      offensiveActions: ["attack"],
      starter(id, name) {
        return { character: { id, name, attributes: { body: 6, reflex: 6, mind: 6, will: 5, presence: 5 }, defense: 12, maxHp: 10,
          attacks: { strike: { damage: { count: 1, sides: 6 } } } } };
      },
      creature(id, name) {
        return { character: { id, name, kind: "monster", attributes: { body: 5, reflex: 5, mind: 4, will: 4, presence: 4 },
          defense: 10, maxHp: 8, attacks: { strike: { damage: { count: 1, sides: 6 } } } } };
      },
      sheets(state) {
        return Object.values(d10State(state.systemState ?? null).actors).map((actor) => ({
          id: actor.id, name: actor.name, kind: actor.kind, job: "Aventurero", level: 1,
          hp: actor.hp, maxHp: actor.maxHp, defense: actor.defense, defenseLabel: "DEF", inspiration: actor.inspiration, dead: actor.dead,
          attributes: Object.entries(actor.attributes).map(([id, value]) => ({ id, label: ATTRIBUTE_LABELS[id as Attribute], value })),
          facts: [{ label: "Armadura", value: String(actor.armor) }], resources: [],
          conditions: actor.dead ? ["Muerto"] : wounded(actor) ? ["Herido"] : [], actions: Object.keys(actor.attacks),
        }));
      },
      turn(state, sessionId) { return d10State(state).turns[sessionId]; },
      enemyAction(actor, target) {
        const attackId = actor.actions[0];
        return attackId ? { action: "attack", args: { actorId: actor.id, targetId: target.id, attackId } } : undefined;
      },
    },
    reduce(event, context) {
      const { actors, turns } = d10State(context.state);
      const { sessionId } = context;
      const turn = get(turns, sessionId);
      switch (event.type) {
        case "rule_resolved": {
          const { updates, initiative } = event.payload.outcome as { updates?: Character[]; initiative?: Turn["initiative"] };
          const nextActors = { ...actors, ...Object.fromEntries((updates ?? []).map((actor) => [actor.id, actor])) };
          const nextTurn = initiative ? freshTurn(initiative) : turn && {
            ...turn, spentAction: turn.spentAction || (context.combat !== undefined && event.payload.action === "attack"),
          };
          return { actors: nextActors, turns: nextTurn ? { ...turns, [sessionId]: nextTurn } : turns };
        }
        case "combat_started": {
          if (!turn || !isDeepStrictEqual(event.payload.order, turn.initiative)) throw new Error("Combat requires recorded d10 initiative order");
          return { actors, turns: { ...turns, [sessionId]: { ...freshTurn(turn.initiative), actor: event.payload.resume?.actor ?? null } } };
        }
        case "turn_started": {
          if (!turn) throw new Error("Combat requires recorded d10 initiative order");
          return { actors, turns: { ...turns, [sessionId]: { ...turn, actor: event.payload.actor, spentAction: false } } };
        }
        case "combatant_joined": {
          combatant({ actors, turns }, event.payload.id);
          return context.state;
        }
        case "combatant_left": return context.state;
        case "combat_ended": {
          const remaining = { ...turns };
          delete remaining[sessionId];
          return { actors, turns: remaining };
        }
      }
    },
  },
} satisfies Ruleset;
