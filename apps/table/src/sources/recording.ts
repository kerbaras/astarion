import type { TableEvent } from "../protocol/table.ts";

/** A real game exported from a hosted-game SQLite file, with original timing. */
export type Recording = {
  title: string;
  source: { kind: "hosted-game-sqlite"; file: string; model?: string; recordedAt?: string };
  /** Index of the first event streamed live; earlier events load as history. */
  liveFrom: number;
  events: { at: number; event: TableEvent }[];
};
