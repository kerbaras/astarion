import { useEffect, useRef, useState } from "react";
import type { TableSource } from "../sources/source";
import type { FeedEntry } from "../state/table";

function play(context: AudioContext, buffer: AudioBuffer, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return resolve();
    const clip = context.createBufferSource();
    const abort = () => {
      clip.stop();
      finish();
    };
    const finish = () => {
      signal.removeEventListener("abort", abort);
      clip.disconnect();
      resolve();
    };
    clip.buffer = buffer;
    clip.connect(context.destination);
    clip.onended = finish;
    try { clip.start(); }
    catch (error) { clip.disconnect(); reject(error); return; }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function useNarrationAudio(source: TableSource, feed: readonly FeedEntry[]) {
  const context = useRef<AudioContext | null>(null);
  const session = useRef<AbortController | null>(null);
  const through = useRef<number | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [nextRevision, advance] = useState(0);
  const ready = feed.flatMap((entry) => entry.kind === "narration" && entry.audio ? [entry.audio] : []);
  const latest = ready.at(-1);
  const next = ready.find(({ cursor }) => cursor > (through.current ?? 0));

  useEffect(() => () => {
    session.current?.abort();
    void context.current?.close();
    context.current = null;
    session.current = null;
    through.current = null;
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
      let pending = load(0);
      for (let index = 0; index < next.segments && !signal.aborted; index++) {
        try {
          const bytes = await pending;
          if (signal.aborted) break;
          if (index + 1 < next.segments) pending = load(index + 1);
          if (!bytes) { failed = true; continue; }
          const buffer = await audio.decodeAudioData(bytes);
          if (signal.aborted) break;
          setSpeaking(true);
          await play(audio, buffer, signal);
        } catch {
          if (signal.aborted) return;
          failed = true;
        } finally {
          if (!signal.aborted) setSpeaking(false);
        }
      }
      if (!signal.aborted) {
        through.current = next.cursor;
        setUnavailable(failed);
        advance((revision) => revision + 1);
      }
    })();
  }, [enabled, next, nextRevision, source]);

  const toggle = async () => {
    if (session.current) {
      session.current.abort();
      session.current = null;
      through.current = latest?.cursor ?? through.current;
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
      through.current = Math.max(through.current ?? 0, latest.cursor - 1);
      setUnavailable(false);
      setEnabled(true);
    } catch {
      if (!current.signal.aborted) {
        session.current = null;
        setUnavailable(true);
      }
    }
  };

  return { available: Boolean(source.narrationAudio && latest), enabled, speaking, unavailable, toggle };
}
