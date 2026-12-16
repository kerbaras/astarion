export const D20_RULESET_ID = "astarion-d20" as const;
export const D20_RULESET_VERSION = "0.3.0" as const;

export const STATS = ["FUE", "AGI", "PER", "VIT", "INT"] as const;
export type StatId = (typeof STATS)[number];

export const CREATION_STAT_ARRAY = [3, 2, 1, 0, -1] as const;
export const MAX_STAT = 6;
export const MIN_LEVEL = 1;
export const MAX_LEVEL = 10;
export const MAX_INVENTORY_SLOTS = 10;
export const CONSUMABLE_STACK_SIZE = 3;
export const DEATH_SAVE_DC = 10;

export const DIFFICULTIES = {
  facil: 8,
  media: 12,
  dificil: 16,
  muy_dificil: 20,
  casi_imposible: 24,
} as const;
export type DifficultyId = keyof typeof DIFFICULTIES;

export const SKILLS = [
  "atletismo",
  "sigilo",
  "acrobacia",
  "investigar",
  "supervivencia",
  "percibir",
  "persuadir",
  "enganar",
  "intimidar",
  "saber_arcano",
  "saber_de_mazmorras",
  "medicina",
] as const;
export type SkillId = (typeof SKILLS)[number];

export const SKILL_LABELS: Record<SkillId, string> = {
  atletismo: "Atletismo",
  sigilo: "Sigilo",
  acrobacia: "Acrobacia",
  investigar: "Investigar",
  supervivencia: "Supervivencia",
  percibir: "Percibir",
  persuadir: "Persuadir",
  enganar: "Engañar",
  intimidar: "Intimidar",
  saber_arcano: "Saber arcano",
  saber_de_mazmorras: "Saber de mazmorras",
  medicina: "Medicina",
};

export const ZONES = ["cuerpo_a_cuerpo", "cerca", "lejos"] as const;
export type ZoneId = (typeof ZONES)[number];

export const ZONE_ORDER: Record<ZoneId, number> = {
  cuerpo_a_cuerpo: 0,
  cerca: 1,
  lejos: 2,
};

export const CONDITIONS = ["derribado", "aturdido", "envenenado", "asustado"] as const;
export type ConditionId = (typeof CONDITIONS)[number];

export const WEAPON_IDS = ["daga", "espada", "mandoble", "arco", "baston", "maza"] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];

export type DiceSpec = { readonly count: number; readonly sides: number };

export type WeaponSpec = {
  readonly id: WeaponId;
  readonly name: string;
  readonly damage: DiceSpec;
  readonly stats: readonly StatId[];
  readonly maxRange: ZoneId;
  readonly twoHanded: boolean;
};

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  daga: {
    id: "daga",
    name: "Daga",
    damage: { count: 1, sides: 4 },
    stats: ["AGI"],
    maxRange: "cerca",
    twoHanded: false,
  },
  espada: {
    id: "espada",
    name: "Espada",
    damage: { count: 1, sides: 8 },
    stats: ["FUE", "AGI"],
    maxRange: "cuerpo_a_cuerpo",
    twoHanded: false,
  },
  mandoble: {
    id: "mandoble",
    name: "Mandoble",
    damage: { count: 1, sides: 10 },
    stats: ["FUE"],
    maxRange: "cuerpo_a_cuerpo",
    twoHanded: true,
  },
  arco: {
    id: "arco",
    name: "Arco",
    damage: { count: 1, sides: 6 },
    stats: ["AGI"],
    maxRange: "lejos",
    twoHanded: true,
  },
  baston: {
    id: "baston",
    name: "Bastón",
    damage: { count: 1, sides: 6 },
    stats: ["FUE", "INT"],
    maxRange: "cuerpo_a_cuerpo",
    twoHanded: false,
  },
  maza: {
    id: "maza",
    name: "Maza",
    damage: { count: 1, sides: 8 },
    stats: ["FUE", "INT"],
    maxRange: "cuerpo_a_cuerpo",
    twoHanded: false,
  },
};

