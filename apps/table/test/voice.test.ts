import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishClip, startClip } from "../src/hooks/useVoice";

const sampleRate = 48_000;
const frameLength = sampleRate / 50;
const invented = "¿Puedo investigar la biblioteca?";

const mics: { port: { onmessage: ((event: { data: Float32Array }) => void) | null } }[] = [];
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

class FakeAudioContext {
  readonly sampleRate = sampleRate;
  readonly audioWorklet = { addModule: async () => undefined };
  resume = async () => undefined;
  close = async () => undefined;
  createMediaStreamSource() {
    return { connect: () => undefined };
  }
}

class FakeWorkletNode {
  readonly port = { onmessage: null, close: () => undefined };
  constructor() {
    mics.push(this);
  }
}

/** What the mic hears while the button is held: 20 ms frames at `level` (peak amplitude, 0 for digital silence). */
function hear(ms: number, level: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 20) {
    const frame = Float32Array.from({ length: frameLength }, (_, index) => level * Math.sin(index / 6) * (0.6 + 0.4 * Math.random()));
    mics.forEach((mic) => mic.port.onmessage?.({ data: frame }));
    now += 20;
  }
}

/** Holds push-to-talk through `sounds`, lets go, and reports whether the clip reached speech-to-text. */
async function hold(...sounds: [ms: number, level: number][]) {
  const transcribe = vi.fn(async () => invented);
  const clip = await startClip();
  sounds.forEach(([ms, level]) => hear(ms, level));
  const result = await finishClip(clip, transcribe, () => undefined);
  return { uploaded: transcribe.mock.calls.length > 0, result };
}

beforeEach(() => {
  mics.length = 0;
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const track = { stop: () => undefined };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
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

  it("still asks for a longer hold before checking for speech", async () => {
    const { uploaded, result } = await hold([200, 0.15]);
    expect(uploaded).toBe(false);
    expect(result).toEqual({ problem: "Mantené apretado el micrófono mientras hablás." });
  });
});
