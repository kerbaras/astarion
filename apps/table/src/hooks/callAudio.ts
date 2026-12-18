const SPEECH_RMS = 0.018;
const LEAD_IN_MS = 160;
const ONSET_MS = 60;
const MIN_VOICED_MS = 180;
const END_SILENCE_MS = 650;
const MAX_CLIP_MS = 12_000;

export type CallWindow = { turn: number; deadline: number | null };
export type CallClip = CallWindow & { audio: Blob };

export function callWindowOpen({ deadline }: CallWindow) {
  return deadline === null || Date.now() < deadline;
}

export function callWindowCurrent(window: CallWindow, turn: number | undefined) {
  return turn !== undefined && (window.deadline === null || (turn === window.turn && callWindowOpen(window)));
}

export async function transcribeCallClip(
  clip: CallClip,
  transcribe: (audio: Blob) => Promise<string>,
  currentTurn: () => number | undefined,
  send: (text: string) => Promise<void>,
) {
  const current = () => callWindowCurrent(clip, currentTurn());
  if (!current()) return;
  const text = (await transcribe(clip.audio)).trim();
  if (text && current()) await send(text);
}

export class SpeechSegmenter {
  #lead: Float32Array[] = [];
  #leadSamples = 0;
  #clip: Float32Array[] | null = null;
  #samples = 0;
  #voiced = 0;
  #quiet = 0;

  constructor(readonly sampleRate: number) {}

  get speaking() {
    return this.#clip !== null && this.#ms(this.#voiced) >= MIN_VOICED_MS;
  }

  #ms(samples: number) {
    return samples / this.sampleRate * 1000;
  }

  reset() {
    this.#lead = [];
    this.#clip = null;
    this.#leadSamples = this.#samples = this.#voiced = this.#quiet = 0;
  }

  push(frame: Float32Array): Float32Array[] | undefined {
    const loud = frame.reduce((sum, sample) => sum + sample * sample, 0) >= frame.length * SPEECH_RMS ** 2;
    if (!this.#clip) {
      this.#lead.push(frame);
      this.#leadSamples += frame.length;
      while (this.#ms(this.#leadSamples - this.#lead[0].length) >= LEAD_IN_MS) {
        this.#leadSamples -= this.#lead.shift()!.length;
      }
      this.#voiced = loud ? this.#voiced + frame.length : 0;
      if (this.#ms(this.#voiced) >= ONSET_MS) {
        this.#clip = this.#lead;
        this.#samples = this.#leadSamples;
        this.#lead = [];
        this.#leadSamples = 0;
      }
      return;
    }
    this.#clip.push(frame);
    this.#samples += frame.length;
    this.#voiced += loud ? frame.length : 0;
    this.#quiet = loud ? 0 : this.#quiet + frame.length;
    if (this.#ms(this.#quiet) < END_SILENCE_MS && this.#ms(this.#samples) < MAX_CLIP_MS) return;
    const clip = this.speaking ? this.#clip : undefined;
    this.reset();
    return clip;
  }
}

export function encodeCallClip(frames: readonly Float32Array[], sampleRate: number): Blob {
  const bytes = frames.reduce((sum, frame) => sum + frame.length * 2, 0);
  const buffer = new ArrayBuffer(44 + bytes);
  const header = new DataView(buffer);
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, 36 + bytes, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, bytes, true);
  let offset = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      header.setInt16(offset, Math.round(Math.min(1, Math.max(-1, sample)) * 32767), true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}
