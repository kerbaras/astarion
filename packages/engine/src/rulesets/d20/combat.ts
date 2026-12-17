import {
  CONSUMABLES,
  DEATH_SAVE_DC,
  JOB_SKILLS,
  WEAPONS,
  ZONE_ORDER,
  calcDefense,
  rangoForLevel,
} from "./constants.js";
import type { ConditionId, DiceSpec, StatId, ZoneId } from "./constants.js";
import { rollD20, rollDice } from "./dice.js";
import type { D20RollResult, Dice, DiceRollResult, RollOwner } from "./dice.js";
import type {
  ActiveCondition,
  CharacterSheet,
  Combatant,
  D20Proposal,
  MonsterSheet,
} from "./schemas.js";

export type InitiativeEntry = {
  id: string;
  roll: number;
  agi: number;
  total: number;
  isPlayer: boolean;
};

export type InitiativeOutcome = {
  kind: "initiative_rolled";
  entries: InitiativeEntry[];
  order: string[];
};

export type MoveOutcome = {
  kind: "moved";
  action: "step" | "stand_up";
  actor: Combatant;
  engageTargetId?: string;
  deferredEngagement?: true;
};

export type DodgeOutcome = {
  kind: "dodged";
  actorId: string;
};

export type AttackOutcome = {
  kind: "attack_resolved";
  attackerId: string;
  targetId: string;
  stat: StatId | null;
  roll: D20RollResult;
  attackBonus: number;
  total: number;
  targetDef: number;
  hit: boolean;
  critical: boolean;
  failForwardComplication: boolean;
  damageRolls: DiceRollResult | null;
  bonusDamageRolls: DiceRollResult | null;
  damageBonus: number;
  damage: number;
  target: Combatant;
  targetDowned: boolean;
  special?: { name: string; attacker: MonsterSheet };
};

export type UseSkillOutcome = {
  kind: "skill_used";
  skillId: string;
  mpSpent: number;
  actor: CharacterSheet;
  target: Combatant | null;
  attack: AttackOutcome | null;
  healRolls: DiceRollResult | null;
  healed: number;
  appliedCondition: ConditionId | null;
  clearedConditions: boolean;
};

export type UseItemOutcome = {
  kind: "item_used";
  itemId: "pocion_vida" | "pocion_mana";
  rolls: DiceRollResult;
  amount: number;
  actor: CharacterSheet;
  target: CharacterSheet;
};

export type DeathSaveOutcome = {
  roll: number;
  success: boolean;
  successes: number;
  failures: number;
  stabilized: boolean;
  dead: boolean;
  deathWarning: boolean;
};

export type StartTurnOutcome = {
  kind: "turn_started";
  actor: Combatant;
  poisonDamage: number;
  poisonRoll: DiceRollResult | null;
  losesAction: boolean;
  deathSave: DeathSaveOutcome | null;
};

export type ConditionOutcome = {
  kind: "condition_updated";
  target: Combatant;
};

export function hasCondition(combatant: Combatant, condition: ConditionId): boolean {
  return combatant.sheet.conditions.some((entry) => entry.kind === condition);
}

export function addConditionToList(conditions: ActiveCondition[], next: ActiveCondition): ActiveCondition[] {
  const filtered = conditions.filter((entry) => entry.kind !== next.kind);
  return [...filtered, next];
}

export function removeConditionFromList(conditions: ActiveCondition[], kind: ConditionId): ActiveCondition[] {
  return conditions.filter((entry) => entry.kind !== kind);
}

export function withConditions(combatant: Combatant, conditions: ActiveCondition[]): Combatant {
  if (combatant.actorKind === "character") {
    return { actorKind: "character", sheet: { ...combatant.sheet, conditions } };
  }
  return { actorKind: "monster", sheet: { ...combatant.sheet, conditions } };
}

export function isActorIncapacitated(combatant: Combatant): boolean {
  if (combatant.actorKind === "character") {
    return combatant.sheet.caido || combatant.sheet.deathSaves.dead;
  }
  return combatant.sheet.hp <= 0;
}

function getDefense(combatant: Combatant): number {
  if (combatant.actorKind === "character") {
    return calcDefense(combatant.sheet.stats.AGI, combatant.sheet.armor);
  }
  return combatant.sheet.def;
}

