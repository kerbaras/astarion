import { idSchema } from "@astarion/package-schema";
import { z } from "zod";

export const ATTRIBUTES = ["body", "reflex", "mind", "will", "presence"] as const;
export const attributeSchema = z.enum(ATTRIBUTES);
const rating = z.int().min(0).max(10);
const hp = z.int().min(0).max(9999);
const modifier = z.int().min(-20).max(20);
const traitId = idSchema.max(64);
const skill = z.strictObject({ attribute: attributeSchema, rank: rating });
const attack = z.strictObject({
  skillId: traitId.optional(),
  attribute: attributeSchema.default("reflex"),
  bonus: modifier.default(0),
  damage: z.strictObject({
    count: z.int().min(0).max(20),
    sides: z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(10), z.literal(12)]),
    flat: modifier.default(0),
  }),
});

export const characterSchema = z.strictObject({
  id: idSchema.max(64), name: z.string().trim().min(1),
  kind: z.enum(["character", "monster"]).default("character"),
  attributes: z.record(attributeSchema, z.int().min(1).max(10)),
  skills: z.record(traitId, skill).default({}),
  defense: z.int().min(0).max(40),
  armor: z.int().min(0).max(20).default(0),
  maxHp: hp.min(1),
  hp: hp.optional(),
  attacks: z.record(traitId, attack).default({}),
}).superRefine((value, context) => {
  if (value.hp !== undefined && value.hp > value.maxHp) context.addIssue({ code: "custom", path: ["hp"], message: "HP exceeds maximum HP" });
  for (const [id, { skillId }] of Object.entries(value.attacks)) {
    if (skillId !== undefined && !Object.hasOwn(value.skills, skillId)) {
      context.addIssue({ code: "custom", path: ["attacks", id, "skillId"], message: `Unknown skill: ${skillId}` });
    }
  }
});

export type Attribute = z.infer<typeof attributeSchema>;
export type Character = z.infer<typeof characterSchema> & { hp: number; dead: boolean; inspiration: number };

const actor = { actorId: idSchema };
const roll = {
  advantage: z.boolean().optional(), disadvantage: z.boolean().optional(),
  useInspiration: z.literal(true).optional(), modifier: modifier.optional(),
};
const trait = { skillId: idSchema.optional(), attribute: attributeSchema.optional() };
const supplied = ({ skillId, attribute }: { skillId?: string; attribute?: Attribute }) => skillId !== undefined || attribute !== undefined;
const traitMessage = "Supply a skill or an attribute";

export const actions = {
  create_character: z.strictObject({ character: characterSchema }),
  check: z.strictObject({ ...actor, ...roll, ...trait, difficulty: z.int().min(0).max(60) }).refine(supplied, traitMessage),
  opposed_check: z.strictObject({
    ...actor, ...roll, ...trait,
    opponent: z.strictObject({ actorId: idSchema, ...trait, modifier: modifier.optional() }).refine(supplied, traitMessage),
  }).refine(supplied, traitMessage),
  attack: z.strictObject({ ...actor, ...roll, targetId: idSchema, attackId: idSchema }),
  damage: z.strictObject({ targetId: idSchema, amount: hp, ignoreArmor: z.literal(true).optional() }),
  heal: z.strictObject({ targetId: idSchema, amount: hp }),
  roll_initiative: z.strictObject({ actors: z.array(idSchema).min(1).max(32) }),
};