export const ARMOR_IDS = ["ninguna", "ligera", "media", "pesada"] as const;
export type ArmorId = (typeof ARMOR_IDS)[number];

export type ArmorSpec = {
  readonly id: ArmorId;
  readonly name: string;
  readonly defBonus: number;
  readonly stealthDisadvantage: boolean;
};

export const ARMORS: Record<ArmorId, ArmorSpec> = {
  ninguna: { id: "ninguna", name: "Sin armadura", defBonus: 0, stealthDisadvantage: false },
  ligera: { id: "ligera", name: "Armadura ligera", defBonus: 1, stealthDisadvantage: false },
  media: { id: "media", name: "Armadura media", defBonus: 2, stealthDisadvantage: false },
  pesada: { id: "pesada", name: "Armadura pesada", defBonus: 3, stealthDisadvantage: true },
};

export const CONSUMABLE_IDS = ["pocion_vida", "pocion_mana"] as const;
export type ConsumableId = (typeof CONSUMABLE_IDS)[number];

export type ConsumableSpec = {
  readonly id: ConsumableId;
  readonly name: string;
  readonly resource: "hp" | "mp";
  readonly dice: DiceSpec;
  readonly bonus: number;
};

export const CONSUMABLES: Record<ConsumableId, ConsumableSpec> = {
  pocion_vida: {
    id: "pocion_vida",
    name: "Poción de vida",
    resource: "hp",
    dice: { count: 2, sides: 4 },
    bonus: 2,
  },
  pocion_mana: {
    id: "pocion_mana",
    name: "Poción de maná",
    resource: "mp",
    dice: { count: 2, sides: 4 },
    bonus: 2,
  },
};

export const JOB_IDS = ["guerrero", "asesino", "mago", "sanador"] as const;
export type JobId = (typeof JOB_IDS)[number];

export const GENDERS = ["femenino", "masculino", "neutro"] as const;
export type Gender = (typeof GENDERS)[number];

export const JOB_LABELS: Record<JobId, Record<Gender, string>> = {
  guerrero: { femenino: "guerrera", masculino: "guerrero", neutro: "guerrere" },
  asesino: { femenino: "asesina", masculino: "asesino", neutro: "asesine" },
  mago: { femenino: "maga", masculino: "mago", neutro: "mague" },
  sanador: { femenino: "sanadora", masculino: "sanador", neutro: "sanadore" },
};

export type JobSkillSpec = {
  readonly id: string;
  readonly name: string;
  readonly job: JobId;
  readonly tier: 1 | 3 | 6 | 9;
  readonly mpCost: number;
  readonly summary: string;
};

