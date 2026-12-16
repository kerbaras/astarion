import {
  consequenceSchema, factionSchema, idSchema, locationSchema, npcSchema, rulesetRefSchema, slotSchema, tableSchema,
} from "@astarion/package-schema";
import { z } from "zod";
import { rollAnswerSchema, rollRequestSchema } from "./dice.js";
import { drawSchema, seedSchema } from "./rng.js";
import {
  endCombatSchema, joinCombatSchema, leaveCombatSchema, nextTurnSchema, startCombatSchema, turnStartedSchema,
} from "./turns.js";

const envelope = {
  seq: z.int().positive(),
  sessionId: idSchema,
  actor: z.string().min(1),
  rng: z.array(drawSchema),
};

const snapshotSchema = z.strictObject({
  eventVersion: z.literal(1),
  rngAlgorithm: z.literal("splitmix64-indexed-v1"),
  runtimeVersion: z.literal(1).optional(),
  packageHash: z.hash("sha256").optional(),
  campaignPackage: z.json().optional(),
  seed: seedSchema,
  campaignId: idSchema,
  ruleset: rulesetRefSchema,
  locations: z.array(locationSchema),
  travel: z.array(z.strictObject({ from: idSchema, to: idSchema })),
  slots: z.array(slotSchema),
  tables: z.array(tableSchema),
  factions: z.array(factionSchema),
  npcs: z.array(npcSchema),
  consequences: z.array(consequenceSchema),
}).refine(({ runtimeVersion, packageHash, campaignPackage }) =>
  runtimeVersion === undefined ? packageHash === undefined && campaignPackage === undefined
    : packageHash !== undefined && campaignPackage !== undefined,
{ message: "A runtime version and campaign package pin must be recorded together" });

const moveParty = z.strictObject({ locationId: idSchema });
const killNpc = z.strictObject({ npcId: idSchema });
const npcArrival = z.strictObject({ npcId: idSchema, path: z.array(idSchema).min(1) });
const stalledExploration = z.strictObject({
  leadHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(32).optional(),
});
const rollDice = z.strictObject({ count: z.int().min(1).max(1000), sides: z.int().min(2).max(Math.floor(Number.MAX_SAFE_INTEGER / 1000)) });
const rollTable = z.strictObject({ tableId: idSchema });
const declareFact = z.strictObject({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["npc", "place_detail"]),
  locationId: idSchema,
});

function hasProtoKey(value: unknown): boolean {
  return value !== null && typeof value === "object"
    && (Object.hasOwn(value, "__proto__") || Object.values(value).some(hasProtoKey));
}

const safeJson = z.unknown()
  .refine((value) => !hasProtoKey(value), { message: "JSON must not contain a __proto__ key" })
  .pipe(z.json());
const resolveRule = z.strictObject({
  action: z.string().trim().min(1).max(64),
  revision: z.int().positive().optional(),
  args: z.unknown()
    .refine((value) => !hasProtoKey(value), { message: "JSON must not contain a __proto__ key" })
    .pipe(z.record(z.string(), safeJson)),
  manual: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
  rolls: z.array(idSchema).min(1).max(32).optional(),
});
const answerRoll = z.strictObject({ rollId: idSchema, answer: rollAnswerSchema.optional() });
const cancelRoll = z.strictObject({ rollId: idSchema });
const sheetSchema = z.unknown()
  .refine((value) => !hasProtoKey(value), { message: "Sheet must not contain a __proto__ key" })
  .pipe(z.record(z.string(), z.json()));
const setSheet = z.strictObject({ playerId: idSchema, sheet: sheetSchema });
const setInventory = z.strictObject({ playerId: idSchema, itemId: idSchema, quantity: z.int().nonnegative() });
const grantXp = z.strictObject({ playerId: idSchema, amount: z.int().positive() });
const setQuest = z.strictObject({ questId: idSchema, flag: z.json() });
const setScene = z.strictObject({ sceneId: idSchema });
const setInitiative = z.strictObject({ order: z.array(idSchema) });

