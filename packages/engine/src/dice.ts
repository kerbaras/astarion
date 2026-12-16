import { z } from "zod";

const termSchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
  value: z.int().min(-1000).max(1000),
});

export const rollRequestSchema = z.strictObject({
  roller: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  count: z.int().min(1).max(100),
  sides: z.int().min(2).max(1000),
  keep: z.enum(["highest", "lowest"]).optional(),
  terms: z.array(termSchema).max(8),
}).refine(({ keep, count }) => !keep || count > 1, { message: "Keeping one die needs more than one die" });

export const rollAnswerSchema = z.union([
  z.strictObject({ faces: z.array(z.int()).min(1).max(100) }),
  z.strictObject({ total: z.int() }),
]);

export type RollRequest = z.infer<typeof rollRequestSchema>;
export type RollAnswer = z.infer<typeof rollAnswerSchema>;
/** `faces` is null when the roller reported only the sum of the dice. */
export type RolledDice = { faces: number[] | null; total: number };

export interface Dice {
  roll(request: RollRequest): RolledDice;
}

export function rollModifier(request: RollRequest): number {
  return request.terms.reduce((sum, { value }) => sum + value, 0);
}

export function formatRoll(request: RollRequest): string {
  const dice = `${request.count}d${request.sides}`;
  const keep = request.keep === "highest" ? " (la más alta)" : request.keep === "lowest" ? " (la más baja)" : "";
  const terms = request.terms
    .filter(({ value }) => value !== 0)
    .map(({ label, value }) => ` ${value < 0 ? "-" : "+"} ${Math.abs(value)} (${label})`)
    .join("");
  return `${dice}${keep}${terms}`;
}

export function acceptAnswer(request: RollRequest, answer: RollAnswer): RolledDice {
  const { count, sides } = request;
  if ("faces" in answer) {
    if (answer.faces.length !== count) throw new Error(`Expected ${count} dice for ${formatRoll(request)}`);
    if (answer.faces.some((face) => face < 1 || face > sides)) {
      throw new Error(`Each die of ${formatRoll(request)} must be between 1 and ${sides}`);
    }
    return { faces: [...answer.faces], total: answer.faces.reduce((sum, face) => sum + face, 0) };
  }
  if (request.keep) throw new Error(`Report each die of ${formatRoll(request)}, not only the sum`);
  if (answer.total < count || answer.total > count * sides) {
    throw new Error(`The dice of ${formatRoll(request)} must sum between ${count} and ${count * sides}`);
  }
  return { faces: count === 1 ? [answer.total] : null, total: answer.total };
}

export function rngDice(draw: (bound: number) => number): Dice {
  return {
    roll({ count, sides }) {
      const faces = Array.from({ length: count }, () => draw(sides));
      return { faces, total: faces.reduce((sum, face) => sum + face, 0) };
    },
  };
}
