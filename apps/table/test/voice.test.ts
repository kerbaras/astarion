import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishClip, startClip } from "../src/hooks/useVoice";

const sampleRate = 16_000;
const frameLength = sampleRate / 50;
const invented = "¿Puedo investigar la biblioteca?";

/** What the mic picked up during the hold, per channel; the fake decoder returns it for the recorded clip. */
let channels: number[][] = [];
let decodable = true;
let now = 0;

class FakeRecorder extends EventTarget {
  static isTypeSupported = (type: string) => type.startsWith("audio/webm");
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  constructor(readonly stream: MediaStream, options?: { mimeType?: string }) {
    super();
    this.mimeType = options?.mimeType ?? "audio/webm";
  }
  start() {}
  stop() {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(4096)], { type: this.mimeType }) });
    this.dispatchEvent(new Event("stop"));
  }
}

class FakeOfflineAudioContext {
  constructor(_channels: number, _length: number, readonly sampleRate: number) {}
  async decodeAudioData() {
    if (!decodable) throw new DOMException("Unable to decode audio data", "EncodingError");
    return {
      sampleRate: this.sampleRate,
      numberOfChannels: channels.length,
      getChannelData: (index: number) => Float32Array.from(channels[index]),
    };
  }
}

/** What the mic hears while the button is held: 20 ms frames at `level` (peak amplitude, 0 for digital silence). */
function hear(ms: number, level: number, ...others: number[]) {
  for (let elapsed = 0; elapsed < ms; elapsed += 20) {
    [level, ...others].forEach((peak, channel) => {
      for (let index = 0; index < frameLength; index++) {
        (channels[channel] ??= []).push(peak * Math.sin(index / 6) * (0.6 + 0.4 * Math.random()));
      }
    });
    now += 20;
  }
}

/** Holds push-to-talk through `sounds`, lets go, and reports whether the clip reached speech-to-text. */
async function hold(...sounds: [ms: number, ...levels: number[]][]) {
  const transcribe = vi.fn(async () => invented);
  const clip = await startClip();
  sounds.forEach(([ms, ...levels]) => hear(ms, ...(levels as [number])));
  const result = await finishClip(clip, transcribe, () => undefined);
  return { uploaded: transcribe.mock.calls.length > 0, result };
}

beforeEach(() => {
  channels = [];
  decodable = true;
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const track = { stop: () => undefined };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("push-to-talk", () => {
  it.each([
    ["digital silence", [[3_000, 0]]],
    ["a quiet room (-50 dBFS hiss)", [[3_000, 0.005]]],
    ["a breath under the speech level", [[2_000, 0.02]]],
    ["a tap on the mic between silences", [[1_000, 0], [40, 0.3], [1_000, 0]]],
  ] as [string, [number, number][]][])("never sends a hold with no speech to speech-to-text: %s", async (_, sounds) => {
    const { uploaded, result } = await hold(...sounds);
    expect(uploaded).toBe(false);
    expect(result).toEqual({ problem: "No te escuchamos. Probá de nuevo más cerca del micrófono." });
  });

  it.each([
    ["a one-word answer (\"Sí\", 300 ms)", [[300, 0], [300, 0.15], [400, 0]]],
    ["a soft-spoken line", [[200, 0], [1_500, 0.05], [300, 0]]],
  ] as [string, [number, number][]][])("still transcribes real speech: %s", async (_, sounds) => {
    const { uploaded, result } = await hold(...sounds);
    expect(uploaded).toBe(true);
    expect(result).toEqual({ text: invented });
  });

  it("hears speech on either channel of a stereo mic", async () => {
    const { uploaded } = await hold([300, 0, 0], [800, 0, 0.15], [300, 0, 0]);
    expect(uploaded).toBe(true);
  });

  it("leaves a clip the browser cannot decode to speech-to-text", async () => {
    decodable = false;
    const { uploaded } = await hold([1_000, 0]);
    expect(uploaded).toBe(true);
  });

  it("still asks for a longer hold before checking for speech", async () => {
    const { uploaded, result } = await hold([200, 0.15]);
    expect(uploaded).toBe(false);
    expect(result).toEqual({ problem: "Mantené apretado el micrófono mientras hablás." });
  });
});