export const JOB_SKILLS: Record<string, JobSkillSpec> = {
  // Guerrero
  embestida: {
    id: "embestida",
    name: "Embestida",
    job: "guerrero",
    tier: 1,
    mpCost: 2,
    summary: "Ataque cuerpo a cuerpo; si impacta, el objetivo queda Derribado.",
  },
  golpe_demoledor: {
    id: "golpe_demoledor",
    name: "Golpe demoledor",
    job: "guerrero",
    tier: 3,
    mpCost: 2,
    summary: "Ataque cuerpo a cuerpo con +1d8 de daño.",
  },
  grito_de_guerra: {
    id: "grito_de_guerra",
    name: "Grito de guerra",
    job: "guerrero",
    tier: 3,
    mpCost: 2,
    summary: "Intimida a un enemigo cercano y lo deja Asustado.",
  },
  guardia_ferrea: {
    id: "guardia_ferrea",
    name: "Guardia férrea",
    job: "guerrero",
    tier: 3,
    mpCost: 2,
    summary: "Recupera 1d6 + VIT de Vida al afianzar la postura.",
  },
  tajo_aturdidor: {
    id: "tajo_aturdidor",
    name: "Tajo aturdidor",
    job: "guerrero",
    tier: 6,
    mpCost: 3,
    summary: "Ataque cuerpo a cuerpo que inflige +1d6 y deja Aturdido al impactar.",
  },
  embate_imparable: {
    id: "embate_imparable",
    name: "Embate imparable",
    job: "guerrero",
    tier: 6,
    mpCost: 3,
    summary: "Ataque con Ventaja que inflige +2d6 de daño.",
  },
  muro_de_acero: {
    id: "muro_de_acero",
    name: "Muro de acero",
    job: "guerrero",
    tier: 6,
    mpCost: 3,
    summary: "Recupera 2d6 + VIT de Vida y se limpia de Derribado.",
  },
  ejecucion: {
    id: "ejecucion",
    name: "Ejecución",
    job: "guerrero",
    tier: 9,
    mpCost: 4,
    summary: "Ataque brutal con Ventaja y +3d6 de daño.",
  },
  terremoto_marcial: {
    id: "terremoto_marcial",
    name: "Terremoto marcial",
    job: "guerrero",
    tier: 9,
    mpCost: 4,
    summary: "Ataque de FUE con +2d8 de daño que deja Derribado.",
  },
  voluntad_indomable: {
    id: "voluntad_indomable",
    name: "Voluntad indomable",
    job: "guerrero",
    tier: 9,
    mpCost: 4,
    summary: "Recupera 3d8 + VIT de Vida y elimina condiciones.",
  },

  // Asesino
  golpe_en_las_sombras: {
    id: "golpe_en_las_sombras",
    name: "Golpe en las sombras",
    job: "asesino",
    tier: 1,
    mpCost: 1,
    summary: "+1d6 de daño contra un objetivo que aún no actuó o está en cuerpo a cuerpo con un aliado.",
  },
  hoja_venenosa: {
    id: "hoja_venenosa",
    name: "Hoja venenosa",
    job: "asesino",
    tier: 3,
    mpCost: 2,
    summary: "Ataque de AGI que deja Envenenado al objetivo si impacta.",
  },
  paso_sombrio: {
    id: "paso_sombrio",
    name: "Paso sombrío",
    job: "asesino",
    tier: 3,
    mpCost: 2,
    summary: "Ataque con Ventaja desde las sombras.",
  },
  disparo_preciso: {
    id: "disparo_preciso",
    name: "Disparo preciso",
    job: "asesino",
    tier: 3,
    mpCost: 2,
    summary: "Ataque a distancia con +1d8 de daño.",
  },
  punalada_letal: {
    id: "punalada_letal",
    name: "Puñalada letal",
    job: "asesino",
    tier: 6,
    mpCost: 3,
    summary: "Ataque con Ventaja y +2d6 de daño contra objetivos distraídos.",
  },
  veneno_paralizante: {
    id: "veneno_paralizante",
    name: "Veneno paralizante",
    job: "asesino",
    tier: 6,
    mpCost: 3,
    summary: "Ataque de AGI con +1d6 que deja Aturdido al impactar.",
  },
  lluvia_de_filos: {
    id: "lluvia_de_filos",
    name: "Lluvia de filos",
    job: "asesino",
    tier: 6,
    mpCost: 3,
    summary: "Ataque de AGI hasta Cerca con +2d6 de daño.",
  },
  marca_de_muerte: {
    id: "marca_de_muerte",
    name: "Marca de muerte",
    job: "asesino",
    tier: 9,
    mpCost: 4,
    summary: "Ataque con Ventaja y +3d6 de daño.",
  },
  sombra_mortal: {
    id: "sombra_mortal",
    name: "Sombra mortal",
    job: "asesino",
    tier: 9,
    mpCost: 4,
    summary: "Ataque de AGI con +2d8 que deja Envenenado.",
  },
  golpe_fantasma: {
    id: "golpe_fantasma",
    name: "Golpe fantasma",
    job: "asesino",
    tier: 9,
    mpCost: 4,
    summary: "Ataque de AGI con Ventaja que deja Aturdido y suma +2d6.",
  },

  // Mago
  proyectil_arcano: {
    id: "proyectil_arcano",
    name: "Proyectil arcano",
    job: "mago",
    tier: 1,
    mpCost: 1,
    summary: "Ataque a distancia con INT que inflige 1d10 + INT.",
  },
  descarga_conmocionante: {
    id: "descarga_conmocionante",
    name: "Descarga conmocionante",
    job: "mago",
    tier: 3,
    mpCost: 2,
    summary: "Ataque mágico de INT (1d8 + INT) que deja Aturdido si impacta.",
  },
  lanza_de_escarcha: {
    id: "lanza_de_escarcha",
    name: "Lanza de escarcha",
    job: "mago",
    tier: 3,
    mpCost: 2,
    summary: "Ataque mágico de INT (2d6 + INT) que derriba al objetivo.",
  },
  terror_arcano: {
    id: "terror_arcano",
    name: "Terror arcano",
    job: "mago",
    tier: 3,
    mpCost: 2,
    summary: "Ataque mágico de INT (1d8 + INT) que deja Asustado.",
  },
  rayo_concentrado: {
    id: "rayo_concentrado",
    name: "Rayo concentrado",
    job: "mago",
    tier: 6,
    mpCost: 3,
    summary: "Ataque mágico de INT con Ventaja que inflige 2d10 + INT.",
  },
  nube_toxica: {
    id: "nube_toxica",
    name: "Nube tóxica",
    job: "mago",
    tier: 6,
    mpCost: 3,
    summary: "Ataque mágico de INT (2d8 + INT) que deja Envenenado.",
  },
  pulso_gravitatorio: {
    id: "pulso_gravitatorio",
    name: "Pulso gravitatorio",
    job: "mago",
    tier: 6,
    mpCost: 3,
    summary: "Ataque mágico de INT (2d8 + INT) que deja Derribado.",
  },
  desintegrar: {
    id: "desintegrar",
    name: "Desintegrar",
    job: "mago",
    tier: 9,
    mpCost: 4,
    summary: "Ataque mágico de INT que inflige 4d10 + INT.",
  },
  tormenta_arcana: {
    id: "tormenta_arcana",
    name: "Tormenta arcana",
    job: "mago",
    tier: 9,
    mpCost: 4,
    summary: "Ataque mágico de INT con Ventaja (3d10 + INT) que deja Aturdido.",
  },
  vacio_devorador: {
    id: "vacio_devorador",
    name: "Vacío devorador",
    job: "mago",
    tier: 9,
    mpCost: 4,
    summary: "Ataque mágico de INT (3d10 + INT) que deja Asustado.",
  },

  // Sanador
  curar: {
    id: "curar",
    name: "Curar",
    job: "sanador",
    tier: 1,
    mpCost: 1,
    summary: "Un aliado al alcance recupera 2d6 + INT de Vida.",
  },
  llama_sagrada: {
    id: "llama_sagrada",
    name: "Llama sagrada",
    job: "sanador",
    tier: 3,
    mpCost: 2,
    summary: "Ataque mágico de INT (1d10 + INT) a distancia.",
  },
  purificar: {
    id: "purificar",
    name: "Purificar",
    job: "sanador",
    tier: 3,
    mpCost: 2,
    summary: "Sana 1d6 + INT de Vida y limpia condiciones de un aliado.",
  },
  destello_cegador: {
    id: "destello_cegador",
    name: "Destello cegador",
    job: "sanador",
    tier: 3,
    mpCost: 2,
    summary: "Ataque mágico de INT (1d6 + INT) que deja Aturdido.",
  },
  curacion_mayor: {
    id: "curacion_mayor",
    name: "Curación mayor",
    job: "sanador",
    tier: 6,
    mpCost: 3,
    summary: "Un aliado al alcance recupera 2d8 + INT de Vida.",
  },
  castigo_radiante: {
    id: "castigo_radiante",
    name: "Castigo radiante",
    job: "sanador",
    tier: 6,
    mpCost: 3,
    summary: "Ataque mágico de INT con Ventaja que inflige 2d8 + INT.",
  },
  escudo_de_fe: {
    id: "escudo_de_fe",
    name: "Escudo de fe",
    job: "sanador",
    tier: 6,
    mpCost: 3,
    summary: "Sana 2d6 + INT de Vida y elimina condiciones.",
  },
  restauracion_plena: {
    id: "restauracion_plena",
    name: "Restauración plena",
    job: "sanador",
    tier: 9,
    mpCost: 4,
    summary: "Un aliado recupera 4d8 + INT de Vida y limpia condiciones.",
  },
  juicio_solar: {
    id: "juicio_solar",
    name: "Juicio solar",
    job: "sanador",
    tier: 9,
    mpCost: 4,
    summary: "Ataque mágico de INT (3d10 + INT) que deja Derribado.",
  },
  milagro_vital: {
    id: "milagro_vital",
    name: "Milagro vital",
    job: "sanador",
    tier: 9,
    mpCost: 4,
    summary: "Un aliado recupera 3d10 + INT de Vida.",
  },
};

