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

/** Shows the `/tirar` answer for what the dice showed, when that reading is unambiguous. */
export function rollExample(request: RollRequest, shown: number) {
  const { count, sides, keep } = request;
  if (keep || shown < count || shown > count * sides) return;
  const total = shown + rollModifier(request);
  return `si ${count === 1 ? "el dado marcó" : "los dados suman"} ${shown}, respondé /tirar ${total}`;
}

function accept(request: RollRequest, answer: RollAnswer): ParsedRoll {
  try {
    acceptAnswer(request, answer);
    return { answer };
  } catch {
    return { problem: `Cada dado va de 1 a ${request.sides}.` };
  }
}

function parseSum(request: RollRequest, terms: number[]): ParsedRoll {
  if (request.keep) return { problem: "No sumes: con dados que se comparan, escribí cada dado por separado." };
  const { modifier } = totalRange(request);
  const dice = terms.slice(0, request.count);
  const added = terms.slice(request.count).reduce((sum, term) => sum + term, 0);
  if (terms.length === request.count || added === modifier) return accept(request, { faces: dice });
  const shown = dice.reduce((sum, face) => sum + face, 0);
  const fix = rollExample(request, shown);
  return { problem: `Sumaste ${signed(added)}, pero el modificador es ${signed(modifier)}.`, ...(fix && { fix }) };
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
      ? accept(request, { faces: dice })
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
