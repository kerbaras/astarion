import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import type { Dice } from "../../dice.js";
import type { JsonValue, Ruleset, SystemContext } from "../../ruleset.js";
import { applyDamage, conditionImmune, d20, freshDeath, has, heal, incapacitated, maxHp, modifier, proficiency } from "./mechanics.js";
import { actions, SKILL_ABILITIES } from "./schemas.js";
import { dnd5eCatalog, fromDnd5eMonster, withDnd5eClass } from "./catalog.js";
import type { Ability, Character, Condition, DamageType } from "./schemas.js";

/** The danger tier a place needs to hold a creature of this challenge rating: up to CR 1/2, 1, 2 and 5, then anything. */
const challengeTier = (cr: number) => [0.5, 1, 2, 5].findIndex((most) => cr <= most) + 1 || 5;

export { abilityModifier, proficiencyBonus } from "./mechanics.js";
export { dnd5eCatalog, fromDnd5eMonster, withDnd5eClass } from "./catalog.js";
export { ABILITIES, characterSchema, CONDITIONS, DAMAGE_TYPES, SKILL_ABILITIES } from "./schemas.js";
export type { Ability, Character, Condition, DamageType } from "./schemas.js";

type Turn = {
  initiative: { id: string; initiative: number }[];
  actor: string | null;
  spentAction: boolean;
  pendingDeathSave: boolean;
};
export type Dnd5eState = { actors: Record<string, Character>; turns: Record<string, Turn> };
type Proposal = { action: string; args: Record<string, JsonValue> };

