import { idSchema } from "@astarion/package-schema";
import { z } from "zod";

export const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
export const abilitySchema = z.enum(ABILITIES);
export const SKILL_ABILITIES = {
  acrobatics: "dex", animal_handling: "wis", arcana: "int", athletics: "str", deception: "cha", history: "int",
  insight: "wis", intimidation: "cha", investigation: "int", medicine: "wis", nature: "int", perception: "wis",
  performance: "cha", persuasion: "cha", religion: "int", sleight_of_hand: "dex", stealth: "dex", survival: "wis",
} as const;
const skill = z.enum(Object.keys(SKILL_ABILITIES) as [keyof typeof SKILL_ABILITIES, ...(keyof typeof SKILL_ABILITIES)[]]);
export const CONDITIONS = [
  "blinded", "charmed", "deafened", "frightened", "grappled", "incapacitated", "invisible", "paralyzed", "petrified",
  "poisoned", "prone", "restrained", "stunned", "unconscious",
] as const;
export const conditionSchema = z.enum(CONDITIONS);
export const DAMAGE_TYPES = [
  "acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic",
  "radiant", "slashing", "thunder",
] as const;
const damageType = z.enum(DAMAGE_TYPES);
const affinity = z.strictObject({ type: damageType, nonmagical: z.literal(true).optional() });
const hp = z.int().min(0).max(9999);
const bonus = z.int().min(-100).max(100);
const diceSides = z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(10), z.literal(12), z.literal(20), z.literal(100)]);
const hitDieSides = z.union([z.literal(6), z.literal(8), z.literal(10), z.literal(12)]);
const poolFields = { max: z.int().min(0).max(20), remaining: z.int().min(0).max(20) };
const available = ({ max, remaining }: { max: number; remaining: number }) => remaining <= max;
const pool = z.strictObject(poolFields).refine(available, "Remaining resource exceeds maximum");
const damage = z.strictObject({
  type: damageType,
  dice: z.strictObject({ count: z.int().min(1).max(50), sides: diceSides }).optional(),
  flat: bonus.optional(),
  addAbility: z.literal(true).optional(),
});
const attack = z.strictObject({
  ability: abilitySchema,
  kind: z.enum(["melee", "ranged"]),
  proficient: z.boolean().default(false),
  magical: z.boolean().default(false),
  bonus: bonus.default(0),
  reach: z.int().min(1).max(1000).optional(),
  range: z.tuple([z.int().positive(), z.int().positive()]).refine(([normal, long]) => normal <= long).optional(),
  damage: z.array(damage).min(1).max(8),
});
const slotLevel = z.enum(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
const slots = z.partialRecord(slotLevel, pool);
const hitDice = z.array(z.strictObject({ ...poolFields, sides: hitDieSides }).refine(available)).max(4);
const death = z.strictObject({
  successes: z.int().min(0).max(3), failures: z.int().min(0).max(3),
  stable: z.boolean(), dead: z.boolean(),
});
export const characterSchema = z.strictObject({
  id: idSchema.max(64), name: z.string().trim().min(1),
  kind: z.enum(["character", "monster"]).default("character"),
  level: z.int().min(1).max(20).default(1),
  abilities: z.record(abilitySchema, z.int().min(1).max(30)),
  proficiency: z.int().min(0).max(12).optional(),
  skills: z.partialRecord(skill, z.union([z.literal(1), z.literal(2)])).default({}),
  saves: z.array(abilitySchema).default([]),
  ac: z.int().min(0).max(50),
  maxHp: hp.min(1),
  hp: hp.optional(),
  tempHp: hp.default(0),
  resistances: z.array(affinity).default([]),
  immunities: z.array(affinity).default([]),
  vulnerabilities: z.array(affinity).default([]),
  conditionImmunities: z.array(conditionSchema).default([]),
  conditions: z.array(conditionSchema).default([]),
  exhaustion: z.int().min(0).max(6).default(0),
  attacks: z.record(idSchema, attack).default({}),
  spellSlots: slots.default({}),
  pactSlots: slots.default({}),
  hitDice: hitDice.default([]),
  resources: z.record(idSchema, z.strictObject({ pool, recharge: z.enum(["short", "long"]) })).default({}),
  deathSaves: z.boolean().optional(),
}).superRefine((value, context) => {
  if (value.hp !== undefined && value.hp > value.maxHp) context.addIssue({ code: "custom", path: ["hp"], message: "HP exceeds maximum HP" });
  if (new Set(value.hitDice.map(({ sides }) => sides)).size !== value.hitDice.length) {
    context.addIssue({ code: "custom", path: ["hitDice"], message: "Hit-die sizes must be unique" });
  }
  if (value.hitDice.reduce((total, die) => total + die.max, 0) > value.level) {
    context.addIssue({ code: "custom", path: ["hitDice"], message: "Hit-dice maximum exceeds character level" });
  }
});

export type Ability = z.infer<typeof abilitySchema>;
export type DamageType = z.infer<typeof damageType>;
export type Condition = z.infer<typeof conditionSchema>;
export type Character = z.infer<typeof characterSchema> & {
  hp: number; death: z.infer<typeof death>; inspiration: number;
};

const actor = { actorId: idSchema };
const adv = { advantage: z.boolean().optional(), disadvantage: z.boolean().optional() };
const inspire = { useInspiration: z.literal(true).optional() };
const dc = z.int().min(0).max(100);
export const actions = {
  create_character: z.strictObject({ character: characterSchema }),
  check: z.strictObject({
    ...actor, ...adv, ...inspire, ability: abilitySchema.optional(), skill: skill.optional(), dc,
    passive: z.literal(true).optional(), fearVisible: z.literal(true).optional(),
    sense: z.enum(["sight", "hearing"]).optional(),
  })
    .refine(({ ability, skill }) => ability !== undefined || skill !== undefined, "Supply an ability or a skill"),
  saving_throw: z.strictObject({ ...actor, ...adv, ...inspire, ability: abilitySchema, dc }),
  attack: z.strictObject({
    ...actor, ...adv, ...inspire, targetId: idSchema, attackId: idSchema,
    distance: z.int().min(0).max(10_000), cover: z.enum(["half", "three_quarters", "total"]).optional(),
    hostileNearby: z.literal(true).optional(), fearVisible: z.literal(true).optional(), targetIsCharmer: z.literal(true).optional(),
    attackerSeesTarget: z.boolean().optional(), targetSeesAttacker: z.boolean().optional(),
  }),
  damage: z.strictObject({
    targetId: idSchema, damage: z.array(z.strictObject({ amount: hp, type: damageType })).min(1).max(8),
    magical: z.literal(true).optional(), critical: z.literal(true).optional(),
  }),
  heal: z.strictObject({ targetId: idSchema, amount: hp }),
  temporary_hp: z.strictObject({ targetId: idSchema, amount: hp }),
  roll_initiative: z.strictObject({ actors: z.array(idSchema).min(1).max(32) }),
  death_save: z.strictObject({ ...actor, ...adv, ...inspire }),
  condition: z.strictObject({ targetId: idSchema, condition: conditionSchema, operation: z.enum(["apply", "remove"]) }),
  exhaustion: z.strictObject({ targetId: idSchema, change: z.int().min(-6).max(6) }),
  rest: z.strictObject({
    ...actor, kind: z.enum(["short", "long"]),
    hitDice: z.array(hitDieSides).max(20).optional(),
  }),
  cast_spell: z.strictObject({
    ...actor, spellId: idSchema, level: z.int().min(0).max(9), slotLevel: z.int().min(1).max(9).optional(),
    pool: z.enum(["spellSlots", "pactSlots"]).optional(),
    targetId: idSchema.optional(), distance: z.int().min(0).max(1000).optional(), ability: abilitySchema.optional(),
  }),
  spend_resource: z.strictObject({ ...actor, resourceId: idSchema, amount: z.int().min(1).max(20) }),
};
