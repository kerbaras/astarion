import { expect, it } from "vitest";
import { NarrationQueue, voiceLevel } from "../src/hooks/useNarrationAudio";

it("resumes the interrupted segment and plays the pending scenes in order", () => {
  const history = { cursor: 1, segments: 1 };
  const interrupted = { cursor: 3, segments: 3 };
  const queued = { cursor: 5, segments: 2 };
  const newer = { cursor: 6, segments: 1 };
  const queue = new NarrationQueue();

  queue.start(interrupted.cursor);
  expect(queue.next([history, interrupted])).toBe(interrupted);
  queue.complete(interrupted, 0);

  // Muting aborts segment 1 before it completes; more narration arrives meanwhile.
  queue.start(newer.cursor);
  const feed = [history, interrupted, queued, newer];
  expect(queue.next(feed)).toBe(interrupted);
  expect(queue.segment(interrupted)).toBe(1);
  queue.complete(interrupted, 1);
  queue.complete(interrupted, 2);
  expect(queue.next(feed)).toBe(queued);
  expect(queue.segment(queued)).toBe(0);
  queue.complete(queued, 0);
  queue.complete(queued, 1);
  expect(queue.next(feed)).toBe(newer);
});

it("reports a passage played, pending or partly read", () => {
  const queue = new NarrationQueue();
  const earlier = { cursor: 2, segments: 1 };
  const current = { cursor: 3, segments: 2, chars: [60, 20] };
  const later = { cursor: 4, segments: 1 };
  expect(queue.played(current)).toBeUndefined();
  queue.start(current.cursor);
  expect(queue.played(earlier)).toEqual({ segment: 1, clip: 0 });
  expect(queue.played(current)).toEqual({ segment: 0, clip: 0 });
  queue.complete(current, 0);
  expect(queue.played(current)).toEqual({ segment: 1, clip: 0 });
  expect(queue.played(later)).toEqual({ segment: 0, clip: 0 });
  queue.complete(current, 1);
  expect(queue.played(current)).toEqual({ segment: 2, clip: 0 });
});

it("maps silence to 0, normal speech to the middle and a stressed word near the top", () => {
  const tone = (rms: number) => Float32Array.from({ length: 1024 }, (_, index) => rms * Math.SQRT2 * Math.sin(index / 8));
  expect(voiceLevel(new Float32Array(1024))).toBe(0);
  expect(voiceLevel(tone(10 ** (-22 / 20)))).toBeCloseTo(26 / 36, 1);
  expect(voiceLevel(tone(10 ** (-13 / 20)))).toBeGreaterThan(0.9);
});
