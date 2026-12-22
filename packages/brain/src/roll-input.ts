import { acceptAnswer, rollModifier } from "@astarion/engine";
import type { RollAnswer, RollRequest } from "@astarion/engine";

/** A refused answer says why, and `fix` gives the `/tirar` to send instead when it is unambiguous. */
export type ParsedRoll = { answer: RollAnswer } | { problem: string; fix?: string };

function totalRange(request: RollRequest) {
  const modifier = rollModifier(request);
  return { modifier, min: request.count + modifier, max: request.count * request.sides + modifier };
}

export const tableRolls = "o /tirar solo para que tire la mesa.";

const signed = (value: number) => `${value < 0 ? "-" : "+"}${Math.abs(value)}`;

export function rollInstructions(request: RollRequest) {
  const { count, sides, keep } = request;
  const { min, max, modifier } = totalRange(request);
  const result = keep
    ? `los ${count} dados por separado, sin modificadores (cada dado entre 1 y ${sides})`
    : `el total${modifier ? ", incluido el modificador" : ""} (entre ${min} y ${max})`;
  return `Respondé /tirar con ${result}, ${tableRolls}`;
}

const STAT_NAMES: Record<string, string> = { FUE: "Fuerza", AGI: "Agilidad", PER: "Percepción", VIT: "Vitalidad", INT: "Inteligencia" };

/** What a roll tests, in the words a player says at the table: "Persuadir", "Inteligencia", "ataque". */
export function rollCheckName(label: string) {
  const check = /^prueba de (.+)$/iu.exec(label.trim())?.[1] ?? label.trim();
  return STAT_NAMES[check] ?? check;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
/** Advantage is a d20 idea: a d6 pool keeping its highest (or, at zero dice, lowest) die is just the roll. */
const edge = ({ keep, sides }: RollRequest) =>
  sides !== 20 ? "" : keep === "highest" ? " con ventaja" : keep === "lowest" ? " con desventaja" : "";

/**
 * The Narrator asking a hero to roll: the check and what rides on it, in plain words.
 * The dice, the total and how to answer stay in the table's roll control.
 */
export function rollRequestLine(name: string, request: RollRequest, label: string, stake?: string) {
  const roll = `tirá ${rollCheckName(label)}${edge(request)}`;
  const goal = stake?.trim().replace(/[.!?]+$/u, "");
  return goal ? `${name}, a ver si lográs ${lowerFirst(goal)}: ${roll}.` : `${name}, ${roll}.`;
}

/** The same request told about the hero, for a turn narrated while the roll waits. */
export function pendingRollFact(name: string, request: RollRequest, label: string, stake?: string) {
  const goal = stake?.trim().replace(/[.!?]+$/u, "");
  return `${name} tiene que tirar ${rollCheckName(label)}${edge(request)}${goal ? ` para ${lowerFirst(goal)}` : ""}.`;
}

/** Shows the `/tirar` answer for what the dice showed, when that reading is unambiguous. */
export function rollExample(request: RollRequest, shown: number) {
  const { count, sides, keep } = request;
  if (keep || shown < count || shown > count * sides) return;
  const total = shown + rollModifier(request);
  return `si ${count === 1 ? "el dado marcó" : "los dados suman"} ${shown}, respondé /tirar ${total}`;
}

/** Shows the `/tirar` answers for a number reported in words, which may be what the dice showed or the total. */
export function reportedRollExample(request: RollRequest, reported: number) {
  const { modifier, min, max } = totalRange(request);
  const asTotal = !request.keep && modifier !== 0 && reported >= min && reported <= max
    && `si ${reported} ya incluye el modificador, respondé /tirar ${reported}`;
  return [rollExample(request, reported), asTotal].filter(Boolean).join("; ") || undefined;
}

function valid(request: RollRequest, answer: RollAnswer) {
  try {
    acceptAnswer(request, answer);
    return answer;
  } catch {
    return undefined;
  }
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Reads a sum as dice faces plus modifier or, on several dice, as their subtotal plus modifier, refusing a sum that fits both. */
function parseSum(request: RollRequest, terms: number[]): ParsedRoll {
  const { count, keep } = request;
  if (keep) return { problem: "No sumes: con dados que se comparan, escribí cada dado por separado." };
  const { modifier } = totalRange(request);
  const dice = terms.slice(0, count);
  const diceAdded = sum(terms.slice(count));
  const [subtotal, ...rest] = terms;
  const asFaces = terms.length >= count && (terms.length === count || diceAdded === modifier) && valid(request, { faces: dice });
  const asTotal = count > 1 && sum(rest) === modifier && valid(request, { total: subtotal });
  if (asFaces && asTotal) return { problem: "No queda claro si sumaste solo los dados o los dados y el modificador." };
  const answer = asFaces || asTotal;
  if (answer) return { answer };
  const [shown, added] = terms.length > count ? [sum(dice), diceAdded] : [subtotal, sum(rest)];
  if (added === modifier) return { problem: `Cada dado va de 1 a ${request.sides}.` };
  const mismatch = `sumaste ${signed(added)}, pero el modificador es ${signed(modifier)}.`;
  const problem = terms.length === count
    ? `Si son los dados, cada uno va de 1 a ${request.sides}; si ${shown} es la suma de los dados, ${mismatch}`
    : `${mismatch[0].toUpperCase()}${mismatch.slice(1)}`;
  const fix = rollExample(request, shown);
  return { problem, ...(fix && { fix }) };
}

export function parseRollAnswer(request: RollRequest, input: string): ParsedRoll {
  const text = input.trim();
  if (/^[+-]?\d+(?:\s*[+-]\s*\d+)+$/.test(text)) {
    return parseSum(request, text.replace(/\s+/g, "").match(/[+-]?\d+/g)!.map(Number));
  }
  const tokens = text.split(/[\s,]+/);
  if (!tokens.every((token) => /^[+-]?\d+$/.test(token))) {
    return { problem: `«${text}» no es una tirada: escribí solo números enteros.` };
  }
  const dice = tokens.map(Number);
  const { modifier, min, max } = totalRange(request);
  if (dice.length > 1) {
    return dice.length === request.count
      ? valid(request, { faces: dice }) ? { answer: { faces: dice } } : { problem: `Cada dado va de 1 a ${request.sides}.` }
      : { problem: `Esa tirada lleva ${request.count} ${request.count === 1 ? "dado" : "dados"} y escribiste ${dice.length}.` };
  }
  const [value] = dice;
  if (request.keep) return { problem: `Esa tirada lleva ${request.count} dados: escribí cada uno por separado.` };
  if (value >= min && value <= max) {
    const sum = value - modifier;
    return { answer: request.count === 1 ? { faces: [sum] } : { total: sum } };
  }
  if (value >= request.count && value <= request.count * request.sides) {
    return { answer: request.count === 1 ? { faces: [value] } : { total: value } };
  }
  return {
    problem: value > max ? `${value} supera el máximo posible (${max}).` : `${value} está por debajo del mínimo posible (${min}).`,
  };
}
