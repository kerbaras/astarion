import { improvisationRevision, registeredPresetRevision } from "./presets.js";
import type { z } from "zod";
import type { Ruleset } from "../../ruleset.js";
import type { Dice } from "./dice.js";
import { createCharacter, levelUpCharacter, restCharacter } from "./character.js";
import type { CreateCharacterOutcome, LevelUpOutcome, RestOutcome } from "./character.js";
import { resolveAct, resolveImprovise, resolveRegisterPreset } from "./actions.js";
import type { ActOutcome, PresetRegisteredOutcome } from "./actions.js";
import { resolveCheck, resolveMedicinaRevive } from "./checks.js";
import type { CheckOutcome, MedicinaReviveOutcome } from "./checks.js";
import {
  resolveApplyCondition,
  resolveAttack,
  resolveClearCondition,
  resolveDodge,
  resolveInitiative,
  resolveMove,
  resolveStartTurn,
  resolveUseItem,
  resolveUseSkill,
} from "./combat.js";
import type {
  AttackOutcome,
  ConditionOutcome,
  DodgeOutcome,
  InitiativeOutcome,
  MoveOutcome,
  StartTurnOutcome,
  UseItemOutcome,
  UseSkillOutcome,
} from "./combat.js";
import { D20_RULESET_ID, D20_RULESET_VERSION } from "./constants.js";
import { d20ProposalSchema } from "./schemas.js";
import type { D20Proposal } from "./schemas.js";

export type D20Outcome =
  | CreateCharacterOutcome
  | LevelUpOutcome
  | RestOutcome
  | CheckOutcome
  | MedicinaReviveOutcome
  | InitiativeOutcome
  | MoveOutcome
  | DodgeOutcome
  | AttackOutcome
  | UseSkillOutcome
  | UseItemOutcome
  | StartTurnOutcome
  | ConditionOutcome
  | ActOutcome
  | PresetRegisteredOutcome;

type JsonValue = z.infer<ReturnType<typeof z.json>>;
export type D20RuleEnvelope = { action: string; args: Record<string, JsonValue> };

function unwrapProposal(input: unknown): unknown {
  if (input && typeof input === "object" && "action" in input && "args" in input && !("kind" in input)) {
    const { action, args } = input as { action: unknown; args: unknown };
    if (args && typeof args === "object" && !Array.isArray(args)) {
      return { kind: action, ...(args as Record<string, unknown>) };
    }
  }
  return input;
}

export const d20Ruleset: Ruleset<JsonValue, D20Outcome> & {
  resolve(input: D20Proposal | D20RuleEnvelope | JsonValue, dice: Dice): D20Outcome;
} = {
  id: D20_RULESET_ID,
  version: D20_RULESET_VERSION,
  revisionFor: (action) => action === "improvise" ? improvisationRevision : action === "register_preset" ? registeredPresetRevision : undefined,
  resolve(input: D20Proposal | D20RuleEnvelope | JsonValue, dice: Dice, recordedRevision?: number): D20Outcome {
    const proposal = d20ProposalSchema.parse(unwrapProposal(input));
    switch (proposal.kind) {
      case "create_character":
        return createCharacter(proposal);
      case "level_up":
        return levelUpCharacter(proposal);
      case "rest":
        return restCharacter(proposal);
      case "check":
        return resolveCheck(proposal, dice);
      case "medicina_revive":
        return resolveMedicinaRevive(proposal, dice);
      case "roll_initiative":
        return resolveInitiative(proposal, dice);
      case "move":
        return resolveMove(proposal);
      case "dodge":
        return resolveDodge(proposal);
      case "attack":
        return resolveAttack(proposal, dice);
      case "use_skill":
        return resolveUseSkill(proposal, dice);
      case "use_item":
        return resolveUseItem(proposal, dice);
      case "start_turn":
        return resolveStartTurn(proposal, dice);
      case "apply_condition":
        return resolveApplyCondition(proposal);
      case "clear_condition":
        return resolveClearCondition(proposal);
      case "act":
        return resolveAct(proposal, dice);
      case "improvise":
        return resolveImprovise(proposal, dice, recordedRevision);
      case "register_preset":
        return resolveRegisterPreset(proposal, recordedRevision);
    }
  },
};

export * from "./constants.js";
export * from "./dice.js";
export * from "./expressions.js";
export { BUILTIN_PRESET_IDS, builtinPreset, builtinPresets, improvisationReferences, priceImprovisation } from "./presets.js";
export { actionCosts } from "./actions.js";
export type { ActOutcome, AppliedEffect, PresetRegisteredOutcome } from "./actions.js";
export * from "./schemas.js";
export { monsterTier, sizeAmbusher } from "./ambush.js";
export { calcInventorySlots, createMonster } from "./character.js";
export { CombatRangeError, combatDistance, isHostileJobSkill, SKILL_EFFECTS } from "./combat.js";
export type { CreateCharacterOutcome, LevelUpOutcome, RestOutcome } from "./character.js";
export type { CheckOutcome, MedicinaReviveOutcome } from "./checks.js";
export type {
  AttackOutcome,
  ConditionOutcome,
  DeathSaveOutcome,
  DodgeOutcome,
  InitiativeEntry,
  InitiativeOutcome,
  MoveOutcome,
  StartTurnOutcome,
  UseItemOutcome,
  UseSkillOutcome,
} from "./combat.js";