export function combatDistance(a: ZoneId, b: ZoneId, engaged = false): number {
  return engaged ? 0 : Math.max(ZONE_ORDER[a], ZONE_ORDER[b]);
}

export function applyDamage(target: Combatant, damage: number): { target: Combatant; downed: boolean } {
  if (damage <= 0) return { target, downed: false };
  if (target.actorKind === "character") {
    const nextHp = Math.max(0, target.sheet.hp - damage);
    const downed = nextHp === 0 && !target.sheet.caido;
    return {
      target: {
        actorKind: "character",
        sheet: {
          ...target.sheet,
          hp: nextHp,
          caido: nextHp === 0 ? true : target.sheet.caido,
        },
      },
      downed,
    };
  }
  const nextHp = Math.max(0, target.sheet.hp - damage);
  const downed = nextHp === 0 && target.sheet.hp > 0;
  return {
    target: {
      actorKind: "monster",
      sheet: { ...target.sheet, hp: nextHp },
    },
    downed,
  };
}

export function applyHealingToCharacter(character: CharacterSheet, amount: number): { character: CharacterSheet; healed: number } {
  if (character.deathSaves.dead) {
    throw new Error("Cannot heal a dead character");
  }
  if (character.caido) {
    return {
      character: {
        ...character,
        hp: 1,
        caido: false,
        deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false },
      },
      healed: Math.max(0, 1 - character.hp),
    };
  }
  const effective = Math.max(1, amount);
  const nextHp = Math.min(character.maxHp, character.hp + effective);
  return {
    character: {
      ...character,
      hp: nextHp,
    },
    healed: nextHp - character.hp,
  };
}

export function pickWeaponStat(character: CharacterSheet, requested: StatId | null | undefined): StatId {
  const weapon = WEAPONS[character.weapon];
  if (requested) {
    if (!weapon.stats.includes(requested)) {
      throw new Error(`Weapon '${weapon.id}' cannot use stat '${requested}'`);
    }
    return requested;
  }
  let best = weapon.stats[0];
  for (const candidate of weapon.stats) {
    if (character.stats[candidate] > character.stats[best]) best = candidate;
  }
  return best;
}

export function resolveInitiative(
  proposal: Extract<D20Proposal, { kind: "roll_initiative" }>,
  dice: Dice,
): InitiativeOutcome {
  const ids = new Set<string>();
  const entries: InitiativeEntry[] = proposal.combatants.map((combatant) => {
    if (ids.has(combatant.id)) throw new Error(`Duplicate initiative combatant: ${combatant.id}`);
    const { monster, id, agi, isPlayer } = combatant;
    if (monster && (isPlayer || monster.id !== id || monster.agi !== agi || monster.hp <= 0)) {
      throw new Error(`Invalid monster in initiative: ${id}`);
    }
    ids.add(combatant.id);
    const { kept: roll } = rollD20(dice, { roller: id, label: "iniciativa", terms: [{ label: "AGI", value: agi }] });
    return {
      id: combatant.id,
      roll,
      agi: combatant.agi,
      total: roll + combatant.agi,
      isPlayer: combatant.isPlayer,
    };
  });
  entries.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    if (b.agi !== a.agi) return b.agi - a.agi;
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return {
    kind: "initiative_rolled",
    entries,
    order: entries.map((entry) => entry.id),
  };
}

export class CombatRangeError extends Error {
  constructor(message: string, readonly distance: number, readonly movementLimit = false) {
    super(message);
  }
}

