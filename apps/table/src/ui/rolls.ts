import { keptDie } from "../protocol/table";
import type { RollMode, RollTerm, TableEvent } from "../protocol/table";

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

type RollEntry = Extract<TableEvent, { kind: "roll" }>;
type ResultEntry = Extract<TableEvent, { kind: "roll_result" }>;

/** The one word a roll's outcome is written in: Logra, Falla, Natural or Pifia. Colour never carries it. */
export function outcomeWord(entry: RollEntry) {
  const natural = entry.sides === 20 && (entry.rolls.length === 1 || (entry.mode && entry.mode !== "normal")) ? keptDie(entry.rolls, entry.mode) : null;
  if (natural === 20) return "Natural";
  if (entry.success !== undefined) return entry.success ? "Logra" : "Falla";
  return natural === 1 ? "Pifia" : undefined;
}

/** Reads a host's roll line ("Ana · Prueba: 1d20: 20 + 3 = 23 (20 natural) vs CD 12 → éxito") as who, what, total and outcome. */
export function readRollResult(entry: ResultEntry) {
  const [head, ...rest] = entry.text.split(":");
  const body = rest.join(":");
  const [who, ...what] = head.split(" · ");
  const natural = entry.dice.find((group) => group.natural)?.natural;
  const outcome = /→\s*(éxito|fallo|falla|fracaso)/i.exec(body)?.[1]?.toLowerCase();
  const total = /=\s*(-?\d+)(?![\s\S]*=)/.exec(body)?.[1];
  const effect = /→\s*(\d+)\s*(\p{L}+)?/u.exec(body);
  const word = natural === 20 ? "Natural" : natural === 1 ? "Pifia"
    : outcome ? (outcome === "éxito" ? "Logra" : "Falla") : effect?.[2];
  const value = outcome || natural ? total : effect?.[1] ?? total;
  return { who: who.trim(), what: what.join(" · ").trim() || undefined, value, word, natural };
}
