import { useCallback, useEffect, useRef, useState } from "react";
import { LISTENING_HEARTBEAT_MS } from "../sources/source";
import type { TableSource } from "../sources/source";
import type { FeedEntry } from "../state/table";
import { narrationGain } from "./narrationLoudness";

type AudioCue = NonNullable<Extract<FeedEntry, { kind: "narration" }>["audio"]>;
const MIC_ECHO_TAIL_MS = 250;
/** Speech brought to the narration target sits around -22 dBFS RMS; this window maps quiet breath to 0 and stressed words to 1. */
const LEVEL_FLOOR_DB = -48;
const LEVEL_RANGE_DB = 36;

/** The clip on the speaker: which passage and segment, and when it started on the audio clock. */
type Playing = { cue: AudioCue; segment: number; started: number; duration: number };

/** Where the voice is in a passage: the clip it is reading and how far through that clip, 0 to 1. Past the last clip once read. */
export type VoicePosition = { segment: number; clip: number };

/** RMS loudness of the samples on a 0 to 1 scale. */
export function voiceLevel(samples: Float32Array) {
  if (!samples.length) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const db = 10 * Math.log10(sum / samples.length || 1e-12);
  return Math.min(1, Math.max(0, (db - LEVEL_FLOOR_DB) / LEVEL_RANGE_DB));
}

export class NarrationQueue {
  #cursor?: number;
  #segment = 0;

  start(cursor: number) {
    this.#cursor ??= cursor;
  }

  next(cues: readonly AudioCue[]) {
    const cursor = this.#cursor;
    return cursor === undefined ? undefined : cues.find((cue) => cue.cursor >= cursor);
  }

  segment({ cursor }: AudioCue) {
    return cursor === this.#cursor ? this.#segment : 0;
  }