export function resolveMove(
  proposal: Extract<D20Proposal, { kind: "move" }>,
): MoveOutcome {
  const { actor, action } = proposal;
  if (isActorIncapacitated(actor)) {
    throw new Error("An incapacitated combatant cannot move");
  }
  if (action === "stand_up") {
    if (!hasCondition(actor, "derribado")) {
      throw new Error("Combatant is not Derribado");
    }
    return {
      kind: "moved",
      action: "stand_up",
      actor: withConditions(actor, removeConditionFromList(actor.sheet.conditions, "derribado")),
    };
  }
  if (hasCondition(actor, "derribado")) {
    throw new Error("A Derribado combatant must stand up before stepping to another zone");
  }
  const { engageTargetId, targetZone } = proposal;
  if (!targetZone) {
    throw new Error("targetZone is required when action is 'step'");
  }
  const currentRank = ZONE_ORDER[actor.sheet.zone];
  const nextRank = ZONE_ORDER[targetZone];
  if (engageTargetId && (engageTargetId === actor.sheet.id || nextRank !== 0)) {
    throw new Error("Engaging requires stepping into melee with another combatant");
  }
  const distance = Math.abs(nextRank - currentRank);
  if (distance > 1) {
    throw new CombatRangeError(`Cannot move more than one zone per turn: ${actor.sheet.zone} -> ${targetZone}`, distance, true);
  }
  if (hasCondition(actor, "asustado") && proposal.fearSourceZone) {
    const sourceRank = ZONE_ORDER[proposal.fearSourceZone];
    if (Math.abs(nextRank - sourceRank) < Math.abs(currentRank - sourceRank)) {
      throw new Error("An Asustado combatant cannot approach the source of fear");
    }
  }
  const updated: Combatant =
    actor.actorKind === "character"
      ? { actorKind: "character", sheet: { ...actor.sheet, zone: targetZone } }
      : { actorKind: "monster", sheet: { ...actor.sheet, zone: targetZone } };
  return {
    kind: "moved", action: "step", actor: updated,
    ...(engageTargetId && { engageTargetId, ...(proposal.engageTargetZone === "lejos" && { deferredEngagement: true }) }),
  };
}

export function resolveDodge(proposal: Extract<D20Proposal, { kind: "dodge" }>): DodgeOutcome {
  if (isActorIncapacitated(proposal.actor)) throw new Error("An incapacitated combatant cannot dodge");
  return { kind: "dodged", actorId: proposal.actor.sheet.id };
}

export function sumTerms(terms: RollOwner["terms"]): number {
  return terms.reduce((sum, { value }) => sum + value, 0);
}

export function weaponTerms(sheet: CharacterSheet, stat: StatId) {
  const statTerm = { label: stat, value: sheet.stats[stat] };
  return { attackTerms: [statTerm, { label: "rango", value: rangoForLevel(sheet.level) }], damageTerms: [statTerm] };
}

function healingRoll(healer: CharacterSheet, stat: StatId): RollOwner {
  return { roller: healer.id, label: "curación", terms: [{ label: stat, value: healer.stats[stat] }] };
}

export type AttackRollParams = {
  attacker: Combatant;
  target: Combatant;
  attackTerms: RollOwner["terms"];
  maxRange: ZoneId;
  advantage?: boolean;
  disadvantage?: boolean;
  engaged?: boolean;
};

export type AttackRoll = Pick<AttackOutcome, "roll" | "attackBonus" | "total" | "targetDef" | "hit">;

/** Checks that the attack is legal and rolls to hit; damage is up to the caller. */
export function rollAttack(params: AttackRollParams, dice: Dice): AttackRoll {
  const { attacker, target } = params;
  if (isActorIncapacitated(attacker)) {
    throw new Error("An incapacitated combatant cannot attack");
  }
  if (target.actorKind === "character" && target.sheet.deathSaves.dead) {
    throw new Error("Cannot attack a dead character");
  }
  if (target.actorKind === "monster" && target.sheet.hp <= 0) {
    throw new Error("Cannot attack a defeated monster");
  }
  const dist = combatDistance(attacker.sheet.zone, target.sheet.zone, params.engaged);
  if (dist > ZONE_ORDER[params.maxRange]) {
    throw new Error(`Target is out of range (max ${params.maxRange})`);
  }

  let advantageSources = params.advantage ? 1 : 0;
  let disadvantageSources = params.disadvantage ? 1 : 0;
  if (hasCondition(target, "derribado")) advantageSources++;
  if (hasCondition(attacker, "envenenado")) disadvantageSources++;

  const roll = rollD20(
    dice, { roller: attacker.sheet.id, label: "ataque", terms: params.attackTerms }, advantageSources, disadvantageSources,
  );
  const attackBonus = sumTerms(params.attackTerms);
  const targetDef = getDefense(target);
  const total = roll.kept + attackBonus;
  const hit = roll.natural20 ? true : roll.natural1 ? false : total >= targetDef;
  return { roll, attackBonus, total, targetDef, hit };
}

