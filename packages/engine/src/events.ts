import {
  CONNECTION_KINDS, TABLE_TRIGGERS, consequenceSchema, dangerTierSchema, factionSchema, idSchema, kitTopologySchema, locationSchema, npcLootSchema, npcSchema,
  rulesetRefSchema,
  slotSchema, tableEffectSchema, tableSchema, kitTriggerSchema } from "@astarion/package-schema";
import { z } from "zod";
import { checkOptionsSchema } from "./check-options.js";
import { rollAnswerSchema, rollRequestSchema } from "./dice.js";
import { drawSchema, seedSchema } from "./rng.js";
import { MONSTER_RANK_IDS } from "./rulesets/d20/constants.js";
import { zoneIdSchema } from "./rulesets/d20/schemas.js";
import {
  endCombatSchema, joinCombatSchema, leaveCombatSchema, nextTurnSchema, startCombatSchema, turnStartedSchema,
} from "./turns.js";

const envelope = {
  seq: z.int().positive(),
  sessionId: idSchema,
  actor: z.string().min(1),
  rng: z.array(drawSchema),
};

const snapshotVersion = {
  eventVersion: z.literal(1),
  rngAlgorithm: z.literal("splitmix64-indexed-v1"),
};
const snapshotFields = {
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
};
const snapshotSchema = z.strictObject({
  ...snapshotVersion, runtimeVersion: z.literal(1).optional(),
  packageHash: z.hash("sha256").optional(), campaignPackage: z.json().optional(),
  ...snapshotFields,
}).refine(({ runtimeVersion, packageHash, campaignPackage }) =>
  runtimeVersion === undefined ? packageHash === undefined && campaignPackage === undefined
    : packageHash !== undefined && campaignPackage !== undefined,
{ message: "A runtime version and campaign package pin must be recorded together" });
const kitSnapshotSchema = z.strictObject({
  ...snapshotVersion, ...snapshotFields, runtimeVersion: z.literal(2),
  packageHash: z.hash("sha256"), campaignPackage: z.json(), topologyId: idSchema,
  locations: z.tuple([]), travel: z.tuple([]), slots: z.tuple([]), tables: z.tuple([]),
  factions: z.tuple([]), npcs: z.tuple([]), consequences: z.tuple([]),
});
const generatedSnapshotSchema = kitSnapshotSchema.extend({
  runtimeVersion: z.literal(3), topologyId: idSchema.optional(), checkOptions: checkOptionsSchema.optional(),
});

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
  inspiration: z.literal(true).optional(),
});
const answerRoll = z.strictObject({ rollId: idSchema, answer: rollAnswerSchema.optional() });
const cancelRoll = z.strictObject({ rollId: idSchema });
const acceptAction = z.strictObject({
  actionId: idSchema, turn: z.int().positive(), playerId: idSchema, input: z.string().regex(/^[0-9a-f]{64}$/),
});
const resolveAction = z.strictObject({ actionId: idSchema });
export const actionRejectionReasons = ["adventure_ended", "roll_cancelled", "turn_advanced"] as const;
const rejectAction = z.strictObject({ actionId: idSchema, reason: z.enum(actionRejectionReasons) });
const sheetSchema = z.unknown()
  .refine((value) => !hasProtoKey(value), { message: "Sheet must not contain a __proto__ key" })
  .pipe(z.record(z.string(), z.json()));
const setSheet = z.strictObject({ playerId: idSchema, sheet: sheetSchema });
const setInventory = z.strictObject({ playerId: idSchema, itemId: idSchema, quantity: z.int().nonnegative() });
const grantXp = z.strictObject({ playerId: idSchema, amount: z.int().positive() });
const setQuest = z.strictObject({ questId: idSchema, flag: z.json() });
const setScene = z.strictObject({ sceneId: idSchema });
const setInitiative = z.strictObject({ order: z.array(idSchema) });

