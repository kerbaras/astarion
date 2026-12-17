import {
  CONSUMABLE_STACK_SIZE,
  CREATION_STAT_ARRAY,
  JOBS,
  MAX_INVENTORY_SLOTS,
  MAX_LEVEL,
  MAX_STAT,
  MONSTER_RANKS,
  STATS,
  calcDefense,
  calcLevel1Hp,
  calcLevel1Mp,
  calcLevelUpHpGain,
  calcLevelUpMpGain,
  rangoForLevel,
  xpForLevel,
} from "./constants.js";
import type { MonsterRankId } from "./constants.js";
import type {
  CharacterSheet,
  D20Proposal,
  Inventory,
  MonsterSheet,
  StatBlock,
} from "./schemas.js";

export type CreateCharacterOutcome = {
  kind: "character_created";
  character: CharacterSheet;
  defense: number;
  rango: number;
  inventorySlotsUsed: number;
};

export type LevelUpOutcome = {
  kind: "leveled_up";
  character: CharacterSheet;
  previousLevel: number;
  newLevel: number;
  hpGained: number;
  mpGained: number;
  rango: number;
  defense: number;
};

export type RestOutcome = {
  kind: "rested";
  restKind: "corto" | "largo";
  character: CharacterSheet;
  hpRecovered: number;
  mpRecovered: number;
};

export function calcInventorySlots(inventory: Inventory): number {
  const weaponSlots = inventory.weapons.length;
  const armorSlots = inventory.armors.filter((armor) => armor !== "ninguna").length;
  const consumableSlots =
    Math.ceil(inventory.consumables.pocion_vida / CONSUMABLE_STACK_SIZE) +
    Math.ceil(inventory.consumables.pocion_mana / CONSUMABLE_STACK_SIZE);
  return weaponSlots + armorSlots + consumableSlots;
}

export function assertValidCreationStats(stats: StatBlock): void {
  const actual = STATS.map((stat) => stats[stat]).sort((a, b) => b - a);
  const expected = [...CREATION_STAT_ARRAY].sort((a, b) => b - a);
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) {
      throw new Error("Creation stats must assign exactly [+3, +2, +1, 0, -1]");
    }
  }
}

export function createCharacter(
  proposal: Extract<D20Proposal, { kind: "create_character" }>,
): CreateCharacterOutcome {
  assertValidCreationStats(proposal.stats);
  if (new Set(proposal.trainedSkills).size !== 3) {
    throw new Error("Character creation requires 3 distinct trained skills");
  }
  const jobSpec = JOBS[proposal.job];
  const weaponPack = jobSpec.startingWeaponOptions.find((pack) => pack[0] === proposal.startingWeapon);
  if (!weaponPack) {
    throw new Error(`Invalid starting weapon '${proposal.startingWeapon}' for job '${proposal.job}'`);
  }
  const inventory: Inventory = {
    weapons: [...weaponPack],
    armors: jobSpec.startingArmor === "ninguna" ? [] : [jobSpec.startingArmor],
    consumables: proposal.consumables ?? { pocion_vida: 0, pocion_mana: 0 },
    coins: proposal.coins ?? 0,
  };
  const inventorySlotsUsed = calcInventorySlots(inventory);
  if (inventorySlotsUsed > MAX_INVENTORY_SLOTS) {
    throw new Error(`Inventory exceeds ${MAX_INVENTORY_SLOTS} slots (${inventorySlotsUsed})`);
  }
  const maxHp = calcLevel1Hp(proposal.stats.VIT);
  const maxMp = calcLevel1Mp(proposal.stats.INT);
  const character: CharacterSheet = {
    id: proposal.id,
    name: proposal.name,
    job: proposal.job,
    ...(proposal.gender && { gender: proposal.gender }),
    level: 1,
    xp: 0,
    stats: { ...proposal.stats },
    trainedSkills: [...proposal.trainedSkills],
    jobSkills: [jobSpec.signatureSkill],
    maxHp,
    hp: maxHp,
    maxMp,
    mp: maxMp,
    armor: jobSpec.startingArmor,
    weapon: proposal.startingWeapon,
    inventory,
    conditions: [],
    deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false },
    caido: false,
    zone: "cerca",
  };
  return {
    kind: "character_created",
    character,
    defense: calcDefense(character.stats.AGI, character.armor),
    rango: rangoForLevel(1),
    inventorySlotsUsed,
  };
}

