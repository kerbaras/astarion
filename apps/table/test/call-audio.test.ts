import { describe, expect, it } from "vitest";
import { encodeCallClip, SpeechSegmenter } from "../src/hooks/callAudio";

const sampleRate = 1000;
const speech = new Float32Array(20).fill(0.1);
const quiet = new Float32Array(20).fill(0.001);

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
});
