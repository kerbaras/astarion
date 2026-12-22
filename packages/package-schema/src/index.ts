import { z } from "zod";
import { lintAdventureKit } from "./kit-lint.js";
import { campaignPackageV2Schema } from "./kit.js";
import { idSchema, text, packageRulesetSchema } from "./primitives.js";

export { idSchema, rulesetRefSchema } from "./primitives.js";
export { D20_SKILLS, D20_STATS } from "./d20-checks.js";
export {
  dnd5eAbilitySchema, dnd5eCatalogSchema, dnd5eClassSchema, dnd5eDamageTypeSchema, dnd5eDiceSchema, dnd5eMonsterSchema, dnd5eSpellSchema,
} from "./dnd5e-catalog.js";
export type { Dnd5eClass, Dnd5eMonster, Dnd5eSpell } from "./dnd5e-catalog.js";
export { kitAssetSchema } from "./assets.js";
export type { KitAsset } from "./assets.js";
export { campaignPackageV2Schema, kitTopologySchema, npcLootSchema, npcWaresSchema } from "./kit.js";
export type { CampaignPackageV2, NpcLoot, NpcWares, StakesCheckDefinition } from "./kit.js";
export {
  CONNECTION_KINDS, MAX_DANGER_TIER, MEDIA_AUDIENCES, dangerTierSchema, kitConnectionSchema, kitEntitySchema, kitLocationSchema, locationGraph, placeImageSchema,
  sceneConditionSchema, sceneTriggerSchema,
} from "./locations.js";
export type {
  ConnectionKind, KitConnection, KitEntity, KitLocation, LocationGraph, MediaAudience, PlaceImage, SceneCondition, SceneTrigger,
} from "./locations.js";
export {
  EFFECT_TARGETS, TABLE_TRIGGERS, kitTableSchema, tableEffectSchema, tableEntryAt, tableEntrySchema, tableScopeSchema,
  tableShapeIssues, tableTriggerSchema,
} from "./tables.js";
export { REACTION_DEPTH_CAP, kitTriggerSchema, triggerActionSchema, triggerWhenSchema } from "./triggers.js";
export type { KitTrigger, TriggerAction, TriggerWhen } from "./triggers.js";
export type {
  EffectTarget, KitTable, TableEffect, TableEntry, TableScope, TableTrigger, TableTriggerKind,
} from "./tables.js";
const named = { id: idSchema, name: text };
const assetPath = z.string().regex(/^[\w.-]+(?:\/[\w.-]+)*$/)
  .refine((value) => value.split("/").every((segment) => segment !== "." && segment !== ".."));
const coordinates = { x: z.number(), y: z.number() };

export const attitudeSchema = z.enum(["friendly", "neutral", "hostile"]);
export const locationTemplateSchema = z.strictObject({ name: text, description: text.optional() });
export const locationSchema = z.strictObject({
  ...locationTemplateSchema.shape, id: idSchema, regionId: idSchema, ...coordinates,
});
export const slotSchema = z.strictObject({
  id: idSchema, regionId: idSchema, tableId: idSchema, ...coordinates,
});
export const factionSchema = z.strictObject({
  ...named, attitude: attitudeSchema, goals: z.array(text), secrets: z.array(text),
});
export const npcSchema = z.strictObject({
  ...named, factionId: idSchema.optional(), locationId: idSchema.optional(),
  goals: z.array(text), secrets: z.array(text), voiceId: text.optional(),
});
export const consequenceSchema = z.strictObject({
  on: z.literal("npc_killed"), npcId: idSchema, factionId: idSchema, attitude: attitudeSchema,
});

export const tableSchema = z.strictObject({
  id: idSchema,
  entries: z.array(z.strictObject({ weight: z.int().positive(), value: z.json() })).min(1),
});

const goalSchema = z.union([
  text,
  z.strictObject({ type: z.literal("visit_location"), locationId: idSchema, description: text }),
  z.strictObject({ type: z.literal("defeat_npc"), npcId: idSchema }),
]);

