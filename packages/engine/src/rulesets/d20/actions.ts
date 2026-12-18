import { rangoForLevel, WEAPONS, ZONE_ORDER } from "./constants.js";
import type { ConsumableId, StatId, ZoneId } from "./constants.js";
import { resolveCheck } from "./checks.js";
import type { CheckOutcome } from "./checks.js";
import {
  addConditionToList,
  applyDamage,
  applyHealingToCharacter,
  CombatRangeError,
  combatDistance,
  isActorIncapacitated,
  pickWeaponStat,
  removeConditionFromList,
  resolveAttack,
  rollAttack,
  weaponTerms,
  withConditions,
} from "./combat.js";
import type { AttackRoll } from "./combat.js";
import { rollDice } from "./dice.js";
import type { Dice, DiceRollResult, RollOwner } from "./dice.js";
import { parseDiceExpr } from "./expressions.js";
import { BUILTIN_PRESET_IDS, builtinPresets, improvisationRevision, priceImprovisation, registeredPresetRevision } from "./presets.js";
import type { CharacterSheet, Combatant, D20Proposal, Preset, PresetEffect } from "./schemas.js";

/** One effect as applied: the dice rolled for it and the stat before and after. */
export type AppliedEffect = PresetEffect & {
  targetId: string;
  rolls: DiceRollResult[];
  amount: number | null;
  before: number | null;
  after: number | null;
};

export type ActOutcome = {
  kind: "acted";
  preset: Preset;
  improvised: boolean;
  actor: Combatant;
  target: Combatant;
  attack: (AttackRoll & { stat: StatId | null; critical: boolean; special?: { name: string } }) | null;
  check: CheckOutcome | null;
  success: boolean | null;
  mpSpent: number;
  itemsSpent: Partial<Record<ConsumableId, number>>;
  effects: AppliedEffect[];
  targetDowned: boolean;
};

export type PresetRegisteredOutcome = { kind: "preset_registered"; preset: Preset };

type ActOptions = Omit<Extract<D20Proposal, { kind: "act" }>, "kind" | "actor" | "preset" | "special">;

function pickTarget(actor: Combatant, preset: Preset, requested: Combatant | null | undefined): Combatant {
  const id = actor.sheet.id;
  switch (preset.target) {
    case "self":
      if (requested && requested.sheet.id !== id) throw new Error(`'${preset.name}' can only target its user`);
      return actor;
    case "ally": {
      const target = requested ?? actor;
      if (target.actorKind !== actor.actorKind) throw new Error(`'${preset.name}' can only target an ally`);
      return target.sheet.id === id ? actor : target;
    }
    case "enemy":
    case "any":
      if (!requested) throw new Error(`'${preset.name}' requires a target`);
      if (preset.target === "enemy" && requested.actorKind === actor.actorKind) {
        throw new Error(`'${preset.name}' can only target an enemy`);
      }
      return requested.sheet.id === id ? actor : requested;
  }
}

function checkRequirements(preset: Preset, target: Combatant, options: ActOptions): void {
  if (target.actorKind === "character" ? target.sheet.deathSaves.dead : target.sheet.hp <= 0) {
    throw new Error(`'${target.sheet.name}' is already dead`);
  }
  const downed = target.actorKind === "character" ? target.sheet.caido && !target.sheet.deathSaves.dead : false;
  if (preset.requires?.target === "downed" && !downed) throw new Error(`'${preset.name}' needs a downed ally`);
  if (preset.requires?.target === "standing" && isActorIncapacitated(target)) {
    throw new Error(`'${preset.name}' needs a standing target`);
  }
  if (preset.requires?.flag === "unseen_or_flanked" && !options.unseenOrFlanked) {
    throw new Error(`'${preset.name}' needs a target that has not acted yet or is engaged with an ally`);
  }
}

function maxRange(actor: Combatant, preset: Preset): ZoneId {
  if (preset.range === "self") throw new Error(`'${preset.name}' can only target its user`);
  if (preset.range !== "weapon") return preset.range;
  return actor.actorKind === "character" ? WEAPONS[actor.sheet.weapon].maxRange : "cuerpo_a_cuerpo";
}

