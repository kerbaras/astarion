const SPEECH_RMS = 0.018;
const LEAD_IN_MS = 160;
const ONSET_MS = 60;
const MIN_VOICED_MS = 180;
const END_SILENCE_MS = 650;
const MAX_CLIP_MS = 12_000;

export type CallWindow = { kind: "free-flow" | "aside" | "action"; turn: number; deadline: number | null };
export type CallClip = CallWindow & { audio: Blob };

export function callWindowOpen({ deadline }: CallWindow) {
  return deadline === null || Date.now() < deadline;
}

export function callWindowCurrent(captured: CallWindow, current: CallWindow | undefined) {
  return current !== undefined && captured.kind === current.kind && callWindowOpen(current) &&
    (captured.kind !== "action" || (captured.turn === current.turn && callWindowOpen(captured)));
}

export async function transcribeCallClip(
  clip: CallClip,
  transcribe: (audio: Blob) => Promise<string>,
  currentWindow: () => CallWindow | undefined,
  send: (text: string) => Promise<void>,
) {
  const current = () => callWindowCurrent(clip, currentWindow());
  if (!current()) return;
  const text = (await transcribe(clip.audio)).trim();
  if (text && current()) await send(text);
}

function loud(frame: Float32Array) {
  return frame.reduce((sum, sample) => sum + sample * sample, 0) >= frame.length * SPEECH_RMS ** 2;
}

/** Whether a held push-to-talk clip had speech, by the same measure call mode uses to start a clip. */
export class SpeechDetector {
  #run = 0;
  #voiced = 0;
  #onset = false;

  constructor(readonly sampleRate: number) {}

  get heard() {
    return this.#onset && this.#voiced / this.sampleRate * 1000 >= MIN_VOICED_MS;
  }

  push(frame: Float32Array) {
    if (!loud(frame)) {
      this.#run = 0;
      return;
    }
    this.#run += frame.length;
    this.#voiced += frame.length;
    if (this.#run / this.sampleRate * 1000 >= ONSET_MS) this.#onset = true;
  }
}

export class SpeechSegmenter {
  #lead: Float32Array[] = [];
  #leadSamples = 0;
  #clip: Float32Array[] | null = null;
  #samples = 0;
  #voiced = 0;
  #quiet = 0;
  #discarding = false;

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
    this.#discarding = false;
  }

  discardSpeech() {
    const discarding = this.#discarding || this.#clip !== null || this.#voiced > 0;
    const quiet = this.#quiet;
    this.reset();
    this.#discarding = discarding;
    this.#quiet = quiet;
  }

  push(frame: Float32Array): Float32Array[] | undefined {
    const voiced = loud(frame);
    if (this.#discarding) {
      this.#quiet = voiced ? 0 : this.#quiet + frame.length;
      if (this.#ms(this.#quiet) >= END_SILENCE_MS) this.reset();
      return;
    }
    if (!this.#clip) {
      this.#lead.push(frame);
      this.#leadSamples += frame.length;
      while (this.#ms(this.#leadSamples - this.#lead[0].length) >= LEAD_IN_MS) {
        this.#leadSamples -= this.#lead.shift()!.length;
      }
      this.#voiced = voiced ? this.#voiced + frame.length : 0;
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
    this.#voiced += voiced ? frame.length : 0;
    this.#quiet = voiced ? 0 : this.#quiet + frame.length;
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
