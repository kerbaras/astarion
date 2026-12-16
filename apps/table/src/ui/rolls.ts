import { keptDie } from "../protocol/table";
import type { RollMode, RollTerm } from "../protocol/table";

type RollLike = { sides: number; rolls: number[]; mode?: RollMode; terms?: RollTerm[]; modifier: number; total: number };

const term = (label: string, value: number) => ` + ${label} ${value < 0 ? `−${-value}` : value}`;

/** "8 + PER 0 + Rango 1 = 9": the kept die, each named bonus, then the total. */
export function rollMath({ rolls, mode = "normal", terms, modifier, total }: RollLike) {
  const dice = mode === "normal" ? rolls.join(" + ") : String(keptDie(rolls, mode));
  const bonus = terms?.length
    ? terms.map(({ label, value }) => term(label, value)).join("")
    : modifier === 0 ? "" : ` ${modifier < 0 ? "−" : "+"} ${Math.abs(modifier)}`;
  return bonus || dice.includes("+") ? `${dice}${bonus} = ${total}` : dice;
}

/** Adds the die type when there is nothing to add up: "d20 · 8". */
export const rollLine = (roll: RollLike) => {
  const math = rollMath(roll);
  return math.includes("=") ? math : `d${roll.sides} · ${math}`;
};

/** "Ventaja: 8 y 15" so a two-die roll shows what was discarded. */
export const modeNote = ({ rolls, mode = "normal" }: Pick<RollLike, "rolls" | "mode">) =>
  mode === "normal" ? null : `${mode === "ventaja" ? "Ventaja" : "Desventaja"}: ${rolls.join(" y ")}`;

/** "d20 + PER 0 + Rango 1": what a requested roll will add, before rolling. */
export function rollFormula(sides: number, terms: RollTerm[] | undefined, modifier: number) {
  if (terms?.length) return `d${sides}${terms.map(({ label, value }) => term(label, value)).join("")}`;
  return `d${sides}${modifier === 0 ? "" : ` ${modifier < 0 ? "−" : "+"} ${Math.abs(modifier)}`}`;
}