function character(combatant: Combatant, what: string): CharacterSheet {
  if (combatant.actorKind !== "character") throw new Error(`Only characters have ${what}`);
  return combatant.sheet;
}

export function actionCosts(actor: Combatant, preset: Preset) {
  let mpSpent = 0;
  const itemsSpent: Partial<Record<ConsumableId, number>> = {};
  for (const { stat, amount } of preset.cost ?? []) {
    const sheet = character(actor, stat === "mp" ? "MP" : "items");
    if (stat === "mp") {
      if (sheet.mp - mpSpent < amount) {
        throw new Error(`Not enough MP for '${preset.id}': has ${sheet.mp - mpSpent}, needs ${amount}`);
      }
      mpSpent += amount;
    } else {
      const item = stat.slice("item:".length) as ConsumableId;
      const spent = (itemsSpent[item] ?? 0) + amount;
      if (sheet.inventory.consumables[item] < spent) throw new Error(`Character '${sheet.id}' has no '${item}' left`);
      itemsSpent[item] = spent;
    }
  }
  return { mpSpent, itemsSpent };
}

function payCost(actor: Combatant, preset: Preset) {
  const { mpSpent, itemsSpent } = actionCosts(actor, preset);
  if (actor.actorKind !== "character" || (!mpSpent && !Object.keys(itemsSpent).length)) {
    return { actor, mpSpent, itemsSpent };
  }
  const { sheet } = actor;
  const consumables = { ...sheet.inventory.consumables };
  for (const [item, amount] of Object.entries(itemsSpent) as [ConsumableId, number][]) consumables[item] -= amount;
  const paid: Combatant = {
    actorKind: "character",
    sheet: { ...sheet, mp: sheet.mp - mpSpent, inventory: { ...sheet.inventory, consumables } },
  };
  return { actor: paid, mpSpent, itemsSpent };
}

type Bindings = { stat: StatId | null };

/** Rolls a dice expression: each dice group is its own roll, and the flat terms ride on the first one. */
function rollAmount(
  dice: Dice, actor: Combatant, preset: Preset, effect: PresetEffect, bindings: Bindings, critical: boolean,
): { rolls: DiceRollResult[]; amount: number } {
  if (typeof effect.value === "number") return { rolls: [], amount: effect.value };
  const groups: { count: number; sides: number }[] = [];
  const terms: RollOwner["terms"] = [];
  for (const term of parseDiceExpr(effect.value)) {
    if (term.kind === "dice") groups.push(term);
    else if (term.kind === "flat") terms.push({ label: "bono", value: term.value });
    else if (term.name === "weapon") {
      groups.push(actor.actorKind === "character" ? WEAPONS[actor.sheet.weapon].damage : actor.sheet.damageDice);
    } else if (actor.actorKind === "monster") {
      if (term.name !== "stat") throw new Error(`Monsters have no @${term.name}`);
      terms.push({ label: "daño", value: actor.sheet.damageBonus });
    } else if (term.name === "rango") {
      terms.push({ label: "rango", value: rangoForLevel(actor.sheet.level) });
    } else {
      const stat = term.name === "stat" ? bindings.stat : term.name;
      if (!stat) throw new Error(`'${preset.name}' uses @stat without a roll`);
      terms.push({ label: stat, value: actor.sheet.stats[stat] });
    }
  }
  const damage = effect.stat === "hp" && effect.op === "sub";
  const mult = critical && damage && effect.when === "hit" ? 2 : 1;
  const label = preset.kind === "item" ? preset.name.toLowerCase()
    : damage ? "daño" : effect.stat === "hp" ? "curación" : "maná";
  const rolls = groups.map(({ count, sides }, index) => rollDice(
    dice,
    { roller: actor.sheet.id, label: index && damage ? "daño extra" : label, terms: index ? [] : terms },
    count * mult,
    sides,
  ));
  const amount = rolls.reduce((sum, roll) => sum + roll.total, 0) + terms.reduce((sum, { value }) => sum + value, 0);
  return { rolls, amount };
}