export type JobSpec = {
  readonly id: JobId;
  readonly name: string;
  readonly keyStats: readonly StatId[];
  readonly startingArmor: ArmorId;
  readonly startingWeaponOptions: readonly (readonly WeaponId[])[];
  readonly signatureSkill: string;
  readonly tierSkills: Record<3 | 6 | 9, readonly [string, string, string]>;
};

export const JOBS: Record<JobId, JobSpec> = {
  guerrero: {
    id: "guerrero",
    name: "Guerrero",
    keyStats: ["FUE", "VIT"],
    startingArmor: "media",
    startingWeaponOptions: [["espada"], ["mandoble"]],
    signatureSkill: "embestida",
    tierSkills: {
      3: ["golpe_demoledor", "grito_de_guerra", "guardia_ferrea"],
      6: ["tajo_aturdidor", "embate_imparable", "muro_de_acero"],
      9: ["ejecucion", "terremoto_marcial", "voluntad_indomable"],
    },
  },
  asesino: {
    id: "asesino",
    name: "Asesino",
    keyStats: ["AGI", "PER"],
    startingArmor: "ligera",
    startingWeaponOptions: [["daga", "daga"], ["arco"]],
    signatureSkill: "golpe_en_las_sombras",
    tierSkills: {
      3: ["hoja_venenosa", "paso_sombrio", "disparo_preciso"],
      6: ["punalada_letal", "veneno_paralizante", "lluvia_de_filos"],
      9: ["marca_de_muerte", "sombra_mortal", "golpe_fantasma"],
    },
  },
  mago: {
    id: "mago",
    name: "Mago",
    keyStats: ["INT"],
    startingArmor: "ninguna",
    startingWeaponOptions: [["baston"]],
    signatureSkill: "proyectil_arcano",
    tierSkills: {
      3: ["descarga_conmocionante", "lanza_de_escarcha", "terror_arcano"],
      6: ["rayo_concentrado", "nube_toxica", "pulso_gravitatorio"],
      9: ["desintegrar", "tormenta_arcana", "vacio_devorador"],
    },
  },
  sanador: {
    id: "sanador",
    name: "Sanador",
    keyStats: ["INT", "PER"],
    startingArmor: "media",
    startingWeaponOptions: [["maza"]],
    signatureSkill: "curar",
    tierSkills: {
      3: ["llama_sagrada", "purificar", "destello_cegador"],
      6: ["curacion_mayor", "castigo_radiante", "escudo_de_fe"],
      9: ["restauracion_plena", "juicio_solar", "milagro_vital"],
    },
  },
};

