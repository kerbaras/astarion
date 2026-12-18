import { useCallback, useEffect, useRef, useState } from "react";
import { LISTENING_HEARTBEAT_MS } from "../sources/source";
import type { TableSource } from "../sources/source";
import type { FeedEntry } from "../state/table";
import { narrationGain } from "./narrationLoudness";

type AudioCue = NonNullable<Extract<FeedEntry, { kind: "narration" }>["audio"]>;
const MIC_ECHO_TAIL_MS = 250;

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

  complete({ cursor, segments }: AudioCue, index: number) {
    this.#cursor = index + 1 === segments ? cursor + 1 : cursor;
    this.#segment = index + 1 === segments ? 0 : index + 1;
  }
}

function play(context: AudioContext, buffer: AudioBuffer, delivery: string | undefined, signal: AbortSignal) {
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
    clip.connect(level).connect(context.destination);
    clip.onended = finish;
    try { clip.start(); }
    catch (error) { clip.disconnect(); level.disconnect(); reject(error); return; }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function useNarrationAudio(source: TableSource, feed: readonly FeedEntry[]) {
  const context = useRef<AudioContext | null>(null);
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
    session.current = null;
    queue.current = new NarrationQueue();
    blockMicUntil.current = 0;
  }, [source]);

  useEffect(() => {
    const current = session.current;
    const audio = context.current;
    if (!enabled || !next || !current || !audio || !source.narrationAudio) return;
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
          await play(audio, buffer, clip.delivery, signal);
        } catch {
          if (signal.aborted) return;
          failed = true;
        } finally {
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

  return { available: Boolean(source.narrationAudio && latest), enabled, speaking, unavailable, toggle, blocksMic };
}
