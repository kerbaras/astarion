import { z } from "zod";

export const idSchema = z.string().regex(/^[a-z][a-z0-9_-]*$/);
export const text = z.string().trim().min(1);
export const rulesetRefSchema = z.strictObject({ id: idSchema, version: text });
export const packageRulesetSchema = rulesetRefSchema.default(() => ({ id: "astarion-d20", version: "0.3.0" }));