  /** Where this queue is in a passage between clips: past it once behind it, at its start ahead of it, undefined before it starts. */
  played(cue: AudioCue): VoicePosition | undefined {
    if (this.#cursor === undefined) return undefined;
    return { segment: cue.cursor < this.#cursor ? cue.segments : this.segment(cue), clip: 0 };
  }

  complete({ cursor, segments }: AudioCue, index: number) {
    this.#cursor = index + 1 === segments ? cursor + 1 : cursor;
    this.#segment = index + 1 === segments ? 0 : index + 1;
  }
}

function play(context: AudioContext, output: AudioNode, buffer: AudioBuffer, delivery: string | undefined, signal: AbortSignal, onStart: () => void) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return resolve();
    const clip = context.createBufferSource();
    const level = context.createGain();
    const abort = () => {
      clip.stop();
      finish();
    };
    const finish = () => {
      signal.removeEventListener("abort", abort);
      clip.disconnect();
      level.disconnect();
      resolve();
    };
    clip.buffer = buffer;
    level.gain.value = narrationGain(buffer, delivery);
    clip.connect(level).connect(output);
    clip.onended = finish;
    try { clip.start(); }
    catch (error) { clip.disconnect(); level.disconnect(); reject(error); return; }
    onStart();
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function useNarrationAudio(source: TableSource, feed: readonly FeedEntry[]) {
  const context = useRef<AudioContext | null>(null);
  const meter = useRef<{ analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null>(null);
  const playing = useRef<Playing | null>(null);
  const session = useRef<AbortController | null>(null);
  const queue = useRef(new NarrationQueue());
  const blockMicUntil = useRef(0);
  const blocksMic = useCallback(() => performance.now() < blockMicUntil.current, []);
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [nextRevision, advance] = useState(0);
  const ready = feed.flatMap((entry) => entry.kind === "narration" && entry.audio ? [entry.audio] : []);
  const latest = ready.at(-1);
  const next = queue.current.next(ready);

  useEffect(() => () => {
    session.current?.abort();
    void context.current?.close();
    context.current = null;
    meter.current = null;
    playing.current = null;
    session.current = null;
    queue.current = new NarrationQueue();
    blockMicUntil.current = 0;
  }, [source]);

  useEffect(() => {
    const current = session.current;
    const audio = context.current;
    const output = meter.current?.analyser;
    if (!enabled || !next || !current || !audio || !output || !source.narrationAudio) return;
    const { signal } = current;
    const read = source.narrationAudio.bind(source);
    void (async () => {
      let failed = false;
      const load = (index: number) => read(next.cursor, index, signal).catch(() => null);
      const first = queue.current.segment(next);
      let pending = load(first);
      for (let index = first; index < next.segments && !signal.aborted; index++) {
        try {
          const clip = await pending;
          if (signal.aborted) break;
          if (index + 1 < next.segments) pending = load(index + 1);
          if (!clip) { failed = true; continue; }
          const buffer = await audio.decodeAudioData(clip.audio);
          if (signal.aborted) break;
          blockMicUntil.current = Infinity;
          setSpeaking(true);
          await play(audio, output, buffer, clip.delivery, signal, () => {
            playing.current = { cue: next, segment: index, started: audio.currentTime, duration: buffer.duration };
          });
        } catch {
          if (signal.aborted) return;
          failed = true;
        } finally {
          playing.current = null;
          if (!signal.aborted) {
            queue.current.complete(next, index);
            if (blockMicUntil.current === Infinity) blockMicUntil.current = performance.now() + MIC_ECHO_TAIL_MS;
            setSpeaking(false);
          }
        }
      }
      if (!signal.aborted) {
        setUnavailable(failed);
        advance((revision) => revision + 1);
      }
    })();
  }, [enabled, next, nextRevision, source]);

  const toggle = async () => {
    if (session.current) {
      session.current.abort();
      session.current = null;
      playing.current = null;
      if (blockMicUntil.current === Infinity) blockMicUntil.current = performance.now() + MIC_ECHO_TAIL_MS;
      setEnabled(false);
      setSpeaking(false);
      setUnavailable(false);
      return;
    }
    if (!latest || !source.narrationAudio) return;
    const current = new AbortController();
    session.current = current;
    try {
      const audio = context.current ??= new AudioContext();
      if (!meter.current) {
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        analyser.connect(audio.destination);
        meter.current = { analyser, samples: new Float32Array(analyser.fftSize) };
      }
      await audio.resume();
      if (current.signal.aborted) return;
      queue.current.start(latest.cursor);
      setUnavailable(false);
      setEnabled(true);
    } catch {
      if (!current.signal.aborted) {
        session.current = null;
        setUnavailable(true);
      }
    }
  };

  const listening = !enabled ? "off" : next ? "playing" : "heard";
  useEffect(() => {
    if (!source.listening) return;
    const report = source.listening.bind(source, listening);
    report();
    if (listening !== "playing") return;
    const heartbeat = setInterval(report, LISTENING_HEARTBEAT_MS);
    return () => clearInterval(heartbeat);
  }, [source, listening]);

  /** How loud Ciro's voice is right now, 0 to 1, or null while no clip plays. */
  const level = useCallback(() => {
    const current = meter.current;
    if (!playing.current || !current) return null;
    current.analyser.getFloatTimeDomainData(current.samples);
    return voiceLevel(current.samples);
  }, []);

  /** Where the voice is in the passage at this cursor, or null when the voice will not read it. */
  const playhead = useCallback((cue: AudioCue): VoicePosition | null => {
    if (!session.current) return null;
    const now = playing.current;
    if (now?.cue.cursor === cue.cursor) {
      const elapsed = (context.current?.currentTime ?? now.started) - now.started;
      return { segment: now.segment, clip: now.duration > 0 ? Math.min(1, Math.max(0, elapsed / now.duration)) : 1 };
    }
    return queue.current.played(cue) ?? null;
  }, []);

  /** The passage the voice is reading or about to read, so the caption can show it rather than a later line. */
  const reading = enabled ? next ?? null : null;

  return { available: Boolean(source.narrationAudio && latest), enabled, speaking, unavailable, toggle, blocksMic, level, playhead, reading };
}