const get = <T>(record: Record<string, T>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;
const freshTurn = (initiative: Turn["initiative"]): Turn =>
  ({ initiative, actor: null, spentAction: false, pendingDeathSave: false });

export function dnd5eState(value: JsonValue): Dnd5eState {
  return value === null ? { actors: {}, turns: {} } : value as Dnd5eState;
}

function combatant(state: Dnd5eState, id: string): Character {
  const actor = get(state.actors, id);
  if (!actor) throw new Error(`Unknown 5e actor: ${id}`);
  return actor;
}

function active(actor: Character) {
  if (incapacitated(actor)) throw new Error(`${actor.id} is incapacitated`);
}

function canUseAction(actor: Character, context: SystemContext, turn?: Turn) {
  active(actor);
  if (context.combat && (context.combat.actor !== actor.id || turn?.actor !== actor.id || turn.spentAction
    || !context.combat.order.some((entry) => entry.id === actor.id && entry.active))) {
    throw new Error(`${actor.id} has no action available on this turn`);
  }
}

function dying(actor: Character) {
  return actor.hp === 0 && !actor.death.stable && !actor.death.dead;
}

function spendInspiration(actor: Character, use: boolean | undefined, context: SystemContext) {
  if (!use) return actor;
  if (!context.checks.inspirationCap || !actor.inspiration) throw new Error(`${actor.id} has no inspiration to spend`);
  return { ...actor, inspiration: actor.inspiration - 1 };
}

function attack(
  input: z.infer<typeof actions.attack>, state: Dnd5eState, dice: Dice, context: SystemContext, turn: Turn | undefined,
) {
  const { actorId, targetId, attackId, distance, cover, useInspiration } = input;
  const attacker = combatant(state, actorId);
  const target = combatant(state, targetId);
  canUseAction(attacker, context, turn);
  if (target.death.dead || cover === "total") throw new Error(`${target.id} cannot be targeted`);
  if (context.combat && !context.combat.order.some(({ id, active }) => id === target.id && active)) {
    throw new Error(`${target.id} is not an active combatant`);
  }
  if (input.targetIsCharmer && has(attacker, "charmed")) throw new Error(`${attacker.id} is charmed by ${target.id}`);
  const attack = get(attacker.attacks, attackId);
  if (!attack) throw new Error(`Unknown attack: ${attackId}`);
  const normalRange = attack.kind === "melee" ? attack.reach ?? 5 : attack.range?.[0] ?? 30;
  const longRange = attack.kind === "ranged" ? attack.range?.[1] ?? normalRange : normalRange;
  if (distance > longRange) throw new Error(`${target.id} is out of range`);
  const actor = spendInspiration(attacker, useInspiration, context);
  const close = distance <= 5;
  const bonus = modifier(actor, attack.ability) + (attack.proficient ? proficiency(actor) : 0) + attack.bonus;
  const attackerSeesTarget = input.attackerSeesTarget ?? (!has(actor, "blinded") && !has(target, "invisible"));
  const targetSeesAttacker = input.targetSeesAttacker ?? (!has(target, "blinded") && !has(actor, "invisible"));
  const roll = d20(dice, actor.id, attackId, bonus,
    input.advantage || useInspiration || !targetSeesAttacker || has(target, "paralyzed", "petrified", "restrained", "stunned", "unconscious")
      || (close && has(target, "prone")),
    input.disadvantage || !attackerSeesTarget || has(actor, "poisoned", "prone", "restrained") || actor.exhaustion >= 3
      || (has(actor, "frightened") && input.fearVisible) || (!close && has(target, "prone"))
      || (attack.kind === "ranged" && (input.hostileNearby || (close && !incapacitated(target) && targetSeesAttacker) || distance > normalRange)));
  const ac = target.ac + (cover === "half" ? 2 : cover === "three_quarters" ? 5 : 0);
  const hit = roll.face !== 1 && (roll.face === 20 || roll.total >= ac);
  const critical = hit && (roll.face === 20 || (close && has(target, "paralyzed", "unconscious")));
  if (!hit) return { kind: "attack", roll, ac, hit, critical, updates: [actor] };
  const components = attack.damage.map(({ type, dice: spec, flat, addAbility }) => {
    const mod = (flat ?? 0) + (addAbility ? modifier(actor, attack.ability) : 0);
    const rolled = spec ? dice.roll({
      roller: actor.id, label: `${type} damage`, count: spec.count * (critical ? 2 : 1), sides: spec.sides,
      terms: [{ label: "damage modifier", value: mod }],
    }).total : 0;
    return { type, amount: Math.max(0, rolled + mod) };
  });
  const { target: injured, ...damage } = applyDamage(targetId === actorId ? actor : target, components, attack.magical, critical);
  return { kind: "attack", roll, ac, hit, critical, ...damage, updates: targetId === actorId ? [injured] : [actor, injured] };
}

function resolve({ action, args }: Proposal, dice: Dice, revision = 0, context?: SystemContext): JsonValue {
  if (!context) throw new Error("5e rules require a canon system context");
  if (revision !== 0) throw new Error(`Unsupported 5e action revision: ${revision}`);
  const state = dnd5eState(context.state);
  const turn = get(state.turns, context.sessionId);
  switch (action) {
    case "create_character": {
      const { character } = actions.create_character.parse(args);
      if (get(state.actors, character.id)) throw new Error(`Duplicate 5e actor: ${character.id}`);
      const actor: Character = { ...character, hp: character.hp ?? character.maxHp, death: freshDeath(), inspiration: 0 };
      actor.hp = Math.min(actor.hp, maxHp(actor));
      if (actor.exhaustion === 6 || (actor.hp === 0 && !(actor.deathSaves ?? actor.kind === "character"))) {
        actor.hp = 0;
        actor.death.dead = true;
      }
      return { kind: action, updates: [actor] };
    }
    case "check": {
      const input = actions.check.parse(args);
      const actor = spendInspiration(combatant(state, input.actorId), input.useInspiration, context);
      active(actor);
      const ability = input.ability ?? SKILL_ABILITIES[input.skill!];
      const bonus = modifier(actor, ability) + (input.skill ? (actor.skills[input.skill] ?? 0) * proficiency(actor) : 0);
      const advantage = Boolean(input.advantage || input.useInspiration);
      const disadvantage = Boolean(input.disadvantage || actor.exhaustion >= 1 || has(actor, "poisoned")
        || (has(actor, "frightened") && input.fearVisible));
      const automaticFailure = (input.sense === "sight" && has(actor, "blinded")) || (input.sense === "hearing" && has(actor, "deafened"));
      if (input.useInspiration && (input.passive || automaticFailure)) throw new Error("Inspiration requires rolling");
      const roll = input.passive || automaticFailure ? null : d20(dice, actor.id, input.skill ?? ability, bonus, advantage, disadvantage);
      const total = automaticFailure ? null : roll?.total ?? 10 + bonus + (advantage === disadvantage ? 0 : advantage ? 5 : -5);
      const success = total !== null && (total >= input.dc || (context.checks.natural20Passes && roll?.face === 20));
      const inspirationGranted = Boolean(roll && !success && actor.kind === "character" && actor.inspiration < context.checks.inspirationCap);
      return { kind: action, roll, total, success, inspirationGranted,
        updates: inspirationGranted ? [{ ...actor, inspiration: actor.inspiration + 1 }] : [actor] };
    }
    case "saving_throw": {
      const input = actions.saving_throw.parse(args);
      const actor = spendInspiration(combatant(state, input.actorId), input.useInspiration, context);
      if (actor.death.dead) throw new Error(`${actor.id} is dead`);
      const { ability } = input;
      const automaticFailure = (ability === "str" || ability === "dex") && has(actor, "paralyzed", "petrified", "stunned", "unconscious");
      if (input.useInspiration && automaticFailure) throw new Error("Inspiration requires rolling");
      const bonus = modifier(actor, ability) + (actor.saves.includes(ability) ? proficiency(actor) : 0);
      const roll = automaticFailure ? null : d20(dice, actor.id, `${ability} save`, bonus, input.advantage || input.useInspiration,
        input.disadvantage || (ability === "dex" && has(actor, "restrained")) || actor.exhaustion >= 3);
      return { kind: action, roll, success: roll !== null && roll.total >= input.dc, updates: [actor] };
    }
    case "attack": return attack(actions.attack.parse(args), state, dice, context, turn);
    case "damage": {
      const { targetId, damage, magical, critical } = actions.damage.parse(args);
      const { target, ...outcome } = applyDamage(combatant(state, targetId), damage, magical === true, critical === true);
      return { kind: action, ...outcome, updates: [target] };
    }
    case "heal":
    case "temporary_hp": {
      const { targetId, amount } = actions[action].parse(args);
      const actor = combatant(state, targetId);
      const target = action === "heal" ? heal(actor, amount)
        : actor.death.dead ? actor : { ...actor, tempHp: Math.max(actor.tempHp, amount) };
      return { kind: action, updates: [target] };
    }
    case "roll_initiative": {
      const { actors } = actions.roll_initiative.parse(args);
      if (context.combat || new Set(actors).size !== actors.length) throw new Error("Initiative requires distinct actors outside combat");
      const rolls = actors.map((id) => {
        const actor = combatant(state, id);
        if (actor.death.dead) throw new Error(`${id} is dead`);
        const roll = d20(dice, id, "initiative", modifier(actor, "dex"), false, actor.exhaustion > 0 || has(actor, "poisoned"));
        return { id, roll };
      });
      const initiative = rolls.map(({ id, roll }) => ({ id, initiative: roll.total })).sort((a, b) => b.initiative - a.initiative);
      return { kind: action, initiative, rolls };
    }
    case "death_save": {
      const input = actions.death_save.parse(args);
      let actor = spendInspiration(combatant(state, input.actorId), input.useInspiration, context);
      if (!dying(actor) || (context.combat && (!turn?.pendingDeathSave || turn.actor !== actor.id))) {
        throw new Error(`${actor.id} is not due a death save`);
      }
      const roll = d20(dice, actor.id, "death save", 0, input.advantage || input.useInspiration, input.disadvantage || actor.exhaustion >= 3);
      if (roll.face === 20) actor = heal(actor, 1);
      else {
        const death = { ...actor.death };
        if (roll.total >= 10) death.successes++;
        else death.failures = Math.min(3, death.failures + (roll.face === 1 ? 2 : 1));
        actor = { ...actor, death: death.successes === 3 ? { ...freshDeath(), stable: true } : { ...death, dead: death.failures === 3 } };
      }
      return { kind: action, roll, updates: [actor] };
    }
    case "condition": {
      const { targetId, condition, operation } = actions.condition.parse(args);
      const actor = combatant(state, targetId);
      const immune = operation === "apply" && conditionImmune(actor, condition);
      const conditions = immune ? actor.conditions : operation === "apply" ? [...new Set([...actor.conditions, condition])]
        : actor.conditions.filter((value) => value !== condition);
      return { kind: action, immune, updates: [{ ...actor, conditions }] };
    }
    case "exhaustion": {
      const { targetId, change } = actions.exhaustion.parse(args);
      const actor = combatant(state, targetId);
      const exhaustion = Math.max(0, Math.min(6, actor.exhaustion + change));
      const target = { ...actor, exhaustion };
      target.hp = exhaustion === 6 ? 0 : Math.min(target.hp, maxHp(target));
      if (exhaustion === 6) target.death = { ...freshDeath(), dead: true };
      return { kind: action, updates: [target] };
    }
    case "rest": {
      const input = actions.rest.parse(args);
      const actor = combatant(state, input.actorId);
      if (context.combat || incapacitated(actor)) throw new Error(`${actor.id} cannot rest now`);
      const restored = <T extends { max: number; remaining: number }>(pool: T): T => ({ ...pool, remaining: pool.max });
      const pools = <T extends { max: number; remaining: number }>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).map(([id, pool]) => [id, restored(pool)]));
      let target: Character = { ...actor, hitDice: actor.hitDice.map((pool) => ({ ...pool })), pactSlots: pools(actor.pactSlots),
        resources: Object.fromEntries(Object.entries(actor.resources).map(([id, resource]) => [id,
          input.kind === "long" || resource.recharge === "short" ? { ...resource, pool: restored(resource.pool) } : resource])) };
      if (input.kind === "long") {
        let recover = Math.max(1, Math.floor(actor.hitDice.reduce((sum, die) => sum + die.max, 0) / 2));
        const choices = input.hitDice ?? target.hitDice.flatMap((pool) => Array<number>(pool.max - pool.remaining).fill(pool.sides));
        if (input.hitDice && choices.length > recover) throw new Error("Too many hit dice recovered");
        for (const sides of choices) {
          if (recover === 0) break;
          const pool = target.hitDice.find((entry) => entry.sides === sides && entry.remaining < entry.max);
          if (!pool) throw new Error(`No spent d${sides} to recover`);
          pool.remaining++;
          recover--;
        }
        target.exhaustion = Math.max(0, target.exhaustion - 1);
        target = heal(target, maxHp(target));
        target.tempHp = 0;
        target.spellSlots = pools(actor.spellSlots);
      } else {
        for (const sides of input.hitDice ?? []) {
          const pool = target.hitDice.find((entry) => entry.sides === sides);
          if (!pool?.remaining) throw new Error(`No d${sides} hit dice remain`);
          const bonus = modifier(actor, "con");
          const { total } = dice.roll({ roller: actor.id, label: "hit die", count: 1, sides, terms: [{ label: "Constitution", value: bonus }] });
          pool.remaining--;
          target = heal(target, Math.max(0, total + bonus));
        }
      }
      return { kind: action, rest: input.kind, updates: [target] };
    }
    case "cast_spell": {
      const { actorId, spellId, level, slotLevel, pool = "spellSlots", targetId, distance, ability } = actions.cast_spell.parse(args);
      const actor = combatant(state, actorId);
      canUseAction(actor, context, turn);
      const slot = `${slotLevel ?? level}` as keyof Character["spellSlots"];
      let caster = actor;
      if (level === 0) {
        if (slotLevel !== undefined) throw new Error("A cantrip does not use a slot");
      } else {
        const available = actor[pool][slot];
        if ((slotLevel ?? level) < level || !available?.remaining) throw new Error(`No eligible level ${slot} spell slots remain`);
        caster = { ...actor, [pool]: { ...actor[pool], [slot]: { ...available, remaining: available.remaining - 1 } } };
      }
      const base = { actorId, spellId, level, ...(level > 0 && { slotLevel: Number(slot) }) };
      if (!targetId) return { ...base, kind: action, updates: [caster] };
      const spell = dnd5eCatalog.spells.find(({ id }) => id === spellId);
      if (!spell || spell.level !== level) throw new Error("Unknown catalog spell or incorrect level");
      if (spell.resolution !== "damage" && spellId !== "magic-missile") return { ...base, kind: action, updates: [caster] };
      const target = targetId === actorId ? caster : combatant(state, targetId);
      if (target.death.dead || (context.combat && !context.combat.order.some(({ id, active }) => id === targetId && active))) {
        throw new Error("Invalid spell target");
      }
      const range = Number(spell.range.match(/^(\d+) feet/)?.[1] ?? (spell.range === "Touch" ? 5 : NaN));
      if (!ability || distance === undefined || !Number.isFinite(range) || distance > range) {
        throw new Error("A direct spell requires a casting ability and a target in range");
      }
      if (spellId === "magic-missile") {
        const dart = dice.roll({ roller: actorId, label: spell.name, count: 1, sides: 4, terms: [] }).total + 1;
        const { target: injured, ...outcome } = applyDamage(target, [{ type: "force", amount: dart * (Number(slot) + 2) }], true, false);
        return { ...base, kind: action, hit: true, ...outcome, updates: targetId === actorId ? [injured] : [caster, injured] };
      }
      const damage = spell.damage.map(({ type, by, dice: scaled }) => {
        const limit = by === "character" ? actor.level : Number(slot);
        const key = Object.keys(scaled).filter((key) => Number(key) <= limit).sort((a, b) => Number(b) - Number(a))[0];
        const { sides, count, flat = 0, addCastingModifier } = scaled[key];
        return { type, dice: { sides, count }, flat: flat + (addCastingModifier ? modifier(actor, ability) : 0) };
      });
      if (spell.attack) {
        const attacks = { ...caster.attacks, [spellId]: { ability, kind: spell.attack, proficient: true, magical: true,
          bonus: 0, range: [range, range] as [number, number], reach: range, damage } };
        const result = attack({ actorId, targetId, attackId: spellId, distance },
          { ...state, actors: { ...state.actors, [actorId]: { ...caster, attacks } } }, dice, context, turn);
        return { ...result, ...base, kind: action,
          updates: result.updates.map((update) => update.id === actorId ? { ...update, attacks: caster.attacks } : update) };
      }
      if (!spell.save) throw new Error("Direct spell needs a save or attack");
      const { ability: saveAbility, success } = spell.save;
      const dc = 8 + modifier(actor, ability) + proficiency(actor);
      const automaticFailure = (saveAbility === "str" || saveAbility === "dex") && has(target, "paralyzed", "petrified", "stunned", "unconscious");
      const roll = automaticFailure ? null : d20(dice, targetId, `${spell.name} save`, modifier(target, saveAbility)
        + (target.saves.includes(saveAbility) ? proficiency(target) : 0), false,
        (saveAbility === "dex" && has(target, "restrained")) || target.exhaustion >= 3);
      const saved = roll !== null && roll.total >= dc;
      if (saved && success !== "half") return { ...base, kind: action, roll, dc, saved, hit: false, updates: [caster] };
      const components = damage.map(({ type, dice: spec, flat }) => {
        const { total } = dice.roll({ roller: actorId, label: `${spell.name} damage`, terms: [], ...spec });
        const amount = Math.max(0, total + flat);
        return { type, amount: saved ? Math.floor(amount / 2) : amount };
      });
      const { target: injured, ...outcome } = applyDamage(target, components, true, false);
      return { ...base, kind: action, roll, dc, saved, hit: true, ...outcome,
        updates: targetId === actorId ? [injured] : [caster, injured] };
    }
    case "spend_resource": {
      const { actorId, resourceId, amount } = actions.spend_resource.parse(args);
      const actor = combatant(state, actorId);
      const resource = get(actor.resources, resourceId);
      if (!resource || resource.pool.remaining < amount) throw new Error(`Not enough ${resourceId} remains`);
      return { kind: action, updates: [{ ...actor, resources: {
        ...actor.resources, [resourceId]: { ...resource, pool: { ...resource.pool, remaining: resource.pool.remaining - amount } },
      } }] };
    }
    default: throw new Error(`Unknown 5e action: ${action}`);
  }
}

