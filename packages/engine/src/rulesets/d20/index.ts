import type { z } from "zod";
import type { Ruleset } from "../../ruleset.js";
import { createCharacter, levelUpCharacter, restCharacter } from "./character.js";
import type { CreateCharacterOutcome, LevelUpOutcome, RestOutcome } from "./character.js";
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
  | ConditionOutcome;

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
  resolve(input: D20Proposal | D20RuleEnvelope | JsonValue, draw: (bound: number) => number): D20Outcome;
} = {
  id: D20_RULESET_ID,
  version: D20_RULESET_VERSION,
  resolve(input: D20Proposal | D20RuleEnvelope | JsonValue, draw: (bound: number) => number): D20Outcome {
    const proposal = d20ProposalSchema.parse(unwrapProposal(input));
    switch (proposal.kind) {
      case "create_character":
        return createCharacter(proposal);
      case "level_up":
        return levelUpCharacter(proposal);
      case "rest":
        return restCharacter(proposal);
      case "check":
        return resolveCheck(proposal, draw);
      case "medicina_revive":
        return resolveMedicinaRevive(proposal, draw);
      case "roll_initiative":
        return resolveInitiative(proposal, draw);
      case "move":
        return resolveMove(proposal);
      case "dodge":
        return resolveDodge(proposal);
      case "attack":
        return resolveAttack(proposal, draw);
      case "use_skill":
        return resolveUseSkill(proposal, draw);
      case "use_item":
        return resolveUseItem(proposal, draw);
      case "start_turn":
        return resolveStartTurn(proposal, draw);
      case "apply_condition":
        return resolveApplyCondition(proposal);
      case "clear_condition":
        return resolveClearCondition(proposal);
    }
  },
};

export * from "./constants.js";
export * from "./dice.js";
export * from "./schemas.js";
export { calcInventorySlots, createMonster } from "./character.js";
export { combatDistance, isHostileJobSkill } from "./combat.js";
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
