import { mentionsTableTerm } from "./table-knowledge.js";

type NarrationEntry = { cursor: number; seq?: number; text: string; recipients?: readonly string[] };
type PlayerEntry = { afterNarration: number; afterRoll: number; playerId: string; text: string };
type RollEntry = { seq: number; text: string };

export type NarrationTranscript = {
  enteredAt: number;
  narration: readonly NarrationEntry[];
  players: readonly PlayerEntry[];
  rolls: readonly RollEntry[];
  names: ReadonlyMap<string, string>;
};

type TableLine = { speaker: string; text: string };
export type NarrationContext = {
  previousScenesSummary: TableLine[];
  currentSceneMessages: TableLine[];
  currentSceneRolls: string[];
};

function excerpt(text: string): string {
  const compact = text.trim().replace(/\s+/gu, " ");
  if (compact.length <= 220) return compact;
  return `${compact.slice(0, 220).replace(/\s+\S*$/u, "")}…`;
}

/** Rebuild from the shared table transcript, never from planner intents or raw canon. */
export function buildNarrationContext(transcript: NarrationTranscript, withheld: readonly string[]): NarrationContext {
  const { enteredAt } = transcript;
  const visible = (text: string) => !withheld.some((term) => mentionsTableTerm(text, term));
  const narration = transcript.narration.flatMap(({ cursor, seq, text, recipients }) => {
    const line = { speaker: "DM", text };
    return recipients === undefined && visible(text) ? [{ order: 2 * cursor, seq: seq ?? 0, line }] : [];
  });
  const players = transcript.players.flatMap(({ afterNarration, afterRoll, playerId, text }) => {
    const name = transcript.names.get(playerId);
    const line = { speaker: name && visible(name) ? name : playerId, text };
    return visible(text) ? [{ order: 2 * afterNarration + 1, seq: afterRoll, line }] : [];
  });
  const chronological = (a: { order: number }, b: { order: number }) => a.order - b.order;
  return {
    previousScenesSummary: [
      ...narration.filter(({ seq }) => seq < enteredAt).slice(-4),
      ...players.filter(({ seq }) => seq < enteredAt).slice(-6),
    ].sort(chronological).map(({ line }) => ({ ...line, text: excerpt(line.text) })),
    currentSceneMessages: [...narration, ...players].filter(({ seq }) => seq >= enteredAt)
      .sort(chronological).map(({ line }) => line),
    currentSceneRolls: transcript.rolls.filter(({ seq, text }) => seq >= enteredAt && visible(text))
      .map(({ text }) => text),
  };
}