const cause = z.strictObject({ sourceId: idSchema, eventSeq: z.int().positive().optional() });
const sceneScope = { sceneId: idSchema, cause };
const recipients = z.array(idSchema).min(1).refine((ids) => new Set(ids).size === ids.length, "Duplicate recipient");
const enterScene = z.strictObject({ ...sceneScope, routeId: idSchema.optional() });
const exitScene = z.strictObject(sceneScope);
const transitionFeature = z.strictObject({ ...sceneScope, featureId: idSchema, transitionId: idSchema });
const localMoveFields = { ...sceneScope, actorId: idSchema };
const stepLocal = z.strictObject({
  ...localMoveFields, action: z.literal("step"), targetZone: zoneIdSchema,
  targetId: idSchema.optional(), reposition: z.literal(true).optional(),
});
const standLocal = z.strictObject({ ...localMoveFields, action: z.literal("stand_up") });
const localMove = z.discriminatedUnion("action", [stepLocal, standLocal]);
export const navigationSchema = z.strictObject({
  fromLocationId: idSchema,
  connectionIds: z.array(idSchema).min(1),
});
const travel = z.strictObject({ ...sceneScope, routeId: idSchema, actorIds: recipients, navigation: navigationSchema.optional() });
const stuntFeature = z.strictObject({
  ...sceneScope, actorId: idSchema, source: z.strictObject({ kind: z.literal("feature"), id: idSchema }), transitionId: idSchema,
});
const revealClue = z.strictObject({
  ...sceneScope, clueId: idSchema, method: z.enum(["inspect", "trigger", "ask"]), sourceId: idSchema, recipients,
});
const handoffClue = z.strictObject({
  ...sceneScope, clueId: idSchema, playerId: idSchema, fromId: idSchema, toId: idSchema, open: z.literal(true).optional(),
  recovered: z.literal(true).optional(),
});
const changeNpcDisposition = z.strictObject({ ...sceneScope, npcId: idSchema, disposition: idSchema });
const lootBody = z.strictObject({ ...sceneScope, npcId: idSchema, playerId: idSchema });
const stealFromNpc = z.strictObject({ ...sceneScope, npcId: idSchema, playerId: idSchema, itemId: idSchema.optional() });
const buyWare = z.strictObject({ ...sceneScope, npcId: idSchema, playerId: idSchema, wareId: idSchema, quantity: z.int().positive().max(99) });
const dialogueResponse = z.union([
  z.strictObject({ kind: z.literal("answer"), clueId: idSchema }),
  z.strictObject({ kind: z.literal("identity") }),
  z.strictObject({ kind: z.literal("known"), answerId: idSchema }),
  z.strictObject({ kind: z.literal("refusal"), reason: z.literal("boundary") }),
  z.strictObject({ kind: z.literal("refusal"), reason: z.literal("gated"), clueId: idSchema }),
  z.strictObject({ kind: z.literal("refusal"), reason: z.literal("unknown") }),
  z.strictObject({ kind: z.literal("deal"), offerId: idSchema, escort: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal("escort") }),
  z.strictObject({ kind: z.literal("part") }),
  z.strictObject({ kind: z.literal("farewell") }),
  z.strictObject({ kind: z.literal("acknowledge"), offerId: idSchema }),
  z.strictObject({ kind: z.literal("offer"), offerId: idSchema }),
  z.strictObject({ kind: z.literal("agenda") }),
  z.strictObject({ kind: z.literal("fear") }),
]);
const npcDialogue = z.strictObject({ ...sceneScope, npcId: idSchema, recipients, response: dialogueResponse });
const recordNpcUtterance = z.strictObject({
  ...sceneScope, npcId: idSchema, gist: z.string().trim().min(1),
  disclosures: z.array(idSchema).refine((ids) => new Set(ids).size === ids.length, "Duplicate disclosure"), recipients,
  narrativeHandoff: z.strictObject({ answerId: idSchema, lead: z.string().min(1) }).optional(),
  propIds: z.array(idSchema).min(1).optional(),
});
const recordNpcPromise = z.strictObject({
  ...sceneScope, npcId: idSchema, owedTo: recipients, what: z.string().trim().min(1),
  clueId: idSchema.optional(), featureId: idSchema.optional(),
});
const advanceClock = z.strictObject({ ...sceneScope, clockId: idSchema, amount: z.int().positive() });
const useBossTactic = z.strictObject({ actorId: idSchema });
const bossTacticUsed = z.strictObject({
  ...envelope, type: z.literal("boss_tactic_used"), payload: useBossTactic.extend({
    sceneId: idSchema, cue: z.string().min(1), tactic: z.string().min(1),
    effect: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.enum(["entangle", "push", "frighten"]), targetId: idSchema }),
      z.strictObject({ kind: z.literal("advance_clock"), clockId: idSchema }),
    ]),
  }),
});
const checkParticipant = { checkId: idSchema, playerId: idSchema };
const declareCheckHelp = z.strictObject({
  ...checkParticipant, participation: z.string().trim().min(1),
});
const resolveStakesCheck = z.strictObject({
  ...checkParticipant, manual: z.boolean().optional(), helpSeq: z.int().positive().optional(),
  helpSeqs: z.array(z.int().positive()).min(2).optional(),
  inspiration: z.literal(true).optional(),
});