const beatSchema = z.strictObject({
  ...named, entryConditions: z.array(z.union([
    text, z.strictObject({ type: z.literal("npc_killed"), npcId: idSchema }),
  ])), goals: z.array(goalSchema),
  exits: z.array(idSchema), failForward: z.array(idSchema), terminal: z.boolean().optional(),
  closingNarration: text.optional(),
});

export const campaignPackageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: idSchema,
  title: text,
  ruleset: packageRulesetSchema,
  language: text,
  toneNotes: z.array(text),
  contentToAvoid: z.array(text),
  spine: z.strictObject({
    entryBeatId: idSchema,
    acts: z.array(z.strictObject({
      ...named,
      chapters: z.array(z.strictObject({ ...named, beats: z.array(beatSchema).min(1) })).min(1),
    })).min(1),
  }),
  world: z.strictObject({
    regions: z.array(z.strictObject(named)).min(1),
    locations: z.array(locationSchema),
    slots: z.array(slotSchema),
    travel: z.array(z.strictObject({ from: idSchema, to: idSchema })),
  }),
  factions: z.array(factionSchema),
  npcs: z.array(npcSchema),
  consequences: z.array(consequenceSchema),
  tables: z.array(tableSchema),
  encounters: z.array(z.strictObject({
    ...named, statBlocks: z.array(z.record(z.string(), z.json())),
  })),
  puzzles: z.array(z.strictObject({
    ...named, initialState: idSchema, states: z.array(idSchema).min(1),
    transitions: z.array(z.strictObject({ from: idSchema, to: idSchema, action: text })),
    solutions: z.array(idSchema).min(1),
  })),
  rules: z.strictObject({
    classes: z.record(idSchema, z.json()), skills: z.record(idSchema, z.json()),
    items: z.record(idSchema, z.json()),
  }),
  audio: z.strictObject({ narratorVoiceId: text, cues: z.record(idSchema, assetPath) }),
  art: z.strictObject({ scenes: z.record(idSchema, assetPath), mapTiles: z.record(idSchema, assetPath) }),
});

export type CampaignPackage = z.infer<typeof campaignPackageSchema>;
export const campaignPackageJsonSchema = z.toJSONSchema(campaignPackageSchema);

