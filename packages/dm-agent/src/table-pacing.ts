/** What a seat is visibly doing in the composer before it sends anything. */
export type SeatActivity = "typing" | "talking" | "idle";
export type Composing = { playerId: string; kind: Exclude<SeatActivity, "idle"> };
/** Whether a seat's voiced narration is playing, has caught up with the table, or is switched off. */
export type NarrationListening = "playing" | "heard" | "off";

export const tablePacing = {
  /** Quiet before the table's own rhythm is known (fewer than `minSamples` pauses). */
  defaultQuietMs: 2_000,
  minQuietMs: 1_500,
  maxQuietMs: 8_000,
  /** A burst ends after this many of the table's usual pauses. */
  pauseFactor: 1.5,
  /** Every active seat has spoken and nobody is composing: close almost at once. */
  allSpokenQuietMs: 250,
  /** Pauses longer than this are silences between bursts, not part of the table's rhythm. */
  maxPauseSampleMs: 30_000,
  minSamples: 3,
  samples: 12,
  /** A typing heartbeat holds the burst this long; the client repeats it while the draft changes. */
  typingTtlMs: 5_000,
  talkingTtlMs: 20_000,
  /** No burst stays open longer than this, whoever is still composing. */
  hardCapMs: 20_000,
  /** A "playing" heartbeat, or a fresh narration presumed playing for a listening seat, holds the burst this long. */
  listeningTtlMs: 8_000,
  /** Nobody waits on a narration longer than this, whoever is still listening. */
  maxListeningMs: 60_000,
  /** After a seat finishes hearing the narration, the burst gives it at least this long to start answering. */
  heardQuietMs: 4_000,
  /** A message arriving while the Brain plans reopens the burst at most this many times per beat. */
  maxReplans: 2,
  /** Only this early in planning: later, restarting the Brain costs the beat more than the late message saves. */
  replanWindowMs: 5_000,
} as const;

type Burst = { startedAt: number; lastAt: number; seats: Set<string> };

/**
 * Decides when a burst of free-flowing table talk is over, outside combat.
 * Purely advisory timing: it never touches canon, and losing it on restart only resets the rhythm.
 */
export class TablePacer {
  readonly #pauses: number[] = [];
  readonly #composing = new Map<string, { kind: Composing["kind"]; until: number }>();
  readonly #listening = new Map<string, { state: NarrationListening; until: number; reportedAt: number }>();
  #heardAt = -Infinity;
  #narratedAt = -Infinity;
  #lastMessageAt?: number;
  #burst?: Burst;

  message(playerId: string, at: number) {
    const pause = this.#lastMessageAt === undefined ? undefined : at - this.#lastMessageAt;
    if (pause !== undefined && pause >= 0 && pause <= tablePacing.maxPauseSampleMs) {
      this.#pauses.push(pause);
      if (this.#pauses.length > tablePacing.samples) this.#pauses.shift();
    }
    this.#lastMessageAt = at;
    this.#composing.delete(playerId);
    this.#burst ??= { startedAt: at, lastAt: at, seats: new Set() };
    this.#burst.lastAt = at;
    this.#burst.seats.add(playerId);
  }

  activity(playerId: string, activity: SeatActivity, at: number) {
    if (activity === "idle") this.#composing.delete(playerId);
    else this.#composing.set(playerId, {
      kind: activity, until: at + (activity === "typing" ? tablePacing.typingTtlMs : tablePacing.talkingTtlMs),
    });
  }

  listening(playerId: string, state: NarrationListening, at: number) {
    const prior = this.#listening.get(playerId);
    if (state === "playing") {
      this.#listening.set(playerId, { state, until: at + tablePacing.listeningTtlMs, reportedAt: at });
      return;
    }
    if (prior?.state === "playing" && prior.until > at) this.#heardAt = Math.max(this.#heardAt, at);
    this.#listening.set(playerId, { state, until: at, reportedAt: at });
  }

  /**
   * A voiced narration reached the table: every seat with narration on that answered the previous one is presumed
   * to be hearing it (a closed tab stops being waited on after one narration), and messages
   * still waiting for the story only start their quiet once it lands, so nothing advances before the table hears it.
   */
  narrated(at: number) {
    for (const seat of this.#listening.values()) {
      if (seat.state === "off" || seat.reportedAt < this.#narratedAt) continue;
      seat.state = "playing";
      seat.until = Math.max(seat.until, at + tablePacing.listeningTtlMs);
    }
    this.#narratedAt = at;
    if (!this.#burst) return;
    this.#burst.startedAt = Math.max(this.#burst.startedAt, at);
    this.#burst.lastAt = Math.max(this.#burst.lastAt, at);
  }

  /** Opens a burst nobody has spoken in yet, for a story beat that is ready to run once the table is. */
  hold(at: number) {
    this.#burst ??= { startedAt: at, lastAt: at, seats: new Set() };
  }

  /** The slow cycle took the burst; whatever arrives next starts a new one. */
  close() {
    this.#burst = undefined;
  }

  get open() {
    return this.#burst !== undefined;
  }

  composing(at: number, except?: string): Composing[] {
    return [...this.#composing].flatMap(([playerId, { kind, until }]) =>
      until > at && playerId !== except ? [{ playerId, kind }] : []);
  }

  /** The table's usual quiet between messages, scaled into how long a burst may pause before it ends. */
  quietMs() {
    if (this.#pauses.length < tablePacing.minSamples) return tablePacing.defaultQuietMs;
    const sorted = [...this.#pauses].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    return Math.min(tablePacing.maxQuietMs, Math.max(tablePacing.minQuietMs, Math.round(median * tablePacing.pauseFactor)));
  }

  /**
   * When the open burst ends for these active seats, or undefined when no burst is open.
   * `waiting` names seats already heard in this moment (a message the slow cycle has not consumed, or a pass).
   */
  closeAt(active: readonly string[], at: number, waiting: Iterable<string> = []) {
    const burst = this.#burst;
    if (!burst) return undefined;
    const composing = this.composing(at);
    const spoken = new Set([...burst.seats, ...waiting]);
    const allSpoken = active.length > 0 && active.every((id) => spoken.has(id));
    const heard = Math.min(burst.startedAt + tablePacing.maxListeningMs, Math.max(this.#heardAt,
      ...[...this.#listening].flatMap(([playerId, { state, until }]) =>
        state === "playing" && until > at && active.includes(playerId) ? [until] : [])));
    const quietFrom = Math.max(burst.lastAt, heard);
    const quiet = allSpoken && !composing.length ? tablePacing.allSpokenQuietMs : this.quietMs();
    const held = Math.max(quietFrom + (quietFrom > burst.lastAt ? Math.max(quiet, tablePacing.heardQuietMs) : quiet), ...composing.map(({ playerId }) => this.#composing.get(playerId)!.until));
    return Math.min(held, Math.max(burst.startedAt, heard) + tablePacing.hardCapMs);
  }
}
