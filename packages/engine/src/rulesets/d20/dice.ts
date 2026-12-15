import type { Dice, RollRequest } from "../../dice.js";

export type { Dice } from "../../dice.js";

export type RollMode = "normal" | "ventaja" | "desventaja";

/** Who rolls, what the roll is for, and the bonuses added to it, shown to the roller. */
export type RollOwner = Pick<RollRequest, "roller" | "label" | "terms">;

export type D20RollResult = {
  mode: RollMode;
  rolls: number[];
  kept: number;
  natural20: boolean;
  natural1: boolean;
};

export type DiceRollResult = {
  count: number;
  sides: number;
  /** Null when the player reported only the sum of the dice. */
  faces: number[] | null;
  total: number;
};

export function resolveRollMode(advantageSources: number, disadvantageSources: number): RollMode {
  const hasAdv = advantageSources > 0;
  const hasDis = disadvantageSources > 0;
  if (hasAdv && !hasDis) return "ventaja";
  if (hasDis && !hasAdv) return "desventaja";
  return "normal";
}

export function rollD20(dice: Dice, owner: RollOwner, advantageSources = 0, disadvantageSources = 0): D20RollResult {
  const mode = resolveRollMode(advantageSources, disadvantageSources);
  if (mode === "normal") {
    const { total: roll } = dice.roll({ ...owner, count: 1, sides: 20 });
    return { mode, rolls: [roll], kept: roll, natural20: roll === 20, natural1: roll === 1 };
  }
  const keep = mode === "ventaja" ? "highest" : "lowest";
  const { faces } = dice.roll({ ...owner, count: 2, sides: 20, keep });
  const [first, second] = faces!;
  const kept = mode === "ventaja" ? Math.max(first, second) : Math.min(first, second);
  return { mode, rolls: [first, second], kept, natural20: kept === 20, natural1: kept === 1 };
}

export function rollDice(dice: Dice, owner: RollOwner, count: number, sides: number): DiceRollResult {
  if (!Number.isInteger(count) || count < 1) throw new Error(`Invalid dice count: ${count}`);
  if (!Number.isInteger(sides) || sides < 2) throw new Error(`Invalid dice sides: ${sides}`);
  const { faces, total } = dice.roll({ ...owner, count, sides });
  return { count, sides, faces, total };
}
