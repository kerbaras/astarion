import { cryptoRandom } from "../dice/dice";
import type { Random } from "../dice/dice";
import { keptDie } from "../protocol/table";
import type { HostedRoll, RollDiceGroup, RollMode, RollTerm, TableEvent } from "../protocol/table";
import { STAT_NAMES } from "./seats";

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
const OUTCOME_WORDS: Record<string, string> = { "crítico": "Crítico", "éxito": "Logra", "éxito con complicación": "Logra" };

export function readRollResult(entry: ResultEntry) {
  const [head, ...rest] = entry.text.split(":");
  const body = rest.join(":");
  const [who, ...what] = head.split(" · ");
  const natural = entry.dice.find((group) => group.natural)?.natural;
  const outcome = /→\s*(crítico|éxito con complicación|éxito|fallo|falla|fracaso)/iu.exec(body)?.[1]?.toLowerCase();
  const total = /=\s*(-?\d+)(?![\s\S]*=)/.exec(body)?.[1] ?? /^\s*(\d+)\s*→/u.exec(body)?.[1];
  const effect = /→\s*(\d+)\s*(\p{L}+)?/u.exec(body);
  const word = natural === 20 ? "Natural" : natural === 1 ? "Pifia"
    : outcome ? OUTCOME_WORDS[outcome] ?? "Falla" : effect?.[2];
  const value = outcome || natural ? total : effect?.[1] ?? total;
  return { who: who.trim(), what: what.join(" · ").trim() || undefined, value, word, natural };
}

/** "Sumás +3 de Agilidad." — what gets added, as a sentence. */
export function addsSentence(terms: RollTerm[]) {
  const parts = terms.filter(({ value }) => value !== 0)
    .map(({ label, value }) => `${value > 0 ? "+" : "−"}${Math.abs(value)} de ${termName(label)}`);
  if (parts.length === 0) return null;
  return `Sumás ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`}.`;
}

export const termName = (label: string) => STAT_NAMES[label as keyof typeof STAT_NAMES] ?? label;

/** "12 + 3 de Agilidad = 15"; a natural 20 "20 natural · pasa siempre". */
export function pickerReadout(face: number, sides: number, terms: RollTerm[]) {
  if (sides === 20 && face === 20) return "20 natural · pasa siempre";
  const bonus = terms.filter(({ value }) => value !== 0);
  if (bonus.length === 0) return `Sacaste ${face}`;
  const total = bonus.reduce((sum, { value }) => sum + value, face);
  return `${face}${bonus.map(({ label, value }) => ` ${value < 0 ? "−" : "+"} ${Math.abs(value)} de ${termName(label)}`).join("")} = ${total}`;
}

export function makeRollAnswer({ dice }: HostedRoll, random: Random = cryptoRandom) {
  const faces = Array.from({ length: dice.count }, () => random(dice.sides) + 1);
  const total = faces.reduce((sum, face) => sum + face, dice.terms.reduce((sum, term) => sum + term.value, 0));
  return dice.keep || dice.count > 1 ? faces.join(" ") : String(total);
}

export function rollAnswerHint({ count, sides, keep, terms }: HostedRoll["dice"]) {
  if (keep) return `Ingresá los ${count} dados por separado (de 1 a ${sides}).`;
  const modifier = terms.reduce((sum, term) => sum + term.value, 0);
  return `Total entre ${count + modifier} y ${count * sides + modifier}${modifier ? ", con el modificador" : ""}.`;
}

/** The command for a roll: "Tirá Percibir", also when the host labels it "prueba de Percibir". */
export const rollTitle = (label: string) => `Tirá ${label.replace(/^prueba de\s+/i, "")}`;

type RollResult = Extract<TableEvent, { kind: "roll_result" }>;

/**
 * The dice a seat threw, among the roll results that came back since: every group of the
 * first line, from the seat's own line on, holding a group with the thrown sides and count.
 * A hit's damage can come on its own line under the target's name, so lines after the
 * seat's own count too. `undefined` while the seat's result has not come back; `null` when
 * it came without those dice or with only their sum.
 */
export function thrownDice(fresh: readonly RollResult[], who: string, sides: number, count: number): RollDiceGroup[] | null | undefined {
  const own = fresh.findIndex((entry) => readRollResult(entry).who === who);
  if (own < 0) return undefined;
  const thrown = (group: RollDiceGroup) => group.sides === sides && group.count === count;
  const line = fresh.slice(own).find((entry) => entry.dice.some(thrown));
  // A sum alone gives the thrown dice no faces to land on.
  return line?.dice.find(thrown)?.faces ? line.dice : null;
}