const ABILITY_LABELS: Record<Ability, string> = {
  str: "Fuerza", dex: "Destreza", con: "Constitución", int: "Inteligencia", wis: "Sabiduría", cha: "Carisma",
};

const CONDITION_LABELS: Record<Condition, string> = {
  blinded: "Cegado", charmed: "Hechizado", deafened: "Ensordecido", frightened: "Asustado", grappled: "Agarrado",
  incapacitated: "Incapacitado", invisible: "Invisible", paralyzed: "Paralizado", petrified: "Petrificado",
  poisoned: "Envenenado", prone: "Derribado", restrained: "Apresado", stunned: "Aturdido", unconscious: "Inconsciente",
};

const SKILL_LABELS: Record<keyof typeof SKILL_ABILITIES, string> = {
  acrobatics: "Acrobacias", animal_handling: "Trato con animales", arcana: "Conocimiento arcano", athletics: "Atletismo",
  deception: "Engaño", history: "Historia", insight: "Perspicacia", intimidation: "Intimidación", investigation: "Investigación",
  medicine: "Medicina", nature: "Naturaleza", perception: "Percepción", performance: "Interpretación", persuasion: "Persuasión",
  religion: "Religión", sleight_of_hand: "Juego de manos", stealth: "Sigilo", survival: "Supervivencia",
};

