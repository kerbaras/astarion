import { asHistory } from "../protocol/table";
import type { PlayerIntent, Sheet, TableEvent } from "../protocol/table";
import { PracticeDm } from "./practice-dm";
import type { Recording } from "./recording";
import type { SourceListener, TableSource } from "./source";

export type ReplayOptions = {
  /** Playback speed multiplier for the recorded gaps between events. */
  speed?: number;
  /** Longest pause between two events, after scaling, in ms. */
  maxGapMs?: number;
  schedule?: (callback: () => void, ms: number) => () => void;
};

const defaultSchedule = (callback: () => void, ms: number) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

/**
 * Plays a recorded game as if it were happening now. The recording belongs to
 * its original players; what this player sends is answered by a practice DM.
 */
export class ReplaySource implements TableSource {
  readonly label = "Partida grabada";
  readonly #recording: Recording;
  readonly #speed: number;
  readonly #maxGapMs: number;
  readonly #schedule: NonNullable<ReplayOptions["schedule"]>;
  readonly #sheets = new Map<string, Sheet>();
  readonly #dm: PracticeDm;
  #listener: SourceListener | null = null;
  #cancel: (() => void) | null = null;
  #turn = 0;

  constructor(recording: Recording, { speed = 1, maxGapMs = 6000, schedule = defaultSchedule }: ReplayOptions = {}) {
    this.#recording = recording;
    this.#speed = speed;
    this.#maxGapMs = maxGapMs;
    this.#schedule = schedule;
    this.#dm = new PracticeDm({
      emit: (event) => this.#emit(event),
      sheet: (id) => this.#sheets.get(id),
      turn: () => this.#turn,
      wait: (ms) => new Promise((resolve) => void this.#schedule(resolve, ms)),
    });
  }

  async connect(listener: SourceListener) {
    this.#listener = listener;
    const { events, liveFrom } = this.#recording;
    for (const { event } of events.slice(0, liveFrom)) this.#emit(asHistory(event));
    listener.status("replay");
    this.#play(liveFrom);
  }

  async send(intent: PlayerIntent) {
    await this.#dm.answer(intent);
  }

  disconnect() {
    this.#cancel?.();
    this.#cancel = null;
    this.#listener = null;
  }

  #emit(event: TableEvent) {
    if (event.kind === "turn") this.#turn = event.turn;
    if (event.kind === "sheet") this.#sheets.set(event.sheet.id, event.sheet);
    this.#listener?.event(event);
  }

  #play(index: number) {
    const { events } = this.#recording;
    if (index >= events.length) {
      this.#listener?.status("ended");
      return;
    }
    const previous = events[index - 1]?.at ?? events[index].at;
    const gap = Math.min(this.#maxGapMs, Math.max(0, events[index].at - previous) / this.#speed);
    this.#cancel = this.#schedule(() => {
      this.#emit(events[index].event);
      this.#play(index + 1);
    }, gap);
  }
}