export const MONSTER_RANK_IDS = ["E", "D", "C", "B", "A", "S"] as const;
export type MonsterRankId = (typeof MONSTER_RANK_IDS)[number];

export type MonsterRankSpec = {
  readonly rank: MonsterRankId;
  readonly hp: number;
  readonly def: number;
  readonly attackBonus: number;
  readonly damageDice: DiceSpec;
  readonly damageBonus: number;
  readonly actionsPerRound: number;
  readonly xp: number;
  readonly partyLevelRange: readonly [number, number];
  readonly agi: number;
};

export const MONSTER_RANKS: Record<MonsterRankId, MonsterRankSpec> = {
  E: {
    rank: "E",
    hp: 12,
    def: 11,
    attackBonus: 4,
    damageDice: { count: 1, sides: 6 },
    damageBonus: 2,
    actionsPerRound: 1,
    xp: 25,
    partyLevelRange: [1, 2],
    agi: 1,
  },
  D: {
    rank: "D",
    hp: 23,
    def: 12,
    attackBonus: 6,
    damageDice: { count: 1, sides: 10 },
    damageBonus: 5,
    actionsPerRound: 1,
    xp: 50,
    partyLevelRange: [3, 4],
    agi: 1,
  },
  C: {
    rank: "C",
    hp: 28,
    def: 13,
    attackBonus: 7,
    damageDice: { count: 2, sides: 8 },
    damageBonus: 6,
    actionsPerRound: 1,
    xp: 75,
    partyLevelRange: [5, 6],
    agi: 2,
  },
  B: {
    rank: "B",
    hp: 36,
    def: 14,
    attackBonus: 8,
    damageDice: { count: 3, sides: 8 },
    damageBonus: 4,
    actionsPerRound: 1,
    xp: 100,
    partyLevelRange: [7, 8],
    agi: 2,
  },
  A: {
    rank: "A",
    hp: 46,
    def: 15,
    attackBonus: 9,
    damageDice: { count: 3, sides: 8 },
    damageBonus: 7,
    actionsPerRound: 1,
    xp: 150,
    partyLevelRange: [9, 10],
    agi: 3,
  },
  S: {
    rank: "S",
    hp: 280,
    def: 18,
    attackBonus: 12,
    damageDice: { count: 3, sides: 8 },
    damageBonus: 8,
    actionsPerRound: 3,
    xp: 500,
    partyLevelRange: [10, 10],
    agi: 3,
  },
};

