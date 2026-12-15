import { z } from "zod";
import {
  ARMOR_IDS,
  CONDITIONS,
  CONSUMABLE_IDS,
  DIFFICULTIES,
  GENDERS,
  JOB_IDS,
  MAX_LEVEL,
  MAX_STAT,
  MIN_LEVEL,
  MONSTER_RANK_IDS,
  SKILLS,
  STATS,
  WEAPON_IDS,
  ZONES,
} from "./constants.js";

export const statIdSchema = z.enum(STATS);
export const skillIdSchema = z.enum(SKILLS);
export const difficultyIdSchema = z.enum(Object.keys(DIFFICULTIES) as [keyof typeof DIFFICULTIES, ...(keyof typeof DIFFICULTIES)[]]);
export const zoneIdSchema = z.enum(ZONES);
export const conditionIdSchema = z.enum(CONDITIONS);
export const weaponIdSchema = z.enum(WEAPON_IDS);
export const armorIdSchema = z.enum(ARMOR_IDS);
export const consumableIdSchema = z.enum(CONSUMABLE_IDS);
export const jobIdSchema = z.enum(JOB_IDS);
export const genderSchema = z.enum(GENDERS);
export const monsterRankIdSchema = z.enum(MONSTER_RANK_IDS);

export const statBlockSchema = z.strictObject({
  FUE: z.int().min(-1).max(MAX_STAT),
  AGI: z.int().min(-1).max(MAX_STAT),
  PER: z.int().min(-1).max(MAX_STAT),
  VIT: z.int().min(-1).max(MAX_STAT),
  INT: z.int().min(-1).max(MAX_STAT),
});
export type StatBlock = z.infer<typeof statBlockSchema>;

export const activeConditionSchema = z.strictObject({
  kind: conditionIdSchema,
  sourceId: z.string().min(1).nullable(),
});
export type ActiveCondition = z.infer<typeof activeConditionSchema>;

export const inventorySchema = z.strictObject({
  weapons: z.array(weaponIdSchema),
  armors: z.array(armorIdSchema),
  consumables: z.strictObject({
    pocion_vida: z.int().nonnegative(),
    pocion_mana: z.int().nonnegative(),
  }),
  coins: z.int().nonnegative(),
});
export type Inventory = z.infer<typeof inventorySchema>;

export const deathSavesSchema = z.strictObject({
  successes: z.int().min(0).max(3),
  failures: z.int().min(0).max(3),
  stabilized: z.boolean(),
  dead: z.boolean(),
});
export type DeathSaves = z.infer<typeof deathSavesSchema>;

export const characterSheetSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  job: jobIdSchema,
  gender: genderSchema.optional(),
  level: z.int().min(MIN_LEVEL).max(MAX_LEVEL),
  xp: z.int().nonnegative(),
  stats: statBlockSchema,
  trainedSkills: z.array(skillIdSchema),
  jobSkills: z.array(z.string().min(1)),
  maxHp: z.int().positive(),
  hp: z.int().nonnegative(),
  maxMp: z.int().positive(),
  mp: z.int().nonnegative(),
  armor: armorIdSchema,
  weapon: weaponIdSchema,
  inventory: inventorySchema,
  conditions: z.array(activeConditionSchema),
  deathSaves: deathSavesSchema,
  caido: z.boolean(),
  zone: zoneIdSchema,
});
export type CharacterSheet = z.infer<typeof characterSheetSchema>;

export const diceSpecSchema = z.strictObject({
  count: z.int().positive(),
  sides: z.int().min(2),
});

export const monsterSheetSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  rank: monsterRankIdSchema,
  isBoss: z.boolean(),
  maxHp: z.int().positive(),
  hp: z.int().nonnegative(),
  def: z.int().positive(),
  attackBonus: z.int(),
  damageDice: diceSpecSchema,
  damageBonus: z.int(),
  actionsPerRound: z.int().positive(),
  xp: z.int().nonnegative(),
  traits: z.array(z.string().min(1)).max(2),
  telegraphedSpecial: z.string().min(1).nullable(),
  conditions: z.array(activeConditionSchema),
  zone: zoneIdSchema,
  agi: z.int(),
});
export type MonsterSheet = z.infer<typeof monsterSheetSchema>;

export const combatantSchema = z.discriminatedUnion("actorKind", [
  z.strictObject({ actorKind: z.literal("character"), sheet: characterSheetSchema }),
  z.strictObject({ actorKind: z.literal("monster"), sheet: monsterSheetSchema }),
]);
export type Combatant = z.infer<typeof combatantSchema>;

export const initiativeEntryInputSchema = z.strictObject({
  id: z.string().min(1),
  agi: z.int(),
  isPlayer: z.boolean(),
  monster: monsterSheetSchema.optional(),
});