function lint(campaign: CampaignPackage): string[] {
  const issues: string[] = [];
  function index<T extends { id: string }>(items: readonly T[], kind: string): Map<string, T> {
    const entries = new Map<string, T>();
    for (const item of items) {
      if (entries.has(item.id)) issues.push(`Duplicate ${kind}: ${item.id}`);
      entries.set(item.id, item);
    }
    return entries;
  }
  const acts = campaign.spine.acts;
  index(acts, "act");
  const chapters = acts.flatMap((act) => act.chapters);
  index(chapters, "chapter");
  const beats = index(chapters.flatMap((chapter) => chapter.beats), "beat");
  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const beat of beats.values()) {
    const destinations = [...beat.exits, ...beat.failForward];
    if (beat.terminal && destinations.length) issues.push(`Terminal beat ${beat.id} has exits`);
    forward.set(beat.id, destinations);
    for (const target of destinations) {
      if (!beats.has(target)) issues.push(`Beat ${beat.id} points to unknown beat ${target}`);
      backward.set(target, [...(backward.get(target) ?? []), beat.id]);
    }
  }
  function reachable(graph: ReadonlyMap<string, readonly string[]>, roots: string[]): Set<string> {
    const seen = new Set<string>();
    const pending = [...roots];
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const target of graph.get(id) ?? []) pending.push(target);
    }
    return seen;
  }
  const entry = campaign.spine.entryBeatId;
  if (!beats.has(entry)) issues.push(`Unknown entry beat: ${entry}`);
  const fromEntry = reachable(forward, [entry]);
  const toEnding = reachable(backward, [...beats.values()].filter((beat) => beat.terminal).map((beat) => beat.id));
  for (const id of beats.keys()) {
    if (!fromEntry.has(id)) issues.push(`Unreachable beat: ${id}`);
    if (!toEnding.has(id)) issues.push(`Beat has no path to a terminal beat: ${id}`);
  }

  const { world } = campaign;
  const regions = index(world.regions, "region");
  const locations = index([...world.locations, ...world.slots], "location or slot");
  const tables = index(campaign.tables, "table");
  const factions = index(campaign.factions, "faction");
  const npcs = index(campaign.npcs, "NPC");
  for (const beat of beats.values()) {
    for (const goal of beat.goals) {
      if (typeof goal === "string") continue;
      if (goal.type === "visit_location" && !locations.has(goal.locationId)) {
        issues.push(`Unknown location in goal for beat ${beat.id}: ${goal.locationId}`);
      }
      if (goal.type === "defeat_npc" && !npcs.has(goal.npcId)) {
        issues.push(`Unknown NPC in goal for beat ${beat.id}: ${goal.npcId}`);
      }
    }
    for (const condition of beat.entryConditions) {
      if (typeof condition !== "string" && !npcs.has(condition.npcId)) {
        issues.push(`Unknown NPC in entry condition for beat ${beat.id}: ${condition.npcId}`);
      }
    }
  }
  for (const location of locations.values()) {
    if (!regions.has(location.regionId)) issues.push(`Unknown region for location ${location.id}`);
  }
  for (const table of tables.values()) {
    if (!Number.isSafeInteger(table.entries.reduce((sum, entry) => sum + entry.weight, 0))) {
      issues.push(`Weights exceed safe integer range for table ${table.id}`);
    }
  }
  for (const slot of world.slots) {
    const table = tables.get(slot.tableId);
    if (!table || table.entries.some((entry) => !locationTemplateSchema.safeParse(entry.value).success)) {
      issues.push(`Slot ${slot.id} needs a table of location templates`);
    }
  }
  for (const { from, to } of world.travel) {
    if (!locations.has(from) || !locations.has(to)) issues.push(`Unknown travel endpoint: ${from} → ${to}`);
  }
  for (const npc of npcs.values()) {
    if (npc.factionId && !factions.has(npc.factionId)) issues.push(`Unknown faction for NPC ${npc.id}`);
    if (npc.locationId && !locations.has(npc.locationId)) issues.push(`Unknown location for NPC ${npc.id}`);
  }
  for (const rule of campaign.consequences) {
    if (!npcs.has(rule.npcId) || !factions.has(rule.factionId)) {
      issues.push(`Unknown NPC or faction in consequence: ${rule.npcId} → ${rule.factionId}`);
    }
  }
  index(campaign.encounters, "encounter");
  for (const puzzle of index(campaign.puzzles, "puzzle").values()) {
    const states = new Set(puzzle.states);
    const referenced = [puzzle.initialState, ...puzzle.solutions,
      ...puzzle.transitions.flatMap(({ from, to }) => [from, to])];
    if (states.size !== puzzle.states.length || referenced.some((state) => !states.has(state))) {
      issues.push(`Duplicate or unknown state in puzzle ${puzzle.id}`);
    }
  }
  return issues;
}

export function parseCampaignPackage(input: unknown): CampaignPackage {
  return validateCampaign(campaignPackageSchema.parse(input));
}

export const adventurePackageSchema = z.discriminatedUnion("schemaVersion", [
  campaignPackageSchema, campaignPackageV2Schema,
]);
export const adventurePackageJsonSchema = z.toJSONSchema(adventurePackageSchema);
export type AdventurePackage = z.infer<typeof adventurePackageSchema>;

export function parseAdventurePackage(input: unknown): AdventurePackage {
  return validateCampaign(adventurePackageSchema.parse(input));
}

function validateCampaign<T extends AdventurePackage>(campaign: T): T {
  const issues = campaign.schemaVersion === 1 ? lint(campaign) : lintAdventureKit(campaign.kit);
  if (issues.length) throw new Error(`Invalid campaign package:\n${issues.join("\n")}`);
  return campaign;
}
