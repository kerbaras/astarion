import { z } from "zod";
import { idSchema, text } from "./primitives.js";

export const dnd5eAbilitySchema = z.enum(["str", "dex", "con", "int", "wis", "cha"]);
export const dnd5eDamageTypeSchema = z.enum([
  "acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic",
  "radiant", "slashing", "thunder",
]);
export const dnd5eDiceSchema = z.strictObject({
  count: z.int().min(1).max(50), sides: z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(10), z.literal(12), z.literal(20), z.literal(100)]),
  flat: z.int().min(-100).max(100).optional(),
});
const named = { id: idSchema, name: text };
const listed = z.array(text);
const slots = z.array(z.int().min(0).max(20)).max(9);
const hitDie = z.union([z.literal(6), z.literal(8), z.literal(10), z.literal(12)]);
const proficiencyChoice = z.strictObject({ count: z.int().positive(), options: listed.min(1) })
  .refine(({ count, options }) => count <= options.length, "Not enough proficiency options");

export const dnd5eClassSchema = z.strictObject({
  ...named, hitDie, saves: z.tuple([dnd5eAbilitySchema, dnd5eAbilitySchema]), proficiencies: listed,
  proficiencyChoices: z.array(proficiencyChoice),
  spellcasting: z.strictObject({ ability: dnd5eAbilitySchema, progression: z.enum(["full", "half", "pact"]) }).optional(),
  levels: z.array(z.strictObject({
    level: z.int().min(1).max(20), features: listed, slots: slots.optional(), cantripsKnown: z.int().nonnegative().optional(),
    spellsKnown: z.int().nonnegative().optional(),
  })).length(20),
}).refine(({ levels }) => levels.every(({ level }, i) => level === i + 1), "Class progression must cover levels 1–20 in order");

const monsterAttack = z.strictObject({
  ...named, bonus: z.int(), reach: z.int().positive().optional(),
  range: z.tuple([z.int().positive(), z.int().positive()]).refine(([normal, long]) => normal <= long).optional(),
  damage: z.array(dnd5eDiceSchema.extend({ type: dnd5eDamageTypeSchema })).min(1),
}).refine(({ reach, range }) => reach !== undefined || range !== undefined, "Attack needs reach or range");

const monsterUsage = z.strictObject({
  name: text,
  recharge: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("roll"), sides: z.literal(6), minimum: z.int().min(1).max(6) }),
    z.strictObject({ kind: z.literal("rest"), rests: z.array(z.enum(["short", "long"])).min(1).max(2) }),
  ]),
});

export const dnd5eMonsterSchema = z.strictObject({
  ...named, cr: z.number().min(0).max(5), xp: z.int().nonnegative(), size: text, creatureType: text, alignment: text,
  ac: z.int().min(1).max(50), hp: z.int().positive(), hitDice: dnd5eDiceSchema, proficiency: z.int().nonnegative(),
  abilities: z.record(dnd5eAbilitySchema, z.int().min(1).max(30)),
  speed: z.record(z.string(), text), senses: z.record(z.string(), z.union([z.int(), text])), languages: z.string(),
  proficiencies: z.record(idSchema, z.int()), vulnerabilities: z.array(dnd5eDamageTypeSchema),
  immunities: z.array(dnd5eDamageTypeSchema), resistances: z.array(dnd5eDamageTypeSchema),
  conditionImmunities: z.array(idSchema), attacks: z.array(monsterAttack).min(1),
  traits: listed, actions: listed, usage: z.array(monsterUsage).optional(),
});

const saveSchema = z.strictObject({ ability: dnd5eAbilitySchema, success: text });
const spellDice = dnd5eDiceSchema.extend({ addCastingModifier: z.literal(true).optional() });
const damageScaling = z.strictObject({
  type: dnd5eDamageTypeSchema, by: z.enum(["slot", "character", "fixed"]), dice: z.record(z.string().regex(/^(?:[0-9]|1[0-9]|20)$/), spellDice),
});
export const dnd5eSpellSchema = z.strictObject({
  ...named, level: z.int().min(0).max(3),
  school: z.enum(["abjuration", "conjuration", "divination", "enchantment", "evocation", "illusion", "necromancy", "transmutation"]),
  castingTime: text, range: text, duration: text, components: z.array(z.enum(["V", "S", "M"])), material: text.optional(),
  concentration: z.boolean(), ritual: z.boolean(), classes: z.array(idSchema), attack: z.enum(["melee", "ranged"]).optional(),
  save: saveSchema.optional(), damage: z.array(damageScaling), upcast: text.optional(), description: listed.min(1),
  resolution: z.enum(["damage", "adjudicated"]),
}).refine(({ resolution, damage, concentration }) => resolution !== "damage" || (damage.length > 0 && !concentration),
  "Automatic damage requires damage dice and no concentration");

export const dnd5eCatalogSchema = z.strictObject({
  classes: z.array(dnd5eClassSchema), monsters: z.array(dnd5eMonsterSchema), spells: z.array(dnd5eSpellSchema),
}).superRefine((catalog, ctx) => {
  for (const [name, entries] of Object.entries(catalog)) {
    if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
      ctx.addIssue({ code: "custom", path: [name], message: "Duplicate catalog id" });
    }
  }
});

export type Dnd5eClass = z.infer<typeof dnd5eClassSchema>;
export type Dnd5eMonster = z.infer<typeof dnd5eMonsterSchema>;
export type Dnd5eSpell = z.infer<typeof dnd5eSpellSchema>;
