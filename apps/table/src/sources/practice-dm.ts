import { keptDie } from "../protocol/table.ts";
import type { PlayerIntent, RollRequest, Sheet, TableEvent } from "../protocol/table.ts";

export type PracticeDmOptions = {
  emit: (event: TableEvent) => unknown;
  sheet: (playerId: string) => Sheet | undefined;
  turn: () => number;
  wait: (ms: number) => Promise<void>;
};

const PRACTICE_CHECK = { skill: "percibir", label: "Percibir", stat: "PER", dc: 12 } as const;
const REQUEST_DELAY_MS = 900;

/** Percibir for this hero, built from the sheet: PER, plus Rango when the skill is trained. */
export function practiceRequest(id: string, playerId: string, sheet: Sheet | undefined): RollRequest {
  const { skill, label, stat, dc } = PRACTICE_CHECK;
  const trained = sheet?.skills.some((entry) => entry.id === skill) ?? false;
  const terms = [
    { label: stat, value: sheet?.stats[stat] ?? 0 },
    ...(trained && sheet?.rank ? [{ label: "Rango", value: sheet.rank }] : []),
  ];
  return {
    id, playerId, label, sides: 20, dc, terms,
    modifier: terms.reduce((sum, term) => sum + term.value, 0),
  };
}

/**
 * A stand-in DM for practice: it echoes actions, answers each one with a
 * Percibir check, and resolves rolls with the modifier it asked for, never the
 * one the player sent. The recorded replay and the local mock DM share it.
 */
export class PracticeDm {
  readonly #options: PracticeDmOptions;
  readonly #pending = new Map<string, RollRequest>();
  #counter = 0;

  constructor(options: PracticeDmOptions) {
    this.#options = options;
  }

  async answer(intent: PlayerIntent) {
    const { emit, sheet, turn, wait } = this.#options;
    const id = `practice-${++this.#counter}`;
    if (intent.kind === "action") {
      await emit({ kind: "action", id, turn: turn(), playerId: intent.playerId, text: intent.text, inputId: intent.inputId });
      await wait(REQUEST_DELAY_MS);
      const request = practiceRequest(`${id}-roll`, intent.playerId, sheet(intent.playerId));
      this.#pending.set(request.id, request);
      await emit({ kind: "roll_request", request });
    } else if (intent.kind === "roll") {
      const request = intent.requestId ? this.#pending.get(intent.requestId) : undefined;
      if (request && request.playerId !== intent.playerId) return;
      if (request) this.#pending.delete(request.id);
      const mode = request?.mode ?? intent.mode ?? "normal";
      const natural = keptDie(intent.rolls, mode);
      const modifier = request?.modifier ?? intent.modifier;
      const total = natural + modifier;
      const success = request?.dc === undefined ? undefined
        : request.sides === 20 && natural === 20 ? true
        : request.sides === 20 && natural === 1 ? false
        : total >= request.dc;
      await emit({
        kind: "roll", id: request?.id ?? id, turn: turn(), playerId: intent.playerId,
        label: request?.label ?? "Tirada libre", sides: intent.sides, rolls: intent.rolls,
        modifier, total, inputId: intent.inputId,
        ...(mode === "normal" ? {} : { mode }),
        ...(request?.terms ? { terms: request.terms } : {}),
        ...(request?.dc === undefined ? {} : { dc: request.dc, success }),
      });
    }
  }
}