export const createCharacterProposalSchema = z.strictObject({
  kind: z.literal("create_character"),
  id: z.string().min(1),
  name: z.string().min(1),
  job: jobIdSchema,
  gender: genderSchema.optional(),
  stats: statBlockSchema,
  trainedSkills: z.array(skillIdSchema).length(3),
  startingWeapon: weaponIdSchema,
  coins: z.int().nonnegative().optional(),
  consumables: z.strictObject({
    pocion_vida: z.int().nonnegative(),
    pocion_mana: z.int().nonnegative(),
  }).optional(),
});

export const levelUpProposalSchema = z.strictObject({
  kind: z.literal("level_up"),
  character: characterSheetSchema,
  statIncrease: statIdSchema,
  newJobSkill: z.string().min(1).nullable().optional(),
  newTrainedSkill: skillIdSchema.nullable().optional(),
});

export const checkProposalSchema = z.strictObject({
  kind: z.literal("check"),
  character: characterSheetSchema,
  stat: statIdSchema,
  skill: skillIdSchema.nullable().optional(),
  difficulty: z.union([difficultyIdSchema, z.int().min(1).max(40)]),
  advantage: z.boolean().optional(),
  disadvantage: z.boolean().optional(),
  helpedBy: z.string().min(1).nullable().optional(),
});

export const initiativeProposalSchema = z.strictObject({
  kind: z.literal("roll_initiative"),
  combatants: z.array(initiativeEntryInputSchema).min(1),
});

export const moveProposalSchema = z.strictObject({
  kind: z.literal("move"),
  actor: combatantSchema,
  action: z.enum(["step", "stand_up"]),
  targetZone: zoneIdSchema.nullable().optional(),
  fearSourceZone: zoneIdSchema.nullable().optional(),
  engageTargetId: z.string().min(1).optional(),
  engageTargetZone: zoneIdSchema.optional(),
});

export const dodgeProposalSchema = z.strictObject({
  kind: z.literal("dodge"),
  actor: combatantSchema,
});

export const attackProposalSchema = z.strictObject({
  kind: z.literal("attack"),
  attacker: combatantSchema,
  target: combatantSchema,
  stat: statIdSchema.nullable().optional(),
  advantage: z.boolean().optional(),
  disadvantage: z.boolean().optional(),
  engaged: z.boolean().optional(),
  special: z.boolean().optional(),
});

export const useSkillProposalSchema = z.strictObject({
  kind: z.literal("use_skill"),
  actor: characterSheetSchema,
  skillId: z.string().min(1),
  target: combatantSchema.nullable().optional(),
  targetHasNotActed: z.boolean().optional(),
  targetEngagedWithAlly: z.boolean().optional(),
  engaged: z.boolean().optional(),
  advantage: z.boolean().optional(),
  disadvantage: z.boolean().optional(),
});

export const useItemProposalSchema = z.strictObject({
  kind: z.literal("use_item"),
  actor: characterSheetSchema,
  itemId: consumableIdSchema,
  target: characterSheetSchema.nullable().optional(),
});

export const startTurnProposalSchema = z.strictObject({
  kind: z.literal("start_turn"),
  actor: combatantSchema,
});

export const medicinaReviveProposalSchema = z.strictObject({
  kind: z.literal("medicina_revive"),
  healer: characterSheetSchema,
  target: characterSheetSchema,
  advantage: z.boolean().optional(),
  disadvantage: z.boolean().optional(),
  helpedBy: z.string().min(1).nullable().optional(),
});

export const restProposalSchema = z.strictObject({
  kind: z.literal("rest"),
  character: characterSheetSchema,
  restKind: z.enum(["corto", "largo"]),
});

export const applyConditionProposalSchema = z.strictObject({
  kind: z.literal("apply_condition"),
  target: combatantSchema,
  condition: activeConditionSchema,
});

export const clearConditionProposalSchema = z.strictObject({
  kind: z.literal("clear_condition"),
  target: combatantSchema,
  condition: conditionIdSchema,
});

export const d20ProposalSchema = z.discriminatedUnion("kind", [
  createCharacterProposalSchema,
  levelUpProposalSchema,
  checkProposalSchema,
  initiativeProposalSchema,
  moveProposalSchema,
  dodgeProposalSchema,
  attackProposalSchema,
  useSkillProposalSchema,
  useItemProposalSchema,
  startTurnProposalSchema,
  medicinaReviveProposalSchema,
  restProposalSchema,
  applyConditionProposalSchema,
  clearConditionProposalSchema,
]);
export type D20Proposal = z.infer<typeof d20ProposalSchema>;
