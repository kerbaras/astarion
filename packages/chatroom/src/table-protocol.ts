import { z } from "zod";

export const tableTurn = z.int().positive();
export const actionText = z.string().trim().min(1).max(1000);
const inputId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const submitted = { turn: tableTurn, inputId };

export const tableMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("action"), ...submitted, text: actionText }),
  z.strictObject({ kind: z.literal("roll"), ...submitted, rollId: z.string().min(1).max(128), answer: actionText.optional() }),
  z.strictObject({ kind: z.literal("query"), turn: tableTurn, text: actionText }),
  z.strictObject({ kind: z.literal("ready"), ...submitted }),
]);

export type TableMessage = z.infer<typeof tableMessage>;
export type Submission = Exclude<TableMessage, { kind: "query" }>;
export type SubmissionReceipt = Pick<Submission, "kind" | "turn" | "inputId"> & { accepted: true };
export type QueryAnswer = { kind: "query"; turn: number; answer: string };