function setHp(entity: Combatant, value: number): Combatant {
  if (entity.actorKind === "monster") {
    return { actorKind: "monster", sheet: { ...entity.sheet, hp: Math.min(entity.sheet.maxHp, Math.max(0, value)) } };
  }
  const sheet = entity.sheet;
  if (sheet.deathSaves.dead) throw new Error("Cannot change the Vida of a dead character");
  const hp = Math.min(sheet.maxHp, Math.max(0, value));
  if (hp === 0) return { actorKind: "character", sheet: { ...sheet, hp, caido: true } };
  const revived = sheet.caido ? { caido: false, deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false } } : {};
  return { actorKind: "character", sheet: { ...sheet, hp, ...revived } };
}

function applyEffect(entity: Combatant, effect: PresetEffect, amount: number, sourceId: string) {
  if (effect.stat === "condition") {
    const { conditions } = entity.sheet;
    const next = effect.op === "set"
      ? addConditionToList(conditions, { kind: effect.value, sourceId })
      : effect.value === "all" ? [] : removeConditionFromList(conditions, effect.value);
    return { entity: withConditions(entity, next), downed: false };
  }
  if (effect.stat === "mp") {
    const sheet = character(entity, "MP");
    const mp = effect.op === "set" ? amount : effect.op === "add" ? sheet.mp + amount : sheet.mp - amount;
    return { entity: { actorKind: "character" as const, sheet: { ...sheet, mp: Math.min(sheet.maxMp, Math.max(0, mp)) } }, downed: false };
  }
  if (effect.op === "sub") {
    const { target, downed } = applyDamage(entity, Math.max(1, amount));
    return { entity: target, downed };
  }
  if (effect.op === "set") return { entity: setHp(entity, amount), downed: false };
  if (entity.actorKind === "character") {
    return { entity: { actorKind: "character" as const, sheet: applyHealingToCharacter(entity.sheet, amount).character }, downed: false };
  }
  if (entity.sheet.hp <= 0) throw new Error("Cannot heal a defeated monster");
  return { entity: setHp(entity, entity.sheet.hp + Math.max(1, amount)), downed: false };
}

function statValue(entity: Combatant, effect: PresetEffect): number | null {
  if (effect.stat === "hp") return entity.sheet.hp;
  if (effect.stat === "mp") return entity.actorKind === "character" ? entity.sheet.mp : null;
  return null;
}

/** Resolves a preset: target and range, cost, then its roll, then the effects that roll unlocks, in order. */
export function resolvePreset(
  initialActor: Combatant, preset: Preset, options: ActOptions, dice: Dice, improvised = false,
): ActOutcome {
  if (isActorIncapacitated(initialActor)) throw new Error("An incapacitated combatant cannot act");
  for (const id of preset.requires?.jobSkills ?? []) {
    const sheet = character(initialActor, "job skills");
    if (!sheet.jobSkills.includes(id)) throw new Error(`Character '${sheet.id}' does not know skill '${id}'`);
  }
  const initialTarget = pickTarget(initialActor, preset, options.target);
  const self = initialTarget.sheet.id === initialActor.sheet.id;
  if (self && preset.roll?.kind === "attack") throw new Error(`'${preset.name}' needs another target`);
  checkRequirements(preset, initialTarget, options);
  const range = self ? null : maxRange(initialActor, preset);
  const distance = combatDistance(initialActor.sheet.zone, initialTarget.sheet.zone, options.engaged);
  if (range && distance > ZONE_ORDER[range]) {
    throw new CombatRangeError(`Target is out of range for '${preset.name}' (max ${range})`, distance);
  }
  const { actor: paid, mpSpent, itemsSpent } = payCost(initialActor, preset);
  let actor = paid;
  let target = self ? paid : initialTarget;

  let attack: ActOutcome["attack"] = null;
  let check: CheckOutcome | null = null;
  let success: boolean | null = null;
  let stat: StatId | null = null;
  if (preset.roll?.kind === "attack") {
    stat = actor.actorKind === "character"
      ? preset.roll.stat === "weapon" ? pickWeaponStat(actor.sheet, options.stat) : preset.roll.stat
      : null;
    if (actor.actorKind === "monster" && preset.roll.stat !== "weapon") throw new Error("Monsters attack with their own strike");
    const attackTerms = actor.actorKind === "character"
      ? weaponTerms(actor.sheet, stat!).attackTerms
      : [{ label: "ataque", value: actor.sheet.attackBonus }];
    const rolled = rollAttack({
      attacker: actor,
      target,
      attackTerms,
      maxRange: range!,
      advantage: Boolean(options.advantage || preset.roll.advantage),
      disadvantage: options.disadvantage,
      engaged: options.engaged,
    }, dice);
    attack = { ...rolled, stat, critical: rolled.hit && rolled.roll.natural20 };
    success = rolled.hit;
  } else if (preset.roll?.kind === "check") {
    const { roll: checkRoll } = preset;
    stat = checkRoll.stat;
    check = resolveCheck({
      kind: "check",
      character: character(actor, "checks"),
      stat: checkRoll.stat,
      skill: checkRoll.skill ?? null,
      difficulty: checkRoll.difficulty,
      advantage: options.advantage,
      disadvantage: options.disadvantage,
      helpedBy: options.helpedBy,
    }, dice);
    success = check.success;
  }

  const effects: AppliedEffect[] = [];
  let targetDowned = false;
  for (const effect of preset.effects) {
    const applies = effect.when === "always" || (effect.when === "hit" || effect.when === "success" ? success : success === false);
    if (!applies) continue;
    const entity = effect.to === "self" ? actor : target;
    const { rolls, amount } = effect.stat === "condition"
      ? { rolls: [], amount: 0 }
      : rollAmount(dice, actor, preset, effect, { stat }, attack?.critical ?? false);
    const before = statValue(entity, effect);
    const applied = applyEffect(entity, effect, amount, initialActor.sheet.id);
    targetDowned ||= applied.downed && entity.sheet.id === target.sheet.id;
    if (entity.sheet.id === actor.sheet.id) actor = applied.entity;
    if (entity.sheet.id === target.sheet.id) target = applied.entity;
    effects.push({
      ...effect,
      targetId: entity.sheet.id,
      rolls,
      amount: effect.stat === "condition" ? null : amount,
      before,
      after: statValue(applied.entity, effect),
    });
  }
  return { kind: "acted", preset, improvised, actor, target, attack, check, success, mpSpent, itemsSpent, effects, targetDowned };
}

