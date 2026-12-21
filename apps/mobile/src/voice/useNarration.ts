import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import type { AudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { NarrationQueue } from "@astarion/table/narration-audio";
import type { VoicePosition } from "@astarion/table/narration-audio";
import { LISTENING_HEARTBEAT_MS } from "@astarion/table/sources/source";
import type { NarrationClip, TableSource } from "@astarion/table/sources/source";
import type { FeedEntry } from "@astarion/table/state";

type AudioCue = NonNullable<Extract<FeedEntry, { kind: "narration" }>["audio"]>;
/** A clip that has not loaded this long after it was handed to the player is skipped rather than holding the queue. */
const CLIP_LOAD_TIMEOUT_MS = 10_000;

/** Writes a clip to the cache, since the native player reads a file rather than bytes. */
async function cacheClip(clip: NarrationClip, cue: AudioCue, segment: number) {
  const file = new File(Paths.cache, `narration-${cue.cursor}-${segment}.mp3`);
  if (file.exists) file.delete();
  file.create();
  await file.write(new Uint8Array(clip.audio));
  return file;
}

/** Plays one file to its end, resolving early when the signal aborts. */
function play(player: AudioPlayer, uri: string, signal: AbortSignal, onStart: () => void, onHold: (held: boolean) => void) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return resolve();
    let started = false;
    const stalled = setTimeout(() => finish(new Error("La voz de Ciro no cargó.")), CLIP_LOAD_TIMEOUT_MS);
    const finish = (error?: Error) => {
      clearTimeout(stalled);
      subscription.remove();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      player.pause();
      finish();
    };
    const subscription = player.addListener("playbackStatusUpdate", (status) => {
      if (status.error) return finish(new Error(status.error));
      // A loaded clip waiting for the phone to give the audio back (after a call) plays then rather than being skipped.
      if (status.playbackState === "ready") clearTimeout(stalled);
      if (!started && status.playing) {
        started = true;
        onStart();
      }
      if (status.didJustFinish) return finish();
      // Android pauses a clip itself when headphones are unplugged, and around a call or a trip to the background.
      if (started) onHold(!status.playing && status.playbackState === "ready");
    });
    signal.addEventListener("abort", abort, { once: true });
    player.replace({ uri });
    player.play();
  });
}

/**
 * Ciro's voice on a phone: the same queue as the web table, played clip by clip through the native player.
 * It reads every passage from the one that was latest when the voice was switched on, and reports to the
 * host whether this seat is listening so the table waits for the voice like it does on the web.
 */
export function useNarration(source: TableSource, feed: readonly FeedEntry[]) {
  const player = useRef<AudioPlayer | null>(null);
  const playing = useRef<{ cue: AudioCue; segment: number } | null>(null);
  const session = useRef<AbortController | null>(null);
  const [queue, setQueue] = useState(() => ({ source, cues: new NarrationQueue() }));
  if (queue.source !== source) setQueue({ source, cues: new NarrationQueue() });
  const cues = queue.cues;
  const [enabled, setEnabled] = useState(false);
  const [nextRevision, advance] = useState(0);
  const [held, setHeld] = useState<number | null>(null);
  const skip = useRef<AbortController | null>(null);
  const ready = feed.flatMap((entry) => entry.kind === "narration" && entry.audio ? [entry.audio] : []);
  const latest = ready.at(-1);
  const next = cues.next(ready);

  useEffect(() => () => {
    session.current?.abort();
    player.current?.remove();
    player.current = null;
    playing.current = null;
    session.current = null;
  }, [source]);

  useEffect(() => {
    const current = session.current;
    const output = player.current;
    if (!enabled || !next || !current || !output || !source.narrationAudio) return;
    const { signal } = current;
    const read = source.narrationAudio.bind(source);
    void (async () => {
      const load = (index: number) => read(next.cursor, index, signal).catch(() => null);
      const first = cues.segment(next);
      let pending = load(first);
      const skipped = new AbortController();
      const stopped = () => skipped.abort();
      signal.addEventListener("abort", stopped, { once: true });
      skip.current = skipped;
      for (let index = first; index < next.segments && !skipped.signal.aborted; index++) {
        let file: File | null = null;
        try {
          const clip = await pending;
          if (skipped.signal.aborted) break;
          if (index + 1 < next.segments) pending = load(index + 1);
          if (!clip) continue;
          file = await cacheClip(clip, next, index);
          if (skipped.signal.aborted) break;
          await play(output, file.uri, skipped.signal, () => { playing.current = { cue: next, segment: index }; },
            (paused) => setHeld(paused ? next.cursor : null));
        } catch {
          if (signal.aborted) return;
        } finally {
          playing.current = null;
          setHeld(null);
          if (file?.exists) file.delete();
          // A passage left paused by the phone when a newer one arrives is not read on: the voice moves to the next one.
          if (!signal.aborted) cues.complete(next, skipped.signal.aborted ? next.segments - 1 : index);
        }
      }
      signal.removeEventListener("abort", stopped);
      if (skip.current === skipped) skip.current = null;
      if (!signal.aborted) advance((revision) => revision + 1);
    })();
  }, [enabled, next, nextRevision, source, cues]);

  // Leaving the app pauses the clip too, before the app reports it is in the background; expo-audio resumes that one on return.
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => subscription.remove();
  }, []);
  const newest = latest?.cursor;
  useEffect(() => {
    if (foreground && held !== null && newest !== undefined && newest > held) skip.current?.abort();
  }, [held, newest, foreground]);

  const stop = useCallback(() => {
    session.current?.abort();
    session.current = null;
    playing.current = null;
    setEnabled(false);
  }, []);

  /** Switches the voice on from the latest passage; calling it again while it is on does nothing. */
  const start = useCallback(async () => {
    if (session.current || !latest || !source.narrationAudio) return;
    const current = new AbortController();
    session.current = current;
    try {
      await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: "duckOthers", shouldPlayInBackground: false });
      if (current.signal.aborted) return;
      player.current ??= createAudioPlayer(null, { updateInterval: 100 });
      cues.start(latest.cursor);
      setEnabled(true);
    } catch {
      if (!current.signal.aborted) session.current = null;
    }
  }, [latest, source, cues]);

  const listening = !enabled ? "off" : next && held === null ? "playing" : "heard";
  useEffect(() => {
    if (!source.listening) return;
    const report = source.listening.bind(source, listening);
    report();
    if (listening !== "playing") return;
    const heartbeat = setInterval(report, LISTENING_HEARTBEAT_MS);
    return () => clearInterval(heartbeat);
  }, [source, listening]);

  /** Where the voice is in the passage at this cursor, or null when the voice will not read it. */
  const playhead = useCallback((cue: AudioCue): VoicePosition | null => {
    if (!session.current) return null;
    const now = playing.current;
    const clip = player.current;
    if (now?.cue.cursor === cue.cursor && clip) {
      return { segment: now.segment, clip: clip.duration > 0 ? Math.min(1, Math.max(0, clip.currentTime / clip.duration)) : 1 };
    }
    return cues.played(cue) ?? null;
  }, [cues]);

  /** The passage the voice is reading or about to read, so the subtitles show it rather than a later line. */
  const reading = enabled ? next ?? null : null;

  return { available: Boolean(source.narrationAudio && latest), enabled, start, stop, playhead, reading };
}
