export type DrawFn = (bound: number) => number;

export type RollMode = "normal" | "ventaja" | "desventaja";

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
  faces: number[];
  total: number;
};

export function resolveRollMode(advantageSources: number, disadvantageSources: number): RollMode {
  const hasAdv = advantageSources > 0;
  const hasDis = disadvantageSources > 0;
  if (hasAdv && !hasDis) return "ventaja";
  if (hasDis && !hasAdv) return "desventaja";
  return "normal";
}

export function rollD20(draw: DrawFn, advantageSources = 0, disadvantageSources = 0): D20RollResult {
  const mode = resolveRollMode(advantageSources, disadvantageSources);
  if (mode === "normal") {
    const roll = draw(20);
    return { mode, rolls: [roll], kept: roll, natural20: roll === 20, natural1: roll === 1 };
  }
  const first = draw(20);
  const second = draw(20);
  const kept = mode === "ventaja" ? Math.max(first, second) : Math.min(first, second);
  return { mode, rolls: [first, second], kept, natural20: kept === 20, natural1: kept === 1 };
}

export function rollDice(draw: DrawFn, count: number, sides: number): DiceRollResult {
  if (!Number.isInteger(count) || count < 1) throw new Error(`Invalid dice count: ${count}`);
  if (!Number.isInteger(sides) || sides < 2) throw new Error(`Invalid dice sides: ${sides}`);
  const faces: number[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const face = draw(sides);
    faces.push(face);
    total += face;
  }
  return { count, sides, faces, total };
}
