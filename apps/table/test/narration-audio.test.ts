import { expect, it } from "vitest";
import { NarrationQueue } from "../src/hooks/useNarrationAudio";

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
