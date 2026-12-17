import { z } from "zod";
import { idSchema, text } from "./primitives.js";

/** Moments the engine rolls a table on its own; `gather_rumors` is declared by the Game Master asking around. */
export const TABLE_TRIGGERS = ["new_day", "enter_location", "gather_rumors", "spell_cast"] as const;
export type TableTriggerKind = (typeof TABLE_TRIGGERS)[number];

export const tableTriggerSchema = z.discriminatedUnion("on", [
  z.strictObject({ on: z.literal("new_day") }),
  z.strictObject({ on: z.literal("enter_location") }),
  z.strictObject({ on: z.literal("gather_rumors") }),
  z.strictObject({ on: z.literal("spell_cast"), minLevel: z.int().min(1).max(9) }),
]);
export type TableTrigger = z.infer<typeof tableTriggerSchema>;

/** Where a table may be rolled: anywhere, while the party is at a location, or while it is in one scene. */
export const tableScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("global") }),
  z.strictObject({ kind: z.literal("location"), locationId: idSchema }),
  z.strictObject({ kind: z.literal("scene"), sceneId: idSchema }),
]);
export type TableScope = z.infer<typeof tableScopeSchema>;

export const EFFECT_TARGETS = ["actor", "party", "location"] as const;
export type EffectTarget = (typeof EFFECT_TARGETS)[number];

/**
 * A lasting change the engine records on a hero (`actor`: the one who triggered the roll), the whole party, or the
 * location. It ends after `durationMinutes` of game time, or earlier when the Game Master reports `endsWhen` happened.
 */
export const tableEffectSchema = z.strictObject({
  name: text,
  text,
  target: z.enum(EFFECT_TARGETS),
  durationMinutes: z.int().positive().optional(),
  endsWhen: text.optional(),
});
export type TableEffect = z.infer<typeof tableEffectSchema>;

/** Inclusive die faces an entry covers. */
const range = z.tuple([z.int().positive(), z.int().positive()]).refine(([low, high]) => low <= high, "range must be [low, high]");
export const tableEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ range, kind: z.literal("none") }),
  z.strictObject({ range, kind: z.literal("cue"), cue: text }),
  z.strictObject({ range, kind: z.literal("effect"), effect: tableEffectSchema }),
  z.strictObject({ range, kind: z.literal("move_entity"), entityId: idSchema, toLocationId: idSchema, cue: text.optional() }),
  z.strictObject({ range, kind: z.literal("invention"), guidance: text.optional() }),
]);
export type TableEntry = z.infer<typeof tableEntrySchema>;

/**
 * A kit roll table. The engine rolls `die` (a dN) and picks the entry whose range holds the face. Results stay hidden
 * until the party learns them, unless `reveal: "on_roll"` (the table's effects are plain to see). With `skipHeard`,
 * entries the party already heard from this table are left out of the roll.
 */
export const kitTableSchema = z.strictObject({
  id: idSchema,
  name: text,
  die: z.int().min(2).max(100),
  scope: tableScopeSchema,
  triggers: z.array(tableTriggerSchema).optional(),
  reveal: z.literal("on_roll").optional(),
  skipHeard: z.literal(true).optional(),
  entries: z.array(tableEntrySchema).min(1),
});
export type KitTable = z.infer<typeof kitTableSchema>;

/** The entry a die face lands on. */
export function tableEntryAt(table: Pick<KitTable, "entries">, face: number): number {
  return table.entries.findIndex(({ range: [low, high] }) => low <= face && face <= high);
}

/** Problems with a table's own shape: its entries must cover every face of its die exactly once. */
export function tableShapeIssues(table: KitTable): string[] {
  const issues: string[] = [];
  const covered = new Array<number>(table.die + 1).fill(0);
  for (const { range: [low, high] } of table.entries) {
    if (high > table.die) issues.push(`Table ${table.id} entry ${low}-${high} exceeds its d${table.die}`);
    for (let face = low; face <= Math.min(high, table.die); face++) covered[face]++;
  }
  const missing = covered.flatMap((count, face) => face > 0 && count === 0 ? [face] : []);
  const doubled = covered.flatMap((count, face) => count > 1 ? [face] : []);
  if (missing.length) issues.push(`Table ${table.id} leaves faces ${missing.join(", ")} uncovered`);
  if (doubled.length) issues.push(`Table ${table.id} covers faces ${doubled.join(", ")} more than once`);
  if (table.skipHeard && table.entries.some(({ kind }) => kind !== "cue")) {
    issues.push(`Table ${table.id} skips heard entries, so every entry must be a cue`);
  }
  return issues;
}
