import { z } from "zod";
import { idSchema } from "./primitives.js";

/** How many reactions deep one beat may chain: a trigger fired by a trigger fired by a trigger, and no further. */
export const REACTION_DEPTH_CAP = 3;

/**
 * When a trigger fires. `beat` counts table beats: it fires on every `every`-th beat, and with a `locationId` only while
 * the party is there, catching up once for the periods it missed when the party arrives.
 */
export const triggerWhenSchema = z.discriminatedUnion("on", [
  z.strictObject({ on: z.literal("beat"), every: z.int().min(1).max(500), locationId: idSchema.optional() }),
  z.strictObject({ on: z.literal("scene_entered"), sceneId: idSchema }),
  z.strictObject({ on: z.literal("feature_transitioned"), sceneId: idSchema, featureId: idSchema }),
  z.strictObject({ on: z.literal("table_rolled"), tableId: idSchema }),
]);
export type TriggerWhen = z.infer<typeof triggerWhenSchema>;

/** What the engine does when a trigger fires: roll a kit table, or have an NPC burst into the party's scene to fight. */
export const triggerActionSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("roll_table"), tableId: idSchema }),
  z.strictObject({ do: z.literal("ambush"), npcId: idSchema }),
]);
export type TriggerAction = z.infer<typeof triggerActionSchema>;

/**
 * A rule the engine runs on its own. Kits preset them and the Game Master adds more mid-game; both share this shape.
 * `chance` is the percent it goes off each time it fires; without `repeat` it is spent once it goes off.
 */
export const kitTriggerSchema = z.strictObject({
  id: idSchema,
  when: triggerWhenSchema,
  then: z.array(triggerActionSchema).min(1).max(3),
  chance: z.int().min(1).max(99).optional(),
  repeat: z.literal(true).optional(),
});
export type KitTrigger = z.infer<typeof kitTriggerSchema>;