const DAMAGE_LABELS: Record<DamageType, string> = {
  acid: "ácido", bludgeoning: "contundente", cold: "por frío", fire: "por fuego", force: "de fuerza", lightning: "por relámpago",
  necrotic: "necrótico", piercing: "perforante", poison: "por veneno", psychic: "psíquico", radiant: "radiante",
  slashing: "cortante", thunder: "por trueno",
};

const WEAPON_LABELS: Record<string, string> = { longsword: "Espada larga", dagger: "Daga", quarterstaff: "Bastón" };
const SPELL_LABELS: Record<string, string> = {
  "fire-bolt": "Rayo de fuego", "magic-missile": "Proyectil mágico", "sacred-flame": "Llama sagrada", "inflict-wounds": "Infligir heridas",
};
const ROLL_LABELS: Record<string, string> = {
  initiative: "Iniciativa", "death save": "Salvación contra la muerte", "hit die": "Dado de golpe",
  modifier: "modificador", "damage modifier": "modificador de daño", Constitution: "Constitución",
};

/** A starter spell, by catalog id or English name, as the table calls it. */
const spellLabel = (spell: string) =>
  get(SPELL_LABELS, dnd5eCatalog.spells.find(({ id, name }) => id === spell || name === spell)?.id ?? "");

/** Names a 5e roll or bonus by its engine label: a skill, an ability, a weapon, a spell, "<ability or spell> save" or "<type or spell> damage". */
function rollLabel(label: string): string | undefined {
  const named = get(ROLL_LABELS, label) ?? get(SKILL_LABELS, label) ?? get(ABILITY_LABELS, label)
    ?? get(WEAPON_LABELS, label) ?? spellLabel(label);
  if (named) return named;
  const [, subject = "", kind] = /^(.+) (save|damage)$/u.exec(label) ?? [];
  const spell = spellLabel(subject);
  if (kind === "save") {
    const ability = get(ABILITY_LABELS, subject);
    return ability ? `Salvación de ${ability}` : spell && `Salvación contra ${spell}`;
  }
  if (kind === "damage") {
    const type = get(DAMAGE_LABELS, subject);
    return type ? `Daño ${type}` : spell && `Daño de ${spell}`;
  }
}

