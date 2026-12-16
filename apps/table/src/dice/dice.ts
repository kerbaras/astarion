import { keptDie } from "../protocol/table.ts";
import type { RollMode } from "../protocol/table.ts";

export const DIE_SIDES = [4, 6, 8, 10, 12, 20] as const;

export type DieRoll = { sides: number; rolls: number[]; modifier: number; total: number; mode?: RollMode };

export type Random = (max: number) => number;

export const cryptoRandom: Random = (max) => {
  // Rejection sampling keeps every face equally likely.
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer);
  while (buffer[0] >= limit);
  return buffer[0] % max;
};

export function rollDice(sides: number, count = 1, modifier = 0, random: Random = cryptoRandom): DieRoll {
  if (!Number.isInteger(sides) || sides < 2) throw new RangeError(`Invalid die: d${sides}`);
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new RangeError(`Invalid dice count: ${count}`);
  const rolls = Array.from({ length: count }, () => random(sides) + 1);
  return { sides, rolls, modifier, total: rolls.reduce((sum, value) => sum + value, modifier) };
}

/** One die, or two d20 keeping the higher (Ventaja) or the lower (Desventaja). */
export function rollCheck(sides: number, mode: RollMode = "normal", modifier = 0, random: Random = cryptoRandom): DieRoll {
  if (mode === "normal" || sides !== 20) return rollDice(sides, 1, modifier, random);
  const { rolls } = rollDice(20, 2, 0, random);
  return { sides, rolls, modifier, total: keptDie(rolls, mode) + modifier, mode };
}

export const formatModifier = (value: number) => (value === 0 ? "" : value > 0 ? ` + ${value}` : ` − ${-value}`);

export const signed = (value: number) => (value >= 0 ? `+${value}` : `−${-value}`);