function executeAttack(
  params: AttackRollParams & {
    stat: StatId | null;
    damageDice: DiceSpec;
    damageTerms: RollOwner["terms"];
    bonusDamageDice?: DiceSpec | null;
  },
  dice: Dice,
): AttackOutcome {
  const { attacker, target } = params;
  const { roll, attackBonus, total, targetDef, hit } = rollAttack(params, dice);
  const roller = attacker.sheet.id;
  const damageBonus = sumTerms(params.damageTerms);

  if (!hit) {
    return {
      kind: "attack_resolved",
      attackerId: attacker.sheet.id,
      targetId: target.sheet.id,
      stat: params.stat,
      roll,
      attackBonus,
      total,
      targetDef,
      hit: false,
      critical: false,
      failForwardComplication: roll.natural1,
      damageRolls: null,
      bonusDamageRolls: null,
      damageBonus,
      damage: 0,
      target,
      targetDowned: false,
    };
  }

  const diceMult = roll.natural20 ? 2 : 1;
  const damageRolls = rollDice(
    dice, { roller, label: "daño", terms: params.damageTerms }, params.damageDice.count * diceMult, params.damageDice.sides,
  );
  const bonusDamageRolls = params.bonusDamageDice
    ? rollDice(dice, { roller, label: "daño extra", terms: [] },
      params.bonusDamageDice.count * diceMult, params.bonusDamageDice.sides)
    : null;
  const rawDamage = damageRolls.total + (bonusDamageRolls?.total ?? 0) + damageBonus;
  const damage = Math.max(1, rawDamage);
  const applied = applyDamage(target, damage);

  return {
    kind: "attack_resolved",
    attackerId: attacker.sheet.id,
    targetId: target.sheet.id,
    stat: params.stat,
    roll,
    attackBonus,
    total,
    targetDef,
    hit: true,
    critical: roll.natural20,
    failForwardComplication: false,
    damageRolls,
    bonusDamageRolls,
    damageBonus,
    damage,
    target: applied.target,
    targetDowned: applied.downed,
  };
}

export function resolveAttack(
  proposal: Extract<D20Proposal, { kind: "attack" }>,
  dice: Dice,
): AttackOutcome {
  const { attacker, target } = proposal;
  const special = proposal.special && attacker.actorKind === "monster" && attacker.sheet.isBoss
    ? attacker.sheet.telegraphedSpecial : null;
  if (proposal.special && !special) throw new Error("No telegraphed special is available");
  if (attacker.actorKind === "character") {
    const weapon = WEAPONS[attacker.sheet.weapon];
    const stat = pickWeaponStat(attacker.sheet, proposal.stat);
    return executeAttack(
      {
        attacker,
        target,
        stat,
        ...weaponTerms(attacker.sheet, stat),
        damageDice: weapon.damage,
        maxRange: weapon.maxRange,
        advantage: proposal.advantage,
        disadvantage: proposal.disadvantage,
        engaged: proposal.engaged,
      },
      dice,
    );
  }
  const attack = executeAttack(
    {
      attacker,
      target,
      stat: null,
      attackTerms: [{ label: "ataque", value: attacker.sheet.attackBonus }],
      damageDice: attacker.sheet.damageDice,
      damageTerms: [{ label: "daño", value: attacker.sheet.damageBonus }],
      maxRange: attacker.sheet.attackRange ?? "cuerpo_a_cuerpo",
      advantage: proposal.advantage,
      disadvantage: proposal.disadvantage,
      engaged: proposal.engaged,
    },
    dice,
  );
  return special
    ? { ...attack, special: { name: special, attacker: { ...attacker.sheet, telegraphedSpecial: null } } }
    : attack;
}

export type SkillEffect =
  | {
      type: "weapon_attack";
      advantage?: boolean;
      bonusDice?: DiceSpec;
      conditionOnHit?: ConditionId;
      requireShadowCondition?: boolean;
      maxRangeOverride?: ZoneId;
    }
  | {
      type: "magic_attack";
      dice: DiceSpec;
      advantage?: boolean;
      conditionOnHit?: ConditionId;
      maxRange: ZoneId;
    }
  | {
      type: "heal_ally";
      dice: DiceSpec;
      stat: StatId;
      clearConditions?: boolean;
      maxRange: ZoneId;
    }
  | {
      type: "heal_self";
      dice: DiceSpec;
      stat: StatId;
      clearConditions?: boolean;
      clearDerribado?: boolean;
    }
  | {
      type: "inflict_condition";
      condition: ConditionId;
      maxRange: ZoneId;
    };

