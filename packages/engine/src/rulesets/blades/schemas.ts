import { idSchema } from "@astarion/package-schema";
import { z } from "zod";

export const ACTION_ATTRIBUTES = {
  hunt: "insight", study: "insight", survey: "insight", tinker: "insight",
  finesse: "prowess", prowl: "prowess", skirmish: "prowess", wreck: "prowess",
  attune: "resolve", command: "resolve", consort: "resolve", sway: "resolve",
} as const;
export const ATTRIBUTES = ["insight", "prowess", "resolve"] as const;
export const POSITIONS = ["controlled", "risky", "desperate"] as const;
export const EFFECTS = ["zero", "limited", "standard", "great", "extreme"] as const;
export const HARM_LEVELS = ["lesser", "moderate", "severe"] as const;
export const HARM_SLOTS = { lesser: 2, moderate: 2, severe: 1 } as const;
export const PUSHES = ["dice", "effect", "help"] as const;
export const CLOCK_SIZES = [4, 6, 8, 12] as const;

type ActionName = keyof typeof ACTION_ATTRIBUTES;
const actionName = z.enum(Object.keys(ACTION_ATTRIBUTES) as [ActionName, ...ActionName[]]);
const attribute = z.enum(ATTRIBUTES);
const text = z.string().trim().min(1).max(120);
const harmLevel = (level: keyof typeof HARM_SLOTS) => z.array(text).max(HARM_SLOTS[level]).default([]);

export const scoundrelSchema = z.strictObject({
  id: idSchema.max(64), name: text,
  playbook: text.optional(),
  actions: z.partialRecord(actionName, z.int().min(0).max(4)).default({}),
  stressMax: z.int().min(1).max(12).default(9),
  stress: z.int().min(0).max(12).default(0),
  trauma: z.int().min(0).max(3).default(0),
  armor: z.int().min(0).max(3).default(0),
  harm: z.strictObject({ lesser: harmLevel("lesser"), moderate: harmLevel("moderate"), severe: harmLevel("severe") })
    .default({ lesser: [], moderate: [], severe: [] }),
}).refine(({ stress, stressMax }) => stress <= stressMax, { path: ["stress"], message: "Stress exceeds the stress track" });

export const clockSchema = z.strictObject({
  id: idSchema.max(64), name: text,
  segments: z.int().refine((size) => (CLOCK_SIZES as readonly number[]).includes(size), "Clocks have 4, 6, 8 or 12 segments"),
  filled: z.int().min(0).max(12).default(0),
}).refine(({ segments, filled }) => filled <= segments, { path: ["filled"], message: "A clock cannot be more than full" });

export type ActionRating = ActionName;
export type Attribute = z.infer<typeof attribute>;
export type Effect = (typeof EFFECTS)[number];
export type HarmLevel = (typeof HARM_LEVELS)[number];
export type Clock = z.infer<typeof clockSchema>;
export type Scoundrel = z.infer<typeof scoundrelSchema> & {
  xp: Record<Attribute, number>; armorUsed: number; healing: number; dead: boolean; retired: boolean;
};

const actor = { actorId: idSchema };
const tickable = { clockId: idSchema.optional() };
const dicePool = z.int().min(0).max(10);
const harmInput = z.strictObject({ level: z.int().min(1).max(4), description: text });
export const actions = {
  create_scoundrel: z.strictObject({ scoundrel: scoundrelSchema }),
  create_clock: z.strictObject({ clock: clockSchema }),
  action_roll: z.strictObject({
    ...actor, ...tickable, action: actionName, position: z.enum(POSITIONS), effect: z.enum(EFFECTS),
    push: z.array(z.enum(PUSHES)).min(1).max(PUSHES.length)
      .refine((pushes) => new Set(pushes).size === pushes.length, "Push for each benefit once").optional(), devilsBargain: z.literal(true).optional(), assistId: idSchema.optional(),
    harmApplies: z.boolean().default(true),
  }).refine(({ actorId, assistId }) => actorId !== assistId, "A scoundrel cannot assist their own roll")
    .refine(({ push, devilsBargain }) => !(push?.includes("dice") && devilsBargain), "Push for a die or take the Devil's Bargain, not both"),
  resistance_roll: z.strictObject({ ...actor, attribute, harm: harmInput.optional() }),
  use_armor: z.strictObject({ ...actor, harm: harmInput.optional() }),
  fortune_roll: z.strictObject({ ...tickable, dice: dicePool, label: text, rollerId: idSchema.default("gm") }),
  stress: z.strictObject({ ...actor, amount: z.int().min(-12).max(12).refine((amount) => amount !== 0, "Stress must change") }),
  harm: z.strictObject({ ...actor, ...harmInput.shape }),
  tick_clock: z.strictObject({ clockId: idSchema, ticks: z.int().min(-12).max(12).refine((ticks) => ticks !== 0, "Ticks must change") }),
  indulge_vice: z.strictObject({ ...actor }),
  recover: z.strictObject({ ...actor, healerId: idSchema.optional(), dice: dicePool.optional() })
    .refine(({ healerId, dice }) => (healerId === undefined) !== (dice === undefined), "Supply a healer or a fortune dice pool"),
  end_score: z.strictObject({}),
};
