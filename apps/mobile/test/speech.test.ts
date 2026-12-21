import { describe, expect, it } from "vitest";
import { heardSpeech } from "../src/voice/speech";

describe("heardSpeech", () => {
  it("sends a held clip with enough voiced meter readings", () => {
    expect(heardSpeech({ heldMs: 3_000, metered: true, voicedMs: 900 })).toBe(true);
  });

  it("drops a tap on the mic however loud it was", () => {
    expect(heardSpeech({ heldMs: 300, metered: true, voicedMs: 300 })).toBe(false);
  });

  it("drops a long hold that never rose above room noise", () => {
    expect(heardSpeech({ heldMs: 5_000, metered: true, voicedMs: 100 })).toBe(false);
  });

  it("trusts the hold length when the recorder reports no metering", () => {
    expect(heardSpeech({ heldMs: 2_000, metered: false, voicedMs: 0 })).toBe(true);
  });
});