export const SKILL_EFFECTS: Record<string, SkillEffect> = {
  // Guerrero
  embestida: { type: "weapon_attack", conditionOnHit: "derribado" },
  golpe_demoledor: { type: "weapon_attack", bonusDice: { count: 1, sides: 8 } },
  grito_de_guerra: { type: "inflict_condition", condition: "asustado", maxRange: "cerca" },
  guardia_ferrea: { type: "heal_self", dice: { count: 1, sides: 6 }, stat: "VIT" },
  tajo_aturdidor: { type: "weapon_attack", bonusDice: { count: 1, sides: 6 }, conditionOnHit: "aturdido" },
  embate_imparable: { type: "weapon_attack", advantage: true, bonusDice: { count: 2, sides: 6 } },
  muro_de_acero: { type: "heal_self", dice: { count: 2, sides: 6 }, stat: "VIT", clearDerribado: true },
  ejecucion: { type: "weapon_attack", advantage: true, bonusDice: { count: 3, sides: 6 } },
  terremoto_marcial: { type: "weapon_attack", bonusDice: { count: 2, sides: 8 }, conditionOnHit: "derribado" },
  voluntad_indomable: { type: "heal_self", dice: { count: 3, sides: 8 }, stat: "VIT", clearConditions: true },

  // Asesino
  golpe_en_las_sombras: { type: "weapon_attack", bonusDice: { count: 1, sides: 6 }, requireShadowCondition: true },
  hoja_venenosa: { type: "weapon_attack", conditionOnHit: "envenenado" },
  paso_sombrio: { type: "weapon_attack", advantage: true },
  disparo_preciso: { type: "weapon_attack", bonusDice: { count: 1, sides: 8 }, maxRangeOverride: "lejos" },
  punalada_letal: { type: "weapon_attack", advantage: true, bonusDice: { count: 2, sides: 6 } },
  veneno_paralizante: { type: "weapon_attack", bonusDice: { count: 1, sides: 6 }, conditionOnHit: "aturdido" },
  lluvia_de_filos: { type: "weapon_attack", bonusDice: { count: 2, sides: 6 }, maxRangeOverride: "cerca" },
  marca_de_muerte: { type: "weapon_attack", advantage: true, bonusDice: { count: 3, sides: 6 } },
  sombra_mortal: { type: "weapon_attack", bonusDice: { count: 2, sides: 8 }, conditionOnHit: "envenenado" },
  golpe_fantasma: { type: "weapon_attack", advantage: true, bonusDice: { count: 2, sides: 6 }, conditionOnHit: "aturdido" },

  // Mago
  proyectil_arcano: { type: "magic_attack", dice: { count: 1, sides: 10 }, maxRange: "lejos" },
  descarga_conmocionante: { type: "magic_attack", dice: { count: 1, sides: 8 }, conditionOnHit: "aturdido", maxRange: "lejos" },
  lanza_de_escarcha: { type: "magic_attack", dice: { count: 2, sides: 6 }, conditionOnHit: "derribado", maxRange: "lejos" },
  terror_arcano: { type: "magic_attack", dice: { count: 1, sides: 8 }, conditionOnHit: "asustado", maxRange: "lejos" },
  rayo_concentrado: { type: "magic_attack", dice: { count: 2, sides: 10 }, advantage: true, maxRange: "lejos" },
  nube_toxica: { type: "magic_attack", dice: { count: 2, sides: 8 }, conditionOnHit: "envenenado", maxRange: "lejos" },
  pulso_gravitatorio: { type: "magic_attack", dice: { count: 2, sides: 8 }, conditionOnHit: "derribado", maxRange: "lejos" },
  desintegrar: { type: "magic_attack", dice: { count: 4, sides: 10 }, maxRange: "lejos" },
  tormenta_arcana: { type: "magic_attack", dice: { count: 3, sides: 10 }, advantage: true, conditionOnHit: "aturdido", maxRange: "lejos" },
  vacio_devorador: { type: "magic_attack", dice: { count: 3, sides: 10 }, conditionOnHit: "asustado", maxRange: "lejos" },

  // Sanador
  curar: { type: "heal_ally", dice: { count: 2, sides: 6 }, stat: "INT", maxRange: "cerca" },
  llama_sagrada: { type: "magic_attack", dice: { count: 1, sides: 10 }, maxRange: "lejos" },
  purificar: { type: "heal_ally", dice: { count: 1, sides: 6 }, stat: "INT", clearConditions: true, maxRange: "cerca" },
  destello_cegador: { type: "magic_attack", dice: { count: 1, sides: 6 }, conditionOnHit: "aturdido", maxRange: "lejos" },
  curacion_mayor: { type: "heal_ally", dice: { count: 2, sides: 8 }, stat: "INT", maxRange: "cerca" },
  castigo_radiante: { type: "magic_attack", dice: { count: 2, sides: 8 }, advantage: true, maxRange: "lejos" },
  escudo_de_fe: { type: "heal_ally", dice: { count: 2, sides: 6 }, stat: "INT", clearConditions: true, maxRange: "cerca" },
  restauracion_plena: { type: "heal_ally", dice: { count: 4, sides: 8 }, stat: "INT", clearConditions: true, maxRange: "cerca" },
  juicio_solar: { type: "magic_attack", dice: { count: 3, sides: 10 }, conditionOnHit: "derribado", maxRange: "lejos" },
  milagro_vital: { type: "heal_ally", dice: { count: 3, sides: 10 }, stat: "INT", maxRange: "cerca" },
};