export function levelUpCharacter(
  proposal: Extract<D20Proposal, { kind: "level_up" }>,
): LevelUpOutcome {
  const prev = proposal.character;
  if (prev.level >= MAX_LEVEL) {
    throw new Error(`Character is already at max level (${MAX_LEVEL})`);
  }
  const newLevel = prev.level + 1;
  const requiredXp = xpForLevel(newLevel);
  if (prev.xp < requiredXp) {
    throw new Error(`Not enough XP for level ${newLevel}: has ${prev.xp}, needs ${requiredXp}`);
  }
  if (prev.stats[proposal.statIncrease] >= MAX_STAT) {
    throw new Error(`Stat ${proposal.statIncrease} is already at cap (+${MAX_STAT})`);
  }
  const stats: StatBlock = {
    ...prev.stats,
    [proposal.statIncrease]: prev.stats[proposal.statIncrease] + 1,
  };

  const jobSpec = JOBS[prev.job];
  const jobSkills = [...prev.jobSkills];
  if (newLevel === 3 || newLevel === 6 || newLevel === 9) {
    const allowed = jobSpec.tierSkills[newLevel];
    const picked = proposal.newJobSkill ?? null;
    if (!picked || !allowed.includes(picked)) {
      throw new Error(`Level ${newLevel} requires choosing a ${prev.job} skill from: ${allowed.join(", ")}`);
    }
    if (jobSkills.includes(picked)) {
      throw new Error(`Job skill already learned: ${picked}`);
    }
    jobSkills.push(picked);
  } else if (proposal.newJobSkill) {
    throw new Error(`New job skills are only gained at levels 3, 6, and 9 (not level ${newLevel})`);
  }

  const trainedSkills = [...prev.trainedSkills];
  if (newLevel === 5) {
    const picked = proposal.newTrainedSkill ?? null;
    if (!picked) {
      throw new Error("Level 5 requires choosing one new trained skill tag");
    }
    if (trainedSkills.includes(picked)) {
      throw new Error(`Skill already trained: ${picked}`);
    }
    trainedSkills.push(picked);
  } else if (proposal.newTrainedSkill) {
    throw new Error(`A new trained skill tag is only gained at level 5 (not level ${newLevel})`);
  }

  const hpGained = calcLevelUpHpGain(stats.VIT);
  const mpGained = calcLevelUpMpGain(stats.INT);
  const maxHp = prev.maxHp + hpGained;
  const maxMp = prev.maxMp + mpGained;
  const hp = prev.caido ? prev.hp : Math.min(maxHp, prev.hp + hpGained);
  const mp = Math.min(maxMp, prev.mp + mpGained);

  const character: CharacterSheet = {
    ...prev,
    level: newLevel,
    stats,
    trainedSkills,
    jobSkills,
    maxHp,
    hp,
    maxMp,
    mp,
  };

  return {
    kind: "leveled_up",
    character,
    previousLevel: prev.level,
    newLevel,
    hpGained,
    mpGained,
    rango: rangoForLevel(newLevel),
    defense: calcDefense(character.stats.AGI, character.armor),
  };
}

export function restCharacter(
  proposal: Extract<D20Proposal, { kind: "rest" }>,
): RestOutcome {
  const prev = proposal.character;
  if (prev.deathSaves.dead) {
    throw new Error("A dead character cannot rest");
  }
  if (proposal.restKind === "largo") {
    const hpRecovered = prev.maxHp - prev.hp;
    const mpRecovered = prev.maxMp - prev.mp;
    const character: CharacterSheet = {
      ...prev,
      hp: prev.maxHp,
      mp: prev.maxMp,
      caido: false,
      conditions: [],
      deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false },
    };
    return { kind: "rested", restKind: "largo", character, hpRecovered, mpRecovered };
  }

  const hpGain = Math.floor(prev.maxHp / 2);
  const mpGain = Math.floor(prev.maxMp / 2);
  const nextHp = Math.min(prev.maxHp, prev.hp + hpGain);
  const nextMp = Math.min(prev.maxMp, prev.mp + mpGain);
  const woke = prev.caido && nextHp > 0;
  const character: CharacterSheet = {
    ...prev,
    hp: nextHp,
    mp: nextMp,
    caido: woke ? false : prev.caido,
    deathSaves: woke
      ? { successes: 0, failures: 0, stabilized: false, dead: false }
      : { ...prev.deathSaves },
  };
  return {
    kind: "rested",
    restKind: "corto",
    character,
    hpRecovered: nextHp - prev.hp,
    mpRecovered: nextMp - prev.mp,
  };
}

export function createMonster(
  rank: MonsterRankId,
  options: {
    id: string;
    name: string;
    isBoss?: boolean;
    traits?: string[];
    telegraphedSpecial?: string | null;
    zone?: MonsterSheet["zone"];
    attackRange?: MonsterSheet["attackRange"];
    maxHp?: number;
    def?: number;
    attackBonus?: number;
    damageDice?: MonsterSheet["damageDice"];
    damageBonus?: number;
    actionsPerRound?: number;
    xp?: number;
    agi?: number;
  },
): MonsterSheet {
  const spec = MONSTER_RANKS[rank];
  const isBoss = options.isBoss ?? rank === "S";
  const applyBossTemplate = isBoss && rank !== "S";
  const maxHp = options.maxHp ?? (applyBossTemplate ? spec.hp * 5 : spec.hp);
  const { telegraphedSpecial = "Golpe devastador telegrafiado" } = options;
  return {
    id: options.id,
    name: options.name,
    rank,
    isBoss,
    maxHp,
    hp: maxHp,
    def: options.def ?? (applyBossTemplate ? spec.def + 2 : spec.def),
    attackBonus: options.attackBonus ?? (applyBossTemplate ? spec.attackBonus + 2 : spec.attackBonus),
    damageDice: { ...(options.damageDice ?? spec.damageDice) },
    damageBonus: options.damageBonus ?? spec.damageBonus,
    ...(options.attackRange && { attackRange: options.attackRange }),
    actionsPerRound: options.actionsPerRound ?? (applyBossTemplate ? 3 : spec.actionsPerRound),
    xp: options.xp ?? spec.xp,
    traits: (options.traits ?? []).slice(0, 2),
    telegraphedSpecial: isBoss ? telegraphedSpecial : null,
    conditions: [],
    zone: options.zone ?? "cerca",
    agi: options.agi ?? spec.agi,
  };
}
