import { acceptAnswer, rollModifier } from "@astarion/engine";
import type { RollAnswer, RollRequest } from "@astarion/engine";

function totalRange(request: RollRequest) {
  const modifier = rollModifier(request);
  return { modifier, min: request.count + modifier, max: request.count * request.sides + modifier };
}

export function rollInstructions(request: RollRequest) {
  const { count, sides, keep } = request;
  const { min, max, modifier } = totalRange(request);
  const result = keep
    ? `los ${count} dados por separado, sin modificadores (cada dado entre 1 y ${sides})`
    : `el total${modifier ? ", incluido el modificador" : ""} (entre ${min} y ${max})`;
  return `Respondé /tirar con ${result}, o /tirar solo para que tire la mesa.`;
}

export function parseRollAnswer(request: RollRequest, input: string): RollAnswer | null {
  const tokens = input.split(/[\s,]+/);
  if (!tokens.every((token) => /^[+-]?\d+$/.test(token))) return null;
  const dice = tokens.map(Number);
  if (!dice.every(Number.isSafeInteger)) return null;
  const { modifier, min, max } = totalRange(request);
  const [value] = dice;
  const sum = value >= min && value <= max ? value - modifier : value;
  const answer: RollAnswer = dice.length === 1 && !request.keep
    ? request.count === 1 ? { faces: [sum] } : { total: sum }
    : { faces: dice };
  try {
    acceptAnswer(request, answer);
    return answer;
  } catch {
    return null;
  }
}
