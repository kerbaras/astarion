/** What a seat is visibly doing in the composer before it sends anything. */
export type SeatActivity = "typing" | "talking" | "idle";
export type Composing = { playerId: string; kind: Exclude<SeatActivity, "idle"> };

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
    const quiet = allSpoken && !composing.length ? tablePacing.allSpokenQuietMs : this.quietMs();
    const held = Math.max(burst.lastAt + quiet, ...composing.map(({ playerId }) => this.#composing.get(playerId)!.until));
    return Math.min(held, burst.startedAt + tablePacing.hardCapMs);
  }
}
