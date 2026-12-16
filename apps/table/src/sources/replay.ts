import type { PlayerIntent } from "../protocol/table";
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

/** Plays a recorded game as if it were happening now; player intents echo locally. */
export class ReplaySource implements TableSource {
  readonly label = "Partida grabada";
  readonly #recording: Recording;
  readonly #speed: number;
  readonly #maxGapMs: number;
  readonly #schedule: NonNullable<ReplayOptions["schedule"]>;
  #listener: SourceListener | null = null;
  #cancel: (() => void) | null = null;
  #turn = 0;
  #echoes = 0;

  constructor(recording: Recording, { speed = 1, maxGapMs = 6000, schedule = defaultSchedule }: ReplayOptions = {}) {
    this.#recording = recording;
    this.#speed = speed;
    this.#maxGapMs = maxGapMs;
    this.#schedule = schedule;
  }

  async connect(listener: SourceListener) {
    this.#listener = listener;
    const { events, liveFrom } = this.#recording;
    for (const { event } of events.slice(0, liveFrom)) this.#emit(event);
    listener.status("replay");
    this.#play(liveFrom);
  }

  async send(intent: PlayerIntent) {
    const id = `local-${++this.#echoes}`;
    if (intent.kind === "action") {
      this.#emit({ kind: "action", id, turn: this.#turn, playerId: intent.playerId, text: intent.text });
    } else if (intent.kind === "roll") {
      const total = intent.rolls.reduce((sum, value) => sum + value, intent.modifier);
      this.#emit({
        kind: "roll", id: intent.requestId ?? id, turn: this.#turn, playerId: intent.playerId,
        label: `d${intent.sides}`, sides: intent.sides, rolls: intent.rolls, modifier: intent.modifier, total,
      });
    }
  }

  disconnect() {
    this.#cancel?.();
    this.#cancel = null;
    this.#listener = null;
  }

  #emit(event: Recording["events"][number]["event"]) {
    if (event.kind === "turn") this.#turn = event.turn;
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