/** Names a resolved 5e roll from its action: the skill or ability checked, the save, the weapon or the spell. */
function rollName(action: string, args: Record<string, JsonValue>): string | undefined {
  const named = (key: string) => {
    const value = args[key];
    return typeof value === "string" ? rollLabel(value) : undefined;
  };
  switch (action) {
    case "check": return named("skill") ?? named("ability");
    case "saving_throw": return typeof args.ability === "string" ? rollLabel(`${args.ability} save`) : undefined;
    case "attack": return named("attackId") ?? "Ataque";
    case "cast_spell": return named("spellId") ?? "Conjuro";
    case "death_save": return ROLL_LABELS["death save"];
  }
}

const classes = {
  guerrero: { id: "fighter", label: "Guerrero" },
  asesino: { id: "rogue", label: "Pícaro" },
  mago: { id: "wizard", label: "Mago" },
  sanador: { id: "cleric", label: "Clérigo" },
} as const;
const classFor = (role: string) => get(classes, role) ?? classes.guerrero;
const roleOf = (sheet: unknown) => (sheet as { job?: string } | undefined)?.job ?? "guerrero";
const prepared = (role: string) => role === "mago" ? ["fire-bolt", "magic-missile"]
  : role === "sanador" ? ["sacred-flame", "inflict-wounds"] : [];