export function isHostileJobSkill(skillId: string): boolean {
  const effect = SKILL_EFFECTS[skillId]?.type;
  return effect === "weapon_attack" || effect === "magic_attack" || effect === "inflict_condition";
}

export function resolveUseSkill(
  proposal: Extract<D20Proposal, { kind: "use_skill" }>,
  dice: Dice,
): UseSkillOutcome {
  const { actor, skillId } = proposal;
  if (actor.caido || actor.deathSaves.dead) {
    throw new Error("A downed or dead character cannot use a skill");
  }
  const spec = JOB_SKILLS[skillId];
  const effect = SKILL_EFFECTS[skillId];
  if (!spec || !effect) {
    throw new Error(`Unknown job skill: ${skillId}`);
  }
  if (!actor.jobSkills.includes(skillId)) {
    throw new Error(`Character '${actor.id}' does not know skill '${skillId}'`);
  }
  if (actor.mp < spec.mpCost) {
    throw new Error(`Not enough MP for '${skillId}': has ${actor.mp}, needs ${spec.mpCost}`);
  }

  const spentActor: CharacterSheet = { ...actor, mp: actor.mp - spec.mpCost };
  const actorCombatant: Combatant = { actorKind: "character", sheet: spentActor };

  if (effect.type === "weapon_attack") {
    const target = proposal.target ?? null;
    if (!target) throw new Error(`Skill '${skillId}' requires a target`);
    if (effect.requireShadowCondition && !proposal.targetHasNotActed && !proposal.targetEngagedWithAlly) {
      throw new Error("Golpe en las sombras requires targetHasNotActed or targetEngagedWithAlly");
    }
    const weapon = WEAPONS[spentActor.weapon];
    const stat = pickWeaponStat(spentActor, null);
    const attack = executeAttack(
      {
        attacker: actorCombatant,
        target,
        stat,
        ...weaponTerms(spentActor, stat),
        damageDice: weapon.damage,
        bonusDamageDice: effect.bonusDice ?? null,
        maxRange: effect.maxRangeOverride ?? weapon.maxRange,
        advantage: Boolean(proposal.advantage || effect.advantage),
        disadvantage: proposal.disadvantage,
        engaged: proposal.engaged,
      },
      dice,
    );
    let updatedTarget = attack.target;
    let appliedCondition: ConditionId | null = null;
    if (attack.hit && effect.conditionOnHit) {
      updatedTarget = withConditions(
        updatedTarget,
        addConditionToList(updatedTarget.sheet.conditions, {
          kind: effect.conditionOnHit,
          sourceId: spentActor.id,
        }),
      );
      appliedCondition = effect.conditionOnHit;
    }
    return {
      kind: "skill_used",
      skillId,
      mpSpent: spec.mpCost,
      actor: spentActor,
      target: updatedTarget,
      attack: { ...attack, target: updatedTarget },
      healRolls: null,
      healed: 0,
      appliedCondition,
      clearedConditions: false,
    };
  }

  if (effect.type === "magic_attack") {
    const target = proposal.target ?? null;
    if (!target) throw new Error(`Skill '${skillId}' requires a target`);
    const attack = executeAttack(
      {
        attacker: actorCombatant,
        target,
        stat: "INT",
        ...weaponTerms(spentActor, "INT"),
        damageDice: effect.dice,
        maxRange: effect.maxRange,
        advantage: Boolean(proposal.advantage || effect.advantage),
        disadvantage: proposal.disadvantage,
        engaged: proposal.engaged,
      },
      dice,
    );
    let updatedTarget = attack.target;
    let appliedCondition: ConditionId | null = null;
    if (attack.hit && effect.conditionOnHit) {
      updatedTarget = withConditions(
        updatedTarget,
        addConditionToList(updatedTarget.sheet.conditions, {
          kind: effect.conditionOnHit,
          sourceId: spentActor.id,
        }),
      );
      appliedCondition = effect.conditionOnHit;
    }
    return {
      kind: "skill_used",
      skillId,
      mpSpent: spec.mpCost,
      actor: spentActor,
      target: updatedTarget,
      attack: { ...attack, target: updatedTarget },
      healRolls: null,
      healed: 0,
      appliedCondition,
      clearedConditions: false,
    };
  }

  if (effect.type === "heal_ally") {
    const target = proposal.target ?? actorCombatant;
    if (target.actorKind !== "character") {
      throw new Error(`Skill '${skillId}' can only target a character`);
    }
    const dist = target.sheet.id === spentActor.id ? 0 : combatDistance(spentActor.zone, target.sheet.zone, proposal.engaged);
    if (dist > ZONE_ORDER[effect.maxRange]) {
      throw new Error(`Ally is out of reach for '${skillId}' (max ${effect.maxRange})`);
    }
    const baseTarget = target.sheet.id === spentActor.id ? spentActor : target.sheet;
    const healRolls = rollDice(dice, healingRoll(spentActor, effect.stat), effect.dice.count, effect.dice.sides);
    const { character: healedChar, healed } = applyHealingToCharacter(
      baseTarget,
      healRolls.total + spentActor.stats[effect.stat],
    );
    const finalTarget: CharacterSheet = effect.clearConditions
      ? { ...healedChar, conditions: [] }
      : healedChar;
    const finalActor = finalTarget.id === spentActor.id ? finalTarget : spentActor;
    return {
      kind: "skill_used",
      skillId,
      mpSpent: spec.mpCost,
      actor: finalActor,
      target: { actorKind: "character", sheet: finalTarget },
      attack: null,
      healRolls,
      healed,
      appliedCondition: null,
      clearedConditions: Boolean(effect.clearConditions),
    };
  }

  if (effect.type === "heal_self") {
    const healRolls = rollDice(dice, healingRoll(spentActor, effect.stat), effect.dice.count, effect.dice.sides);
    const { character: healedChar, healed } = applyHealingToCharacter(
      spentActor,
      healRolls.total + spentActor.stats[effect.stat],
    );
    let conditions = healedChar.conditions;
    if (effect.clearConditions) conditions = [];
    else if (effect.clearDerribado) conditions = removeConditionFromList(conditions, "derribado");
    const finalActor: CharacterSheet = { ...healedChar, conditions };
    return {
      kind: "skill_used",
      skillId,
      mpSpent: spec.mpCost,
      actor: finalActor,
      target: { actorKind: "character", sheet: finalActor },
      attack: null,
      healRolls,
      healed,
      appliedCondition: null,
      clearedConditions: Boolean(effect.clearConditions || effect.clearDerribado),
    };
  }

  // inflict_condition
  const target = proposal.target ?? null;
  if (!target) throw new Error(`Skill '${skillId}' requires a target`);
  if (combatDistance(spentActor.zone, target.sheet.zone, proposal.engaged) > ZONE_ORDER[effect.maxRange]) {
    throw new Error(`Target is out of reach for '${skillId}' (max ${effect.maxRange})`);
  }
  const updatedTarget = withConditions(
    target,
    addConditionToList(target.sheet.conditions, { kind: effect.condition, sourceId: spentActor.id }),
  );
  return {
    kind: "skill_used",
    skillId,
    mpSpent: spec.mpCost,
    actor: spentActor,
    target: updatedTarget,
    attack: null,
    healRolls: null,
    healed: 0,
    appliedCondition: effect.condition,
    clearedConditions: false,
  };
}