const completeExplorationTurn = z.strictObject({
  sceneId: idSchema, turn: z.int().positive(), seatIds: recipients,
  actedIds: z.array(idSchema), passedIds: z.array(idSchema),
});
const setPressurePaused = z.strictObject({ paused: z.boolean() });
const declineSpotlight = z.strictObject({ sceneId: idSchema, playerId: idSchema });
const reason = z.string().trim().min(1).max(300);
/** Price bands in po that bound the goods the Game Master stocks on the spot, by kind of goods. */
export const SPAWN_PRICE_BANDS = {
  provisiones: [1, 5], equipo: [1, 50], herramienta: [1, 50], arma: [1, 50], armadura: [5, 1500], curiosidad: [1, 25],
} as const satisfies Record<string, readonly [number, number]>;
const spawnedId = idSchema.refine((id) => id !== "coins", "Use coins only for money");
const spawnedName = z.string().trim().min(1).max(80);
const spawnStock = z.strictObject({
  kind: z.literal("stock"), npcId: idSchema, reason,
  wares: z.array(z.strictObject({
    id: spawnedId, name: spawnedName, price: z.int().positive(),
    category: z.enum(Object.keys(SPAWN_PRICE_BANDS) as [keyof typeof SPAWN_PRICE_BANDS]),
  })).min(1).max(6),
});
const spawnItem = z.strictObject({
  kind: z.literal("item"), npcId: idSchema, reason,
  item: z.strictObject({ id: spawnedId, name: spawnedName, quantity: z.int().positive().max(20) }),
});
const changeLocationScene = z.strictObject({ locationId: idSchema, sceneId: idSchema, reason });
const sceneText = z.string().trim().min(1).max(400);
const authoredFeature = z.strictObject({
  id: idSchema, name: z.string().trim().min(1).max(80), initialState: idSchema, states: z.array(idSchema).min(1).max(6),
  zone: z.enum(["cuerpo_a_cuerpo", "cerca", "lejos"]).optional(),
  approach: sceneText.optional(),
  transitions: z.array(z.strictObject({
    id: idSchema, from: idSchema, to: idSchema, action: sceneText, finding: sceneText.optional(),
  })).max(6).optional(),
});
const sceneContent = {
  question: sceneText, sensoryFrame: sceneText.optional(), description: sceneText.optional(), mood: sceneText.optional(),
  gmNotes: sceneText.optional(),
};
/** A scene the Game Master improvises at a location; it only becomes current through a location scene change. */
const createScene = z.strictObject({
  sceneId: idSchema, locationId: idSchema, name: z.string().trim().min(1).max(80), ...sceneContent,
  npcIds: z.array(idSchema).max(6).optional(),
  features: z.array(authoredFeature).max(6).optional(),
  pressureCues: z.array(sceneText).max(3).optional(),
  reason,
});
/** Someone the Game Master puts in a scene: everything the table needs to play them, so replay never asks a model. */
const spawnedNpc = z.strictObject({
  id: spawnedId, name: spawnedName, archetype: spawnedName, want: sceneText, fear: sceneText, boundary: sceneText, voice: sceneText,
});
const spawnNpc = z.strictObject({ kind: z.literal("npc"), sceneId: idSchema, reason, npc: spawnedNpc });
/**
 * A hostile creature the Game Master puts in a scene, no stronger than its place's danger tier allows: a stat block from
 * the rules' bestiary (`monsterId`), or on the d20 table a rank, which the engine sets to the place's tier when left out.
 */
