// Detects a deliberate shake from DeviceMotion: several strong, direction-
// changing jolts inside a short window, so walking or setting the phone down
// does not throw dice.

export type ShakeOptions = { threshold?: number; jolts?: number; windowMs?: number; cooldownMs?: number };

export class ShakeDetector {
  readonly #threshold: number;
  readonly #jolts: number;
  readonly #windowMs: number;
  readonly #cooldownMs: number;
  #peaks: { at: number; sign: number }[] = [];
  #lastShake = -Infinity;

  constructor({ threshold = 14, jolts = 3, windowMs = 900, cooldownMs = 1200 }: ShakeOptions = {}) {
    this.#threshold = threshold;
    this.#jolts = jolts;
    this.#windowMs = windowMs;
    this.#cooldownMs = cooldownMs;
  }

  /** Feeds one acceleration sample (gravity excluded, m/s²). Returns true when a shake completes. */
  sample(x: number, y: number, z: number, at: number): boolean {
    if (at - this.#lastShake < this.#cooldownMs) return false;
    const axis = [x, y, z].reduce((best, value) => (Math.abs(value) > Math.abs(best) ? value : best), 0);
    this.#peaks = this.#peaks.filter((peak) => at - peak.at <= this.#windowMs);
    if (Math.abs(axis) < this.#threshold) return false;
    const sign = Math.sign(axis);
    if (this.#peaks.at(-1)?.sign === sign) return false;
    this.#peaks.push({ at, sign });
    if (this.#peaks.length < this.#jolts) return false;
    this.#peaks = [];
    this.#lastShake = at;
    return true;
  }
}

type MotionPermission = { requestPermission?: () => Promise<"granted" | "denied"> };

/** Browsers only deliver motion events to secure contexts (HTTPS or localhost). */
export const motionSupported = () => typeof window !== "undefined" && window.isSecureContext && "DeviceMotionEvent" in window;

/** iOS gates motion behind a user gesture; other browsers grant it implicitly. */
export async function requestMotion(): Promise<boolean> {
  if (!motionSupported()) return false;
  const motion = DeviceMotionEvent as unknown as MotionPermission;
  if (!motion.requestPermission) return true;
  try {
    return (await motion.requestPermission()) === "granted";
  } catch {
    return false;
  }
}
