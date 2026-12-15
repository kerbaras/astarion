import { STATS } from "./constants.js";

export const DICE_BINDINGS = ["weapon", "stat", "rango", ...STATS] as const;
export type DiceBinding = (typeof DICE_BINDINGS)[number];

/** One `+`/`-` separated part of a dice expression such as `@weapon + 1d8 + @stat`. */
export type DiceTerm =
  | { kind: "dice"; count: number; sides: number }
  | { kind: "flat"; value: number }
  | { kind: "binding"; name: DiceBinding; sign: 1 | -1 };

const MAX_TERMS = 8;
const TERM = /^(?:(\d+)d(\d+)|(\d+)|@(\w+))$/;

export function parseDiceExpr(expr: string): DiceTerm[] {
  const tokens = expr.replace(/\s+/g, "").split(/(?=[+-])/);
  if (tokens.length > MAX_TERMS) throw new Error(`'${expr}' has more than ${MAX_TERMS} terms`);
  return tokens.map((token) => {
    const sign = token.startsWith("-") ? -1 : 1;
    const match = TERM.exec(token.replace(/^[+-]/, ""));
    if (!match) throw new Error(`'${expr}' is not a dice expression`);
    const [, count, sides, flat, binding] = match;
    if (flat !== undefined) {
      const value = Number(flat);
      if (value > 100) throw new Error(`'${expr}': ${value} is above 100`);
      return { kind: "flat", value: sign * value };
    }
    if (sign < 0) throw new Error(`'${expr}': only flat numbers can be subtracted`);
    if (binding !== undefined) {
      if (!(DICE_BINDINGS as readonly string[]).includes(binding)) throw new Error(`'${expr}': unknown binding @${binding}`);
      return { kind: "binding", name: binding as DiceBinding, sign };
    }
    const dice = { kind: "dice" as const, count: Number(count), sides: Number(sides) };
    if (dice.count < 1 || dice.count > 20 || dice.sides < 2 || dice.sides > 100) {
      throw new Error(`'${expr}': ${token} must be 1-20 dice of 2-100 sides`);
    }
    return dice;
  });
}