export function resolveAct(proposal: Extract<D20Proposal, { kind: "act" }>, dice: Dice): ActOutcome {
  const { kind: _kind, actor, preset, special, ...options } = proposal;
  if (!special) return resolvePreset(actor, preset, options, dice);
  if (preset.id !== "atacar" || actor.actorKind !== "monster" || !actor.sheet.isBoss) {
    throw new Error("A special requires a boss's basic attack");
  }
  const [strike] = builtinPresets(actor);
  const target = pickTarget(actor, strike, options.target);
  const { advantage, disadvantage, engaged } = options;
  const result = resolveAttack({ kind: "attack", attacker: actor, target, special, advantage, disadvantage, engaged }, dice);
  const { roll, attackBonus, total, targetDef, hit, critical, stat, damageRolls, targetDowned } = result;
  const { name, attacker } = result.special!;
  const effects = damageRolls ? [{
    ...strike.effects[0], targetId: target.sheet.id, rolls: [damageRolls],
    amount: damageRolls.total + result.damageBonus, before: target.sheet.hp, after: result.target.sheet.hp,
  }] : [];
  return {
    kind: "acted", preset: strike, improvised: false, actor: { actorKind: "monster", sheet: attacker }, target: result.target,
    attack: { roll, attackBonus, total, targetDef, hit, critical, stat, special: { name } },
    check: null, success: hit, mpSpent: 0, itemsSpent: {}, effects, targetDowned,
  };
}

export function resolveImprovise(proposal: Extract<D20Proposal, { kind: "improvise" }>, dice: Dice, revision = improvisationRevision): ActOutcome {
  const { kind: _kind, actor, improvisation, ...options } = proposal;
  return resolvePreset(actor, priceImprovisation(improvisation, actor, revision), options, dice, true);
}

export function resolveRegisterPreset(proposal: Extract<D20Proposal, { kind: "register_preset" }>, revision = registeredPresetRevision): PresetRegisteredOutcome {
  const { improvisation } = proposal;
  if (BUILTIN_PRESET_IDS.has(improvisation.id)) throw new Error(`'${improvisation.id}' is a built-in preset`);
  return { kind: "preset_registered", preset: priceImprovisation(improvisation, undefined, revision) };
}
