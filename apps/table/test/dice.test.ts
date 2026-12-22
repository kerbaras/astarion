import { describe, expect, it, vi } from "vitest";
import { cryptoRandom, rollCheck, rollDice } from "../src/dice/dice.ts";
import { GravityFilter, requestMotion, ShakeDetector } from "../src/dice/shake.ts";

describe("rollDice", () => {
  it("adds the modifier to every die", () => {
    const faces = [19, 0];
    const roll = rollDice(20, 2, 3, () => faces.shift()!);
    expect(roll).toEqual({ sides: 20, rolls: [20, 1], modifier: 3, total: 24 });
  });

  it("rolls two d20 for Ventaja and adds the modifier to the kept die", () => {
    const faces = [3, 15];
    expect(rollCheck(20, "ventaja", 2, () => faces.shift()!)).toEqual({ sides: 20, rolls: [4, 16], modifier: 2, total: 18, mode: "ventaja" });
    const low = [3, 15];
    expect(rollCheck(20, "desventaja", 2, () => low.shift()!).total).toBe(6);
  });

  it("rejects impossible dice", () => {
    expect(() => rollDice(1)).toThrow(RangeError);
    expect(() => rollDice(20, 0)).toThrow(RangeError);
  });

  it("draws every face of a d20 uniformly enough", () => {
    const counts = new Array(20).fill(0);
    for (let i = 0; i < 20_000; i++) counts[cryptoRandom(20)]++;
    for (const count of counts) expect(count).toBeGreaterThan(800);
  });
});

describe("ShakeDetector", () => {
  it("fires on three alternating jolts inside the window", () => {
    const detector = new ShakeDetector();
    expect(detector.sample(18, 0, 0, 0)).toBe(false);
    expect(detector.sample(-17, 0, 0, 150)).toBe(false);
    expect(detector.sample(19, 0, 0, 300)).toBe(true);
  });

  it("ignores walking-strength motion and same-direction bumps", () => {
    const detector = new ShakeDetector();
    for (let at = 0; at < 2000; at += 100) expect(detector.sample(at % 200 ? 6 : -6, 3, 2, at)).toBe(false);
    expect(detector.sample(20, 0, 0, 2100)).toBe(false);
    expect(detector.sample(20, 0, 0, 2200)).toBe(false);
    expect(detector.sample(20, 0, 0, 2300)).toBe(false);
  });

  it("waits out the cooldown before firing again", () => {
    const detector = new ShakeDetector({ cooldownMs: 1000 });
    [18, -18, 18].forEach((x, i) => detector.sample(x, 0, 0, i * 100));
    expect([18, -18, 18].map((x, i) => detector.sample(x, 0, 0, 400 + i * 100))).toEqual([false, false, false]);
    expect([18, -18, 18].map((x, i) => detector.sample(x, 0, 0, 1300 + i * 100))).toEqual([false, false, true]);
  });
});

it("requests motion permission on the DeviceMotionEvent constructor", async () => {
  const motion = {
    async requestPermission() {
      if (this !== motion) throw new TypeError("Illegal invocation");
      return "granted";
    },
  };
  vi.stubGlobal("window", { isSecureContext: true, DeviceMotionEvent: motion });
  vi.stubGlobal("DeviceMotionEvent", motion);
  try {
    await expect(requestMotion()).resolves.toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("GravityFilter", () => {
  it("reads a phone at rest as still and a jolt as motion", () => {
    const filter = new GravityFilter();
    let still: number[] = [];
    for (let i = 0; i < 40; i++) still = filter.sample(0, 9.81, 0);
    for (const axis of still) expect(Math.abs(axis)).toBeLessThan(0.01);
    const [x] = filter.sample(20, 9.81, 0);
    expect(x).toBeGreaterThan(14);
  });

  it("lets a shake through to the detector with gravity on an axis", () => {
    const filter = new GravityFilter();
    const detector = new ShakeDetector();
    for (let i = 0; i < 20; i++) filter.sample(0, 9.81, 0);
    const shook = [25, -25, 25].some((x, i) => detector.sample(...filter.sample(x, 9.81, 0), 1000 + i * 100));
    expect(shook).toBe(true);
  });
});