const spawnMonster = z.strictObject({
  kind: z.literal("monster"), sceneId: idSchema, reason, npc: spawnedNpc,
  rank: z.enum(MONSTER_RANK_IDS).optional(), monsterId: idSchema.optional(),
});
/** Lasting content the Game Master invents mid-game: goods, an object an NPC carries, a new NPC or a monster. */
export const spawnSchema = z.discriminatedUnion("kind", [spawnStock, spawnItem, spawnNpc, spawnMonster]);
/**
 * A place off the authored map that the party can wander into, joined both ways to the place it is reached from and at
 * most one danger tier harder than it. Its opening scene comes with it.
 */
export const createLocationSchema = z.strictObject({
  locationId: idSchema, name: spawnedName, fromLocationId: idSchema,
  /** Not a hidden passage: those open only on a requirement, which a place the Game Master opens never has. */
  connection: z.enum(CONNECTION_KINDS).exclude(["hidden_passage"]), travelHours: z.number().positive().max(240).optional(),
  dangerTier: dangerTierSchema,
  scene: createScene.omit({ locationId: true, reason: true }),
  reason,
});
/** Changes to an existing scene: replaced text, and NPCs, features and pressure cues added to what is already there. */
const reviseScene = z.strictObject({
  sceneId: idSchema,
  set: z.strictObject({ ...sceneContent, question: sceneText.optional() }).optional(),
  addNpcIds: z.array(idSchema).max(6).optional(),
  addFeatures: z.array(authoredFeature).max(6).optional(),
  addPressureCues: z.array(sceneText).max(3).optional(),
  reason,
});
export const locationSceneCauseSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("trigger"), triggerId: idSchema }),
  z.strictObject({ kind: z.literal("proposal"), reason }),
]);
const moveEntity = z.strictObject({ entityId: idSchema, locationId: idSchema, reason, navigation: navigationSchema.optional() });
export const entityMoveCauseSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("table"), tableId: idSchema, rollSeq: z.int().positive() }),
  z.strictObject({ kind: z.literal("proposal"), reason, navigation: navigationSchema.optional() }),
]);
const rollSeq = z.int().positive();
const rollKitTable = z.strictObject({
  tableId: idSchema.optional(), occasion: z.literal("gather_rumors").optional(), actorId: idSchema.optional(), reason,
});
const revealTableResult = z.strictObject({ rollSeq });
const showAsset = z.strictObject({ assetId: idSchema });
const applyInventedEffect = z.strictObject({ rollSeq, effect: tableEffectSchema });
export const agentEffectSchema = tableEffectSchema.extend({
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("party") }),
    z.strictObject({ kind: z.enum(["hero", "npc", "entity", "location"]), id: idSchema }),
  ]),
  durationMinutes: z.int().positive(),
});
const endEffect = z.strictObject({ effectId: idSchema, reason });
const passTime = z.strictObject({ minutes: z.int().positive().max(7 * 24 * 60), reason });
export const tableRollCauseSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("request"), reason, occasion: z.literal("gather_rumors").optional() }),
  z.strictObject({ kind: z.literal("trigger"), on: z.enum(TABLE_TRIGGERS), eventSeq: z.int().positive() }),
  z.strictObject({ kind: z.literal("reaction"), triggerId: idSchema, firedSeq: z.int().positive() }),
]);
/** A trigger the Game Master adds mid-game: the kit trigger shape plus why. */
export const subscriptionSchema = kitTriggerSchema.extend({ reason });
export const directorCommandSchema = z.discriminatedUnion("type", [
  completeExplorationTurn.extend({ type: z.literal("complete_exploration_turn") }),
  setPressurePaused.extend({ type: z.literal("set_pressure_paused") }),
  declineSpotlight.extend({ type: z.literal("decline_spotlight") }),
]);

