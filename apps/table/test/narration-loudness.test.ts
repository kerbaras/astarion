import { expect, it } from "vitest";
import { integratedLoudness, NARRATION_TARGET_LUFS, narrationGain, WHISPER_TARGET_LUFS } from "../src/hooks/narrationLoudness";

const RATE = 48_000;
const sine = (amplitude: number, seconds = 2, hz = 1_000) =>
  Float32Array.from({ length: RATE * seconds }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / RATE));
const clip = (...channels: Float32Array<ArrayBuffer>[]) => ({ numberOfChannels: channels.length, sampleRate: RATE, getChannelData: (i: number) => channels[i] });
const db = (gain: number) => 20 * Math.log10(gain);

it("measures the BS.1770 reference tone", () => {
  // A full-scale 1 kHz sine reads -3.01 LUFS on one channel and 0 LUFS on two.
  expect(integratedLoudness([sine(1)], RATE)).toBeCloseTo(-3.01, 1);
  expect(integratedLoudness([sine(1), sine(1)], RATE)).toBeCloseTo(0, 1);
  expect(integratedLoudness([sine(1)], 44_100)).toBeCloseTo(-3.01, 0);
});

it("gates out silence so pauses between sentences don't lower the reading", () => {
  const speech = sine(0.1);
  const paused = new Float32Array(speech.length * 2);
  paused.set(speech);
  // Averaging the pause in would read 3 LU low; only the blocks straddling its edge still count.
  expect(integratedLoudness([paused], RATE)).toBeCloseTo(integratedLoudness([speech], RATE), 0);
});

it("brings quiet and loud voices to the same level", () => {
  const quiet = sine(10 ** (-27 / 20));
  const loud = sine(0.9);
  for (const samples of [quiet, loud]) {
    const gain = narrationGain(clip(samples));
    expect(integratedLoudness([samples.map((sample) => sample * gain)], RATE)).toBeCloseTo(NARRATION_TARGET_LUFS, 1);
  }
  expect(db(narrationGain(clip(quiet)))).toBeCloseTo(10, 0);
  expect(db(narrationGain(clip(loud)))).toBeCloseTo(-16, 0);
});

it("keeps a whispered clip under the narration instead of raising it to the same level", () => {
  const whisper = sine(10 ** (-27 / 20));
  const gain = narrationGain(clip(whisper), "whispers");
  expect(integratedLoudness([whisper.map((sample) => sample * gain)], RATE)).toBeCloseTo(WHISPER_TARGET_LUFS, 1);
  expect(WHISPER_TARGET_LUFS).toBeLessThan(NARRATION_TARGET_LUFS);
  expect(narrationGain(clip(whisper), "laughs")).toBe(narrationGain(clip(whisper)));
});

it("never boosts a peak past -1 dBFS", () => {
  const samples = sine(0.01);
  samples[RATE] = 0.8;
  expect(db(narrationGain(clip(samples)) * 0.8)).toBeCloseTo(-1, 3);
});

it("leaves silent and empty clips untouched", () => {
  expect(narrationGain(clip(new Float32Array(RATE)))).toBe(1);
  expect(narrationGain(clip(new Float32Array(0)))).toBe(1);
  expect(narrationGain(clip(sine(0.2, 0.25)))).toBeLessThan(1);
});