export const dnd5eRuleset = {
  id: "dnd5e",
  version: "1.0.0",
  resolve,
  system: {
    defaultChecks: { natural20Passes: false, inspirationCap: 0 },
    table: {
      label: "D&D 5e",
      die: 20,
      instructions: 'Para Percepción usá kind:"check", systemAction:{action:"check",args:{skill:"perception",dc:12}}. Para una salvación usá saving_throw con ability y dc. Para un ataque elegí attackId y distance en pies. Para lanzar un conjuro preparado usá kind:"skill", action:"cast_spell", y spellId y distance en args.',
      actions: { check: actions.check, saving_throw: actions.saving_throw, attack: actions.attack, cast_spell: actions.cast_spell, rest: actions.rest },
      offensiveActions: ["attack", "cast_spell"],
      rules: [
        { id: "5e-check", kind: "rule", title: "Ability checks and saving throws (pruebas de característica y tiradas de salvación)", source: "SRD 5.1",
          aliases: ["Ability checks", "Saving throws", "Pruebas de característica", "Tiradas de salvación"],
          text: "Roll d20 plus the ability modifier and applicable proficiency bonus; meet or exceed the DC." },
        ...dnd5eCatalog.spells.map((data) => ({ id: data.id, kind: "spell" as const, title: data.name,
          ...Object.hasOwn(SPELL_LABELS, data.id) && { aliases: [SPELL_LABELS[data.id]] },
          text: data.description.join("\n"), source: "SRD 5.1", data })),
        ...dnd5eCatalog.monsters.map((data) => ({ id: data.id, kind: "creature" as const, title: data.name,
          text: [...data.traits, ...data.actions].join("\n"), source: "SRD 5.1", data })),
      ],
      starter(id, name, role) {
        const entry = dnd5eCatalog.classes.find(({ id }) => id === classFor(role).id)!;
        const caster = role === "mago" || role === "sanador";
        const attackId = role === "asesino" ? "dagger" : caster ? "quarterstaff" : "longsword";
        return { character: withDnd5eClass(entry, {
          id, name, abilities: { str: role === "guerrero" ? 16 : 10, dex: role === "asesino" ? 16 : 14, con: 14,
            int: role === "mago" ? 16 : 10, wis: role === "sanador" ? 16 : 12, cha: 8 },
          ac: role === "guerrero" ? 16 : role === "sanador" || role === "asesino" ? 14 : 12,
          maxHp: entry.hitDie + 2, attacks: { [attackId]: { ability: role === "asesino" ? "dex" : "str", kind: "melee", proficient: true,
            damage: [{ type: caster ? "bludgeoning" : role === "asesino" ? "piercing" : "slashing",
              dice: { count: 1, sides: caster ? 6 : role === "asesino" ? 4 : 8 }, addAbility: true }] } },
        }) };
      },
      rollLabel,
      rollName,
      creature(id, name, catalogId) {
        const entry = dnd5eCatalog.monsters.find((monster) => monster.id === catalogId);
        return entry && { character: fromDnd5eMonster(entry, id, name) };
      },
      bestiary: dnd5eCatalog.monsters.map(({ id, name, cr }) => ({ id, name, tier: challengeTier(cr) })),
      sheets(state) {
        return Object.values(dnd5eState(state.systemState ?? null).actors).map((actor) => {
          const role = roleOf(state.party.get(actor.id)?.sheet);
          const death = actor.death;
          return { id: actor.id, name: actor.name, kind: actor.kind, job: classFor(role).label, level: actor.level,
            hp: actor.hp, maxHp: actor.maxHp, defense: actor.ac, defenseLabel: "CA", inspiration: actor.inspiration, dead: death.dead,
            attributes: Object.entries(actor.abilities).map(([id, value]) => {
              const mod = Math.floor((value - 10) / 2);
              return { id, label: ABILITY_LABELS[id as Ability], value, detail: mod >= 0 ? `+${mod}` : `−${-mod}` };
            }),
            facts: [{ label: "Salvaciones de muerte", value: death.dead ? "Muerto" : death.stable ? "Estable"
              : `${death.successes} éxitos / ${death.failures} fallos` }],
            resources: [...Object.entries(actor.spellSlots).map(([level, pool]) => ({ label: `Conjuro · Nivel ${level}`, ...pool })),
              ...Object.entries(actor.pactSlots).map(([level, pool]) => ({ label: `Pacto · Nivel ${level}`, ...pool }))],
            conditions: actor.conditions.map((condition) => CONDITION_LABELS[condition]), actions: [...Object.keys(actor.attacks), ...prepared(role)] };
        });
      },
      prepare(state, actorId, action, args) {
        if (action !== "cast_spell") return args;
        const role = roleOf(state.party.get(actorId)?.sheet);
        const spell = dnd5eCatalog.spells.find(({ id }) => id === args.spellId && prepared(role).includes(id));
        if (!spell) throw new Error("El personaje no tiene ese conjuro preparado.");
        if (!args.targetId || args.distance === undefined) throw new Error("El conjuro ofensivo requiere objetivo y distancia.");
        return { ...args, level: spell.level, ability: role === "mago" ? "int" : "wis" };
      },
      turn(state, sessionId) {
        const turn = dnd5eState(state).turns[sessionId];
        return turn && { ...turn, ...(turn.pendingDeathSave && { pendingAction: "death_save" }) };
      },
      enemyAction(actor, target) {
        const attackId = actor.actions[0];
        return attackId ? { action: "attack", args: { actorId: actor.id, targetId: target.id, attackId, distance: 5 } } : undefined;
      },
    },
    spellCast({ payload }) {
      if (payload.action !== "cast_spell") return;
      const { actorId, level, slotLevel } = payload.outcome as { actorId: string; level: number; slotLevel?: number };
      return { casterId: actorId, level: slotLevel ?? level };
    },
    reduce(event, context) {
      const { actors, turns } = dnd5eState(context.state);
      const { sessionId } = context;
      const turn = get(turns, sessionId);
      switch (event.type) {
        case "rule_resolved": {
          const { updates, initiative } = event.payload.outcome as { updates?: Character[]; initiative?: Turn["initiative"] };
          const action = event.payload.action;
          const nextActors = { ...actors, ...Object.fromEntries((updates ?? []).map((actor) => [actor.id, actor])) };
          const current = turn?.actor && get(nextActors, turn.actor);
          const nextTurn = initiative ? freshTurn(initiative) : turn && {
            ...turn,
            spentAction: turn.spentAction || (context.combat !== undefined && (action === "cast_spell" || action === "attack")),
            pendingDeathSave: Boolean(turn.pendingDeathSave && action !== "death_save" && current && dying(current)),
          };
          return { actors: nextActors, turns: nextTurn ? { ...turns, [sessionId]: nextTurn } : turns };
        }
        case "combat_started": {
          if (!turn || !isDeepStrictEqual(event.payload.order, turn.initiative)) throw new Error("Combat requires recorded 5e initiative order");
          const actor = event.payload.resume?.actor ?? null;
          return { actors, turns: { ...turns, [sessionId]: { ...freshTurn(turn.initiative), actor,
            pendingDeathSave: actor !== null && dying(combatant({ actors, turns }, actor)) } } };
        }
        case "turn_started": {
          if (!turn || turn.pendingDeathSave) throw new Error("Resolve the current death save before advancing");
          const { actor } = event.payload;
          return { actors, turns: { ...turns, [sessionId]: { ...turn, actor, spentAction: false,
            pendingDeathSave: dying(combatant({ actors, turns }, actor)) } } };
        }
        case "combatant_joined": {
          combatant({ actors, turns }, event.payload.id);
          return context.state;
        }
        case "combatant_left": {
          if (turn?.actor === event.payload.id && turn.pendingDeathSave) {
            return { actors, turns: { ...turns, [sessionId]: { ...turn, pendingDeathSave: false } } };
          }
          return context.state;
        }
        case "combat_ended": {
          const remaining = { ...turns };
          delete remaining[sessionId];
          return { actors, turns: remaining };
        }
      }
    },
  },
} satisfies Ruleset;