export const sceneCommandSchema = z.discriminatedUnion("type", [
  z.discriminatedUnion("action", [
    stepLocal.extend({ type: z.literal("move_local") }), standLocal.extend({ type: z.literal("move_local") }),
  ]),
  travel.extend({ type: z.literal("travel") }),
  stuntFeature.extend({ type: z.literal("stunt") }),
  enterScene.extend({ type: z.literal("enter_scene") }),
  exitScene.extend({ type: z.literal("exit_scene") }),
  transitionFeature.extend({ type: z.literal("transition_feature") }),
  revealClue.extend({ type: z.literal("reveal_clue") }),
  handoffClue.extend({ type: z.literal("handoff_clue") }),
  lootBody.extend({ type: z.literal("loot_body") }),
  stealFromNpc.extend({ type: z.literal("steal_from_npc") }),
  buyWare.extend({ type: z.literal("buy_ware") }),
  changeNpcDisposition.extend({ type: z.literal("change_npc_disposition") }),
  recordNpcUtterance.extend({ type: z.literal("record_npc_utterance") }),
  npcDialogue.extend({ type: z.literal("npc_dialogue") }),
  recordNpcPromise.extend({ type: z.literal("record_npc_promise") }),
  advanceClock.extend({ type: z.literal("advance_clock") }),
]);
export const commandSchema = z.discriminatedUnion("type", [
  ...sceneCommandSchema.options,
  useBossTactic.extend({ type: z.literal("use_boss_tactic") }),
  declareCheckHelp.extend({ type: z.literal("declare_check_help") }),
  resolveStakesCheck.extend({ type: z.literal("resolve_stakes_check") }),
  ...directorCommandSchema.options,
  changeLocationScene.extend({ type: z.literal("change_location_scene") }),
  createScene.extend({ type: z.literal("create_scene") }),
  reviseScene.extend({ type: z.literal("revise_scene") }),
  z.discriminatedUnion("kind", [
    spawnStock.extend({ type: z.literal("spawn") }), spawnItem.extend({ type: z.literal("spawn") }),
    spawnNpc.extend({ type: z.literal("spawn") }), spawnMonster.extend({ type: z.literal("spawn") }),
  ]),
  createLocationSchema.extend({ type: z.literal("create_location") }),
  subscriptionSchema.extend({ type: z.literal("subscribe") }),
  z.strictObject({ type: z.literal("close_beat") }),
  moveEntity.extend({ type: z.literal("move_entity") }),
  rollKitTable.extend({ type: z.literal("roll_kit_table") }),
  showAsset.extend({ type: z.literal("show_asset") }),
  revealTableResult.extend({ type: z.literal("reveal_table_result") }),
  applyInventedEffect.extend({ type: z.literal("apply_invented_effect") }),
  agentEffectSchema.extend({ type: z.literal("apply_effect") }),
  endEffect.extend({ type: z.literal("end_effect") }),
  passTime.extend({ type: z.literal("pass_time") }),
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
  acceptAction.extend({ type: z.literal("accept_action") }),
  resolveAction.extend({ type: z.literal("resolve_action") }),
  rejectAction.extend({ type: z.literal("reject_action") }),
]);

const commonEvents = [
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
  z.strictObject({ ...envelope, type: z.literal("action_accepted"), payload: acceptAction }),
  z.strictObject({ ...envelope, type: z.literal("action_resolved"), payload: resolveAction }),
  z.strictObject({ ...envelope, type: z.literal("action_rejected"), payload: rejectAction }),
] as const;