export const commandSchema = z.discriminatedUnion("type", [
  moveParty.extend({ type: z.literal("move_party") }),
  killNpc.extend({ type: z.literal("kill_npc") }),
  npcArrival.extend({ type: z.literal("bring_npc_to_party") }),
  stalledExploration.extend({ type: z.literal("record_stalled_exploration") }),
  rollDice.extend({ type: z.literal("roll_dice") }),
  rollTable.extend({ type: z.literal("roll_table") }),
  setSheet.extend({ type: z.literal("set_sheet") }),
  setInventory.extend({ type: z.literal("set_inventory") }),
  grantXp.extend({ type: z.literal("grant_xp") }),
  setQuest.extend({ type: z.literal("set_quest") }),
  setScene.extend({ type: z.literal("set_scene") }),
  startCombatSchema.extend({ type: z.literal("start_combat") }),
  nextTurnSchema.extend({ type: z.literal("next_turn") }),
  joinCombatSchema.extend({ type: z.literal("join_combat") }),
  leaveCombatSchema.extend({ type: z.literal("leave_combat") }),
  endCombatSchema.extend({ type: z.literal("end_combat") }),
  declareFact.extend({ type: z.literal("declare_fact") }),
  resolveRule.omit({ revision: true }).extend({ type: z.literal("resolve_rule") }),
  answerRoll.extend({ type: z.literal("answer_roll") }),
  cancelRoll.extend({ type: z.literal("cancel_roll") }),
]);

export const eventSchemaV1 = z.discriminatedUnion("type", [
  z.strictObject({ ...envelope, type: z.literal("run_started"), payload: snapshotSchema }),
  z.strictObject({
    ...envelope, type: z.literal("location_instantiated"), payload: locationSchema,
  }),
  z.strictObject({ ...envelope, type: z.literal("party_moved"), payload: moveParty }),
  z.strictObject({ ...envelope, type: z.literal("npc_killed"), payload: killNpc }),
  z.strictObject({ ...envelope, type: z.literal("npc_arrived"), payload: npcArrival }),
  z.strictObject({ ...envelope, type: z.literal("exploration_stalled"), payload: stalledExploration }),
  z.strictObject({ ...envelope, type: z.literal("dice_rolled"), payload: rollDice }),
  z.strictObject({
    ...envelope, type: z.literal("table_rolled"),
    payload: z.strictObject({ tableId: idSchema, entryIndex: z.int().nonnegative() }),
  }),
  z.strictObject({ ...envelope, type: z.literal("sheet_set"), payload: setSheet }),
  z.strictObject({ ...envelope, type: z.literal("inventory_set"), payload: setInventory }),
  z.strictObject({ ...envelope, type: z.literal("xp_granted"), payload: grantXp }),
  z.strictObject({ ...envelope, type: z.literal("quest_set"), payload: setQuest }),
  z.strictObject({ ...envelope, type: z.literal("scene_set"), payload: setScene }),
  // Logs recorded before the turn machine; no command produces it any more.
  z.strictObject({ ...envelope, type: z.literal("initiative_set"), payload: setInitiative }),
  z.strictObject({ ...envelope, type: z.literal("combat_started"), payload: startCombatSchema }),
  z.strictObject({ ...envelope, type: z.literal("turn_started"), payload: turnStartedSchema }),
  z.strictObject({ ...envelope, type: z.literal("combatant_joined"), payload: joinCombatSchema }),
  z.strictObject({ ...envelope, type: z.literal("combatant_left"), payload: leaveCombatSchema }),
  z.strictObject({ ...envelope, type: z.literal("combat_ended"), payload: endCombatSchema }),
  z.strictObject({ ...envelope, type: z.literal("fact_declared"), payload: declareFact }),
  z.strictObject({
    ...envelope, type: z.literal("rule_resolved"), payload: resolveRule.extend({ outcome: safeJson }),
  }),
  z.strictObject({
    ...envelope, type: z.literal("roll_requested"),
    payload: z.strictObject({ rollId: idSchema, request: rollRequestSchema, pending: resolveRule }),
  }),
  z.strictObject({
    ...envelope, type: z.literal("roll_answered"),
    payload: z.strictObject({ rollId: idSchema, by: z.enum(["player", "engine"]), answer: rollAnswerSchema }),
  }),
  z.strictObject({ ...envelope, type: z.literal("roll_cancelled"), payload: cancelRoll }),
]);

export type Command = z.infer<typeof commandSchema>;
export type CanonEvent = z.infer<typeof eventSchemaV1>;
export type RunStarted = Extract<CanonEvent, { type: "run_started" }>;
export type RuleRequest = z.infer<typeof resolveRule>;
export type EventContext = Pick<CanonEvent, "sessionId" | "actor">;
