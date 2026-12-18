import { z } from "zod";
import { idSchema, text } from "./primitives.js";

export const kitAssetSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(["image", "map", "handout"]),
  title: text,
  src: z.string().regex(/^\/handouts\/[a-zA-Z0-9_-][\w.-]*\.(?:png|webp|svg)$/),
  caption: text.optional(),
  revealedByDefault: z.boolean().optional(),
});
export type KitAsset = z.infer<typeof kitAssetSchema>;