export const eventSchemaV1 = z.discriminatedUnion("type", [
  z.strictObject({ ...envelope, type: z.literal("run_started"), payload: snapshotSchema }),
  ...commonEvents,
]);
export const sceneEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...envelope, type: z.literal("scene_entered"), payload: enterScene }),
  z.strictObject({ ...envelope, type: z.literal("scene_exited"), payload: exitScene }),
  z.strictObject({ ...envelope, type: z.literal("feature_transitioned"), payload: transitionFeature.extend({ actorId: idSchema.optional() }) }),
  z.strictObject({ ...envelope, type: z.literal("local_moved"), payload: localMove }),
  z.strictObject({ ...envelope, type: z.literal("scene_traveled"), payload: travel }),
  z.strictObject({ ...envelope, type: z.literal("clue_revealed"), payload: revealClue }),
  z.strictObject({ ...envelope, type: z.literal("clue_handed_off"), payload: handoffClue }),
  z.strictObject({ ...envelope, type: z.literal("body_looted"), payload: lootBody.extend({ loot: npcLootSchema }) }),
  z.strictObject({ ...envelope, type: z.literal("npc_robbed"), payload: stealFromNpc.extend({ loot: npcLootSchema }) }),
  z.strictObject({ ...envelope, type: z.literal("ware_bought"), payload: buyWare.extend({ price: z.int().positive() }) }),
  z.strictObject({ ...envelope, type: z.literal("npc_disposition_changed"), payload: changeNpcDisposition }),
  z.strictObject({
    ...envelope, type: z.literal("npc_utterance"), payload: recordNpcUtterance.extend({
      response: dialogueResponse.optional(), ceasefire: z.literal(true).optional(),
    }),
  }),
  z.strictObject({ ...envelope, type: z.literal("npc_promised"), payload: recordNpcPromise }),
  z.strictObject({ ...envelope, type: z.literal("clock_advanced"), payload: advanceClock }),
]);
const locationSceneChangedEvent = z.strictObject({
  ...envelope, type: z.literal("location_scene_changed"),
  payload: z.strictObject({
    locationId: idSchema, fromSceneId: idSchema, toSceneId: idSchema, cause: locationSceneCauseSchema,
  }),
});
const sceneAuthoringEvents = [
  z.strictObject({ ...envelope, type: z.literal("scene_created"), payload: createScene }),
  z.strictObject({ ...envelope, type: z.literal("scene_revised"), payload: reviseScene }),
  z.strictObject({ ...envelope, type: z.literal("content_spawned"), payload: spawnSchema }),
  z.strictObject({ ...envelope, type: z.literal("location_created"), payload: createLocationSchema }),
  z.strictObject({ ...envelope, type: z.literal("trigger_subscribed"), payload: subscriptionSchema }),
  z.strictObject({ ...envelope, type: z.literal("beat_closed"), payload: z.strictObject({ beat: z.int().positive() }) }),
  z.strictObject({
    ...envelope, type: z.literal("trigger_fired"),
    payload: z.strictObject({ triggerId: idSchema, eventSeq: z.int().positive(), periods: z.int().positive(), passed: z.boolean() }),
  }),
  z.strictObject({
    ...envelope, type: z.literal("npc_ambushed"),
    payload: z.strictObject({ npcId: idSchema, sceneId: idSchema, triggerId: idSchema, firedSeq: z.int().positive() }),
  }),
] as const;
/** The commands that change the scene map: what an agent may propose to create, revise or switch scenes. */
export const sceneEditCommandSchema = z.discriminatedUnion("type", [
  changeLocationScene.extend({ type: z.literal("change_location_scene") }),
  createScene.extend({ type: z.literal("create_scene") }),
  reviseScene.extend({ type: z.literal("revise_scene") }),
  createLocationSchema.extend({ type: z.literal("create_location") }),
  z.discriminatedUnion("kind", [spawnNpc.extend({ type: z.literal("spawn") }), spawnMonster.extend({ type: z.literal("spawn") })]),
]);
export type SceneEditCommand = z.infer<typeof sceneEditCommandSchema>;
const entityMovedEvent = z.strictObject({
  ...envelope, type: z.literal("entity_moved"),
  payload: z.strictObject({
    entityId: idSchema, fromLocationId: idSchema, toLocationId: idSchema, cause: entityMoveCauseSchema,
  }),
});
const tableEvents = [
  z.strictObject({
    ...envelope, type: z.literal("kit_table_rolled"),
    payload: z.strictObject({
      tableId: idSchema, face: z.int().positive(), entryIndex: z.int().nonnegative(), cause: tableRollCauseSchema,
      actorId: idSchema.optional(),
    }),
  }),
  z.strictObject({ ...envelope, type: z.literal("table_result_revealed"), payload: revealTableResult }),
  z.strictObject({
    ...envelope, type: z.literal("effect_applied"),
    payload: z.union([
      z.strictObject({ rollSeq, source: z.enum(["table", "invention"]), effect: tableEffectSchema }),
      z.strictObject({ source: z.literal("agent"), effect: agentEffectSchema }),
    ]),
  }),
  z.strictObject({
    ...envelope, type: z.literal("effect_ended"),
    payload: z.strictObject({
      effectId: idSchema,
      cause: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("expired") }), z.strictObject({ kind: z.literal("proposal"), reason }),
      ]),
    }),
  }),
  z.strictObject({ ...envelope, type: z.literal("time_passed"), payload: passTime }),
] as const;
const checkHelpEvent = z.strictObject({ ...envelope, type: z.literal("check_help_declared"), payload: declareCheckHelp });
const combatFledEvent = z.strictObject({ ...envelope, type: z.literal("combat_fled"),
  payload: resolveRule.extend({ action: z.literal("flee"), outcome: safeJson }) });
const directorEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...envelope, type: z.literal("exploration_turn_completed"),
    payload: completeExplorationTurn.extend({
      pressureMoveId: idSchema.optional(), invitedId: idSchema.optional(),
    }),
  }),
  z.strictObject({ ...envelope, type: z.literal("pressure_pause_set"), payload: setPressurePaused }),
  z.strictObject({ ...envelope, type: z.literal("spotlight_declined"), payload: declineSpotlight }),
]);
const assetShownEvent = z.strictObject({ ...envelope, type: z.literal("asset_shown"), payload: showAsset });
export const eventSchemaV2 = z.discriminatedUnion("type", [
  z.strictObject({ ...envelope, type: z.literal("run_started"), payload: kitSnapshotSchema }),
  checkHelpEvent, combatFledEvent, bossTacticUsed, locationSceneChangedEvent, ...sceneAuthoringEvents, entityMovedEvent, ...tableEvents,
  assetShownEvent, ...commonEvents, ...sceneEventSchema.options, ...directorEventSchema.options,
]);
export const worldGeneratedSchema = z.strictObject({
  ...envelope, type: z.literal("world_generated"),
  payload: z.strictObject({
    topology: kitTopologySchema, objectiveId: idSchema, twistId: idSchema.optional(), bossId: idSchema.optional(),
    paletteIds: z.array(idSchema), npcIds: z.array(idSchema), clueIds: z.array(idSchema), complicationIds: z.array(idSchema),
  }),
});
export const eventSchemaV3 = z.discriminatedUnion("type", [
  z.strictObject({ ...envelope, type: z.literal("run_started"), payload: generatedSnapshotSchema }),
  worldGeneratedSchema, checkHelpEvent, combatFledEvent, bossTacticUsed, locationSceneChangedEvent, ...sceneAuthoringEvents, entityMovedEvent, assetShownEvent, ...tableEvents, ...commonEvents, ...sceneEventSchema.options, ...directorEventSchema.options,
]);

export type Command = z.infer<typeof commandSchema>;
export type SceneCommand = z.infer<typeof sceneCommandSchema>;
export type NpcDialogueCommand = Extract<SceneCommand, { type: "npc_dialogue" }>;
export type SceneEvent = z.infer<typeof sceneEventSchema>;
export type Spawn = z.infer<typeof spawnSchema>;
export type CreateLocation = z.infer<typeof createLocationSchema>;
export type Subscription = z.infer<typeof subscriptionSchema>;
export type LocationSceneCause = z.infer<typeof locationSceneCauseSchema>;
export type EntityMoveCause = z.infer<typeof entityMoveCauseSchema>;
export type Navigation = z.infer<typeof navigationSchema>;
export type DirectorCommand = z.infer<typeof directorCommandSchema>;
export type DirectorEvent = z.infer<typeof directorEventSchema>;
export type EventV1 = z.infer<typeof eventSchemaV1>;
export type EventV2 = z.infer<typeof eventSchemaV2>;
export type EventV3 = z.infer<typeof eventSchemaV3>;
export type WorldGenerated = z.infer<typeof worldGeneratedSchema>;
export type CanonEvent = EventV1 | EventV2 | EventV3;
export type RunStarted = Extract<CanonEvent, { type: "run_started" }>;
export type RuleRequest = z.infer<typeof resolveRule>;
export type EventContext = Pick<CanonEvent, "sessionId" | "actor">;
