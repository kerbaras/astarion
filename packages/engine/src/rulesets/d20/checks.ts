import { ARMORS, DIFFICULTIES, rangoForLevel, SKILL_LABELS } from "./constants.js";
import type { ConditionId, SkillId, StatId } from "./constants.js";
import { rollD20 } from "./dice.js";
import type { D20RollResult, Dice } from "./dice.js";
import type { CharacterSheet, D20Proposal } from "./schemas.js";

export type CheckOutcome = {
  kind: "check_resolved";
  actorId: string;
  stat: StatId;
  skill: SkillId | null;
  trained: boolean;
  dc: number;
  roll: D20RollResult;
  statBonus: number;
  rangoBonus: number;
  total: number;
  success: boolean;
  criticalSuccess: boolean;
  failForwardComplication: boolean;
  helpedBy: string | null;
};

export type MedicinaReviveOutcome = {
  kind: "medicina_revive_resolved";
  check: CheckOutcome;
  target: CharacterSheet;
  revived: boolean;
};

function hasCondition(character: CharacterSheet, condition: ConditionId): boolean {
  return character.conditions.some((entry) => entry.kind === condition);
}

export function resolveCheck(
  proposal: Extract<D20Proposal, { kind: "check" }>,
  dice: Dice,
  natural20Passes = true,
): CheckOutcome {
  const { character, stat } = proposal;
  const skill = proposal.skill ?? null;
  const helpedBy = proposal.helpedBy ?? null;
  const dc = typeof proposal.difficulty === "number" ? proposal.difficulty : DIFFICULTIES[proposal.difficulty];
  const trained = skill !== null && character.trainedSkills.includes(skill);
  const statBonus = character.stats[stat];
  const rangoBonus = trained ? rangoForLevel(character.level) : 0;

  let advantageSources = 0;
  let disadvantageSources = 0;
  if (proposal.advantage) advantageSources++;
  if (helpedBy !== null) advantageSources++;
  if (proposal.disadvantage) disadvantageSources++;
  if (hasCondition(character, "asustado")) disadvantageSources++;
  if (skill === "sigilo" && ARMORS[character.armor].stealthDisadvantage) disadvantageSources++;

  const owner = {
    roller: character.id,
    label: `prueba de ${skill ? SKILL_LABELS[skill] : stat}`,
    terms: [{ label: stat, value: statBonus }, ...(rangoBonus ? [{ label: "rango", value: rangoBonus }] : [])],
  };
  const roll = rollD20(dice, owner, advantageSources, disadvantageSources);
  const total = roll.kept + statBonus + rangoBonus;
  const success = roll.natural20 && natural20Passes ? true : roll.natural1 ? false : total >= dc;

  return {
    kind: "check_resolved",
    actorId: character.id,
    stat,
    skill,
    trained,
    dc,
    roll,
    statBonus,
    rangoBonus,
    total,
    success,
    criticalSuccess: roll.natural20 && success,
    failForwardComplication: roll.natural1,
    helpedBy,
  };
}

export function resolveMedicinaRevive(
  proposal: Extract<D20Proposal, { kind: "medicina_revive" }>,
  dice: Dice,
): MedicinaReviveOutcome {
  if (proposal.healer.caido || proposal.healer.deathSaves.dead) {
    throw new Error("A downed or dead character cannot perform a Medicina check");
  }
  if (!proposal.target.caido) {
    throw new Error("Target is not Caído");
  }
  if (proposal.target.deathSaves.dead) {
    throw new Error("Cannot revive a dead character with Medicina");
  }
  const check = resolveCheck(
    {
      kind: "check",
      character: proposal.healer,
      stat: "INT",
      skill: "medicina",
      difficulty: "media",
      advantage: proposal.advantage,
      disadvantage: proposal.disadvantage,
      helpedBy: proposal.helpedBy,
    },
    dice,
  );
  if (!check.success) {
    return {
      kind: "medicina_revive_resolved",
      check,
      target: proposal.target,
      revived: false,
    };
  }
  const revivedTarget: CharacterSheet = {
    ...proposal.target,
    hp: 1,
    caido: false,
    deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false },
  };
  return {
    kind: "medicina_revive_resolved",
    check,
    target: revivedTarget,
    revived: true,
  };
}