export function resolveUseItem(
  proposal: Extract<D20Proposal, { kind: "use_item" }>,
  dice: Dice,
): UseItemOutcome {
  const { actor, itemId } = proposal;
  if (actor.caido || actor.deathSaves.dead) {
    throw new Error("A downed or dead character cannot use an item");
  }
  const count = actor.inventory.consumables[itemId];
  if (count < 1) {
    throw new Error(`Character '${actor.id}' has no '${itemId}' left`);
  }
  const spec = CONSUMABLES[itemId];
  const owner = { roller: actor.id, label: spec.name.toLowerCase(), terms: [{ label: "poción", value: spec.bonus }] };
  const rolls = rollDice(dice, owner, spec.dice.count, spec.dice.sides);
  const rawAmount = rolls.total + spec.bonus;

  const updatedActor: CharacterSheet = {
    ...actor,
    inventory: {
      ...actor.inventory,
      consumables: {
        ...actor.inventory.consumables,
        [itemId]: count - 1,
      },
    },
  };
  const isSelf = !proposal.target || proposal.target.id === actor.id;
  const baseTarget = isSelf ? updatedActor : proposal.target!;

  if (spec.resource === "hp") {
    const { character: healedTarget, healed } = applyHealingToCharacter(baseTarget, rawAmount);
    return {
      kind: "item_used",
      itemId,
      rolls,
      amount: healed,
      actor: isSelf ? healedTarget : updatedActor,
      target: healedTarget,
    };
  }
  const nextMp = Math.min(baseTarget.maxMp, baseTarget.mp + rawAmount);
  const restoredTarget: CharacterSheet = { ...baseTarget, mp: nextMp };
  return {
    kind: "item_used",
    itemId,
    rolls,
    amount: nextMp - baseTarget.mp,
    actor: isSelf ? restoredTarget : updatedActor,
    target: restoredTarget,
  };
}

