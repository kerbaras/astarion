import { afterEach, describe, expect, it, vi } from "vitest";
import { callWindowCurrent, encodeCallClip, SpeechSegmenter, transcribeCallClip } from "../src/hooks/callAudio";
import type { CallWindow } from "../src/hooks/callAudio";

const sampleRate = 1000;
const speech = new Float32Array(20).fill(0.1);
const quiet = new Float32Array(20).fill(0.001);

afterEach(() => vi.useRealTimers());

function feed(segmenter: SpeechSegmenter, frame: Float32Array, count: number) {
  const clips: Float32Array[][] = [];
  for (let index = 0; index < count; index++) {
    const clip = segmenter.push(frame);
    if (clip) clips.push(clip);
  }
  return clips;
}

describe("call audio", () => {
  it("does not emit room noise, short spikes or a brief burst below the minimum voiced time", () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    expect(feed(segmenter, quiet, 100)).toEqual([]);
    expect(feed(segmenter, speech, 1)).toEqual([]);
    expect(feed(segmenter, quiet, 10)).toEqual([]);
    expect(feed(segmenter, speech, 6)).toEqual([]);
    expect(segmenter.speaking).toBe(false);
    expect(feed(segmenter, quiet, 50)).toEqual([]);
  });

  it("preserves the onset, waits through a short pause and emits once after a silence gap", () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    feed(segmenter, quiet, 20);
    expect(feed(segmenter, speech, 10)).toEqual([]);
    expect(segmenter.speaking).toBe(true);
    expect(feed(segmenter, quiet, 20)).toEqual([]);
    feed(segmenter, speech, 10);
    expect(feed(segmenter, quiet, 32)).toEqual([]);
    const [clip] = feed(segmenter, quiet, 1);
    expect(clip.slice(0, 5)).toEqual(Array(5).fill(quiet));
    expect(clip[5]).toBe(speech);
    expect(clip.filter((frame) => frame === speech)).toHaveLength(20);
    expect(segmenter.speaking).toBe(false);
    expect(feed(segmenter, quiet, 100)).toEqual([]);
  });

  it("splits continuous speech at the maximum clip length", () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    expect(feed(segmenter, speech, 599)).toEqual([]);
    expect(feed(segmenter, speech, 1).map((clip) => clip.length)).toEqual([600]);
    feed(segmenter, speech, 10);
    expect(feed(segmenter, quiet, 33).map((clip) => clip.length)).toEqual([43]);
  });

  it("discards partial clips on reset so mute or narration cannot leak audio", () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    feed(segmenter, speech, 10);
    segmenter.reset();
    expect(segmenter.speaking).toBe(false);
    expect(feed(segmenter, quiet, 100)).toEqual([]);
    feed(segmenter, speech, 10);
    expect(feed(segmenter, quiet, 33)).toHaveLength(1);
  });

  it("encodes mono 16-bit PCM as a WAV clip accepted by the transcription route", async () => {
    const clip = encodeCallClip([Float32Array.of(-1, 0, 1)], 16_000);
    const wav = new DataView(await clip.arrayBuffer());
    expect(clip.type).toBe("audio/wav");
    expect(wav.getUint32(0)).toBe(0x52494646);
    expect(wav.getUint32(4, true)).toBe(42);
    expect(wav.getUint16(22, true)).toBe(1);
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getUint16(34, true)).toBe(16);
    expect(wav.getUint32(40, true)).toBe(6);
    expect([44, 46, 48].map((offset) => wav.getInt16(offset, true))).toEqual([-32767, 0, 32767]);
  });

  it.each(["new turn", "elapsed deadline", "unchanged turn"] as const)(
    "handles a delayed transcript: %s",
    async (change) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      let turn = 8;
      const audio = new Blob();
      let finish!: (text: string) => void;
      const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
      const send = vi.fn(async () => {});
      const window = { kind: "action", turn, deadline: 2_000 } as const;
      const pending = transcribeCallClip({ audio, ...window }, transcribe, () => ({ ...window, turn }), send);
      expect(transcribe).toHaveBeenCalledWith(audio);
      if (change === "new turn") turn++;
      if (change === "elapsed deadline") vi.setSystemTime(2_000);
      finish("Ataco.");
      await pending;
      if (change === "unchanged turn") expect(send).toHaveBeenCalledExactlyOnceWith("Ataco.");
      else expect(send).not.toHaveBeenCalled();
    },
  );

  it("does not spend on a queued clip from a previous timed turn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const transcribe = vi.fn(async () => "Ataco.");
    const send = vi.fn(async () => {});
    const window = { kind: "action", turn: 8, deadline: 2_000 } as const;
    await transcribeCallClip({ audio: new Blob(), ...window }, transcribe, () => ({ ...window, turn: 9 }), send);
    expect(transcribe).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the opening words and delivers the full free-flow utterance across turn advances", async () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    const opening = new Float32Array(20).fill(0.2);
    const window = { kind: "free-flow", turn: 8, deadline: null } as const;
    feed(segmenter, opening, 10);
    let turn = 9;
    if (!callWindowCurrent(window, { ...window, turn })) segmenter.reset();
    feed(segmenter, speech, 10);
    const [clip] = feed(segmenter, quiet, 33);
    expect(clip.slice(0, 20)).toEqual([...Array(10).fill(opening), ...Array(10).fill(speech)]);

    const audio = encodeCallClip(clip, sampleRate);
    let finish!: (text: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const submit = vi.fn(async (_text: string, _turn: number) => {});
    const pending = transcribeCallClip({ audio, ...window, turn }, transcribe, () => ({ ...window, turn }), (text) => submit(text, turn));
    expect(transcribe).toHaveBeenCalledWith(audio);
    turn = 10;
    finish("Me acerco y saludo.");
    await pending;
    expect(submit).toHaveBeenCalledExactlyOnceWith("Me acerco y saludo.", 10);
  });

  it.each(["action", "aside"] as const)("sends a pending combat aside only if the seat can still make asides (%s)", async (kind) => {
    const aside = { kind: "aside", turn: 8, deadline: null } as const;
    let current: CallWindow = aside;
    const audio = new Blob();
    let finish!: (text: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const send = vi.fn(async () => {});
    const pending = transcribeCallClip({ audio, ...aside }, transcribe, () => current, send);
    expect(transcribe).toHaveBeenCalledWith(audio);
    current = { kind, turn: 9, deadline: null };
    finish("Cuidado.");
    await pending;
    if (kind === "action") expect(send).not.toHaveBeenCalled();
    else expect(send).toHaveBeenCalledExactlyOnceWith("Cuidado.");
  });

  it("drops the rest of a discarded combat aside until the player starts a new utterance", () => {
    const segmenter = new SpeechSegmenter(sampleRate);
    feed(segmenter, speech, 10);
    segmenter.discardSpeech();
    expect(feed(segmenter, speech, 10)).toEqual([]);
    expect(feed(segmenter, quiet, 33)).toEqual([]);
    feed(segmenter, speech, 10);
    expect(feed(segmenter, quiet, 33)).toHaveLength(1);
  });

  it.each([["action", "free-flow"], ["free-flow", "action"]] as const)(
    "never emits a sentence tail when the window switches from %s to %s",
    (before, after) => {
      const segmenter = new SpeechSegmenter(sampleRate);
      feed(segmenter, speech, 10);
      expect(segmenter.speaking).toBe(true);
      const keep = callWindowCurrent({ kind: before, turn: 8, deadline: null }, { kind: after, turn: 9, deadline: null });
      expect(keep).toBe(false);
      if (!keep) segmenter.discardSpeech();
      expect(feed(segmenter, speech, 10)).toEqual([]);
      expect(feed(segmenter, quiet, 33)).toEqual([]);
      feed(segmenter, speech, 10);
      expect(feed(segmenter, quiet, 33)).toHaveLength(1);
    },
  );
});