export const XP_THRESHOLDS: readonly number[] = [
  0,
  200,
  400,
  800,
  1200,
  2400,
  3600,
  5200,
  6800,
  9200,
];

export function rangoForLevel(level: number): number {
  if (!Number.isInteger(level) || level < MIN_LEVEL || level > MAX_LEVEL) {
    throw new Error(`Invalid level: ${level}`);
  }
  return Math.floor((level - 1) / 3) + 1;
}

export function xpForLevel(level: number): number {
  if (!Number.isInteger(level) || level < MIN_LEVEL || level > MAX_LEVEL) {
    throw new Error(`Invalid level: ${level}`);
  }
  return XP_THRESHOLDS[level - 1];
}

export function levelForXp(xp: number): number {
  if (!Number.isInteger(xp) || xp < 0) throw new Error(`Invalid XP: ${xp}`);
  let level = 1;
  while (level < MAX_LEVEL && xp >= xpForLevel(level + 1)) level++;
  return level;
}

export function calcDefense(agi: number, armor: ArmorId): number {
  return 10 + agi + ARMORS[armor].defBonus;
}

export function calcLevel1Hp(vit: number): number {
  return 10 + 2 * vit;
}

export function calcLevelUpHpGain(vit: number): number {
  return Math.max(1, 5 + vit);
}

export function calcLevel1Mp(intStat: number): number {
  return Math.max(2, 4 + 2 * intStat);
}

export function calcLevelUpMpGain(intStat: number): number {
  return Math.max(1, 2 + intStat);
}