export function resolveStartTurn(
  proposal: Extract<D20Proposal, { kind: "start_turn" }>,
  dice: Dice,
): StartTurnOutcome {
  let actor = proposal.actor;
  const wasCaido = actor.actorKind === "character" && actor.sheet.caido;
  let poisonDamage = 0;
  let poisonRoll: DiceRollResult | null = null;
  let losesAction = false;
  let deathSave: DeathSaveOutcome | null = null;

  if (hasCondition(actor, "envenenado") && actor.sheet.hp > 0) {
    poisonRoll = rollDice(dice, { roller: "engine", label: "veneno", terms: [] }, 1, 4);
    poisonDamage = poisonRoll.total;
    actor = applyDamage(actor, poisonDamage).target;
  }

  if (
    wasCaido &&
    actor.actorKind === "character" &&
    actor.sheet.caido &&
    !actor.sheet.deathSaves.stabilized &&
    !actor.sheet.deathSaves.dead
  ) {
    const owner = { roller: actor.sheet.id, label: "salvación contra la muerte", terms: [] };
    const { kept: roll } = rollD20(dice, owner);
    const success = roll >= DEATH_SAVE_DC;
    const prev = actor.sheet.deathSaves;
    const successes = success ? Math.min(3, prev.successes + 1) : prev.successes;
    const failures = success ? prev.failures : Math.min(3, prev.failures + 1);
    const stabilized = successes >= 3;
    const dead = failures >= 3;
    const deathWarning = !success && failures === 2;
    actor = {
      actorKind: "character",
      sheet: {
        ...actor.sheet,
        deathSaves: { successes, failures, stabilized, dead },
      },
    };
    deathSave = { roll, success, successes, failures, stabilized, dead, deathWarning };
  }

  if (hasCondition(actor, "aturdido")) {
    losesAction = true;
    actor = withConditions(actor, removeConditionFromList(actor.sheet.conditions, "aturdido"));
  }

  return {
    kind: "turn_started",
    actor,
    poisonDamage,
    poisonRoll,
    losesAction,
    deathSave,
  };
}

export function resolveApplyCondition(
  proposal: Extract<D20Proposal, { kind: "apply_condition" }>,
): ConditionOutcome {
  return {
    kind: "condition_updated",
    target: withConditions(
      proposal.target,
      addConditionToList(proposal.target.sheet.conditions, proposal.condition),
    ),
  };
}

export function resolveClearCondition(
  proposal: Extract<D20Proposal, { kind: "clear_condition" }>,
): ConditionOutcome {
  return {
    kind: "condition_updated",
    target: withConditions(
      proposal.target,
      removeConditionFromList(proposal.target.sheet.conditions, proposal.condition),
    ),
  };
}
