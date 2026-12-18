import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceChannel } from "../sources/source";
import { SpeechDetector } from "./callAudio";

const CLIP_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];
const MIN_CLIP_MS = 400;
const METER_RATE = 16_000;
const NOT_HEARD = "No te escuchamos. Probá de nuevo más cerca del micrófono.";

export function micProblem(cause: unknown): string {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "La voz necesita una conexión segura: abrí la mesa con https:// o desde este mismo equipo.";
  }
  const name = cause instanceof DOMException ? cause.name : "";
  if (name === "NotAllowedError") return "El navegador bloqueó el micrófono. Permitilo en los ajustes del sitio y probá de nuevo.";
  if (name === "NotFoundError") return "No encontramos un micrófono en este dispositivo.";
  return "No pudimos abrir el micrófono. Probá de nuevo.";
}

export type Clip = { recorder: MediaRecorder; chunks: Blob[]; startedAt: number };

/** Records one held clip in memory; nothing leaves the device until the player lets go. */
export async function startClip(): Promise<Clip> {
  if (typeof MediaRecorder === "undefined") throw new Error("MediaRecorder unavailable");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mimeType = CLIP_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const clip: Clip = { recorder, chunks: [], startedAt: performance.now() };
  recorder.ondataavailable = (event) => event.data.size && clip.chunks.push(event.data);
  recorder.start();
  return clip;
}

async function stopClip({ recorder, chunks, startedAt }: Clip) {
  const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
  recorder.stop();
  await stopped;
  recorder.stream.getTracks().forEach((track) => track.stop());
  return { audio: new Blob(chunks, { type: recorder.mimeType }), duration: performance.now() - startedAt };
}

/** Whether any channel of the clip has speech; a clip the browser cannot decode is left to speech-to-text. */
async function heardSpeech(audio: Blob) {
  let decoded: AudioBuffer;
  try {
    decoded = await new OfflineAudioContext(1, 1, METER_RATE).decodeAudioData(await audio.arrayBuffer());
  } catch {
    return true;
  }
  const frame = Math.round(decoded.sampleRate * 0.02);
  return Array.from({ length: decoded.numberOfChannels }, (_, index) => {
    const samples = decoded.getChannelData(index);
    const speech = new SpeechDetector(decoded.sampleRate);
    for (let at = 0; at < samples.length; at += frame) speech.push(samples.subarray(at, at + frame));
    return speech.heard;
  }).some(Boolean);
}

/**
 * Stops a released hold and transcribes it; the text to send, or what to tell the player when there is none. A hold
 * with no speech never reaches speech-to-text, which turns silence into invented lines.
 */
export async function finishClip(
  clip: Clip,
  transcribe: (audio: Blob) => Promise<string>,
  onTranscribing: () => void,
): Promise<{ text: string } | { problem: string }> {
  const { audio, duration } = await stopClip(clip);
  if (duration < MIN_CLIP_MS || !audio.size) return { problem: "Mantené apretado el micrófono mientras hablás." };
  if (!(await heardSpeech(audio))) return { problem: NOT_HEARD };
  onTranscribing();
  const text = (await transcribe(audio)).trim();
  return text ? { text } : { problem: NOT_HEARD };
}

/**
 * Hold-to-talk: only held speech reaches the DM, so table talk is never captured. A live voice channel carries the
 * speech itself; otherwise a source that can transcribe turns each held clip into text, returned on release.
 */
export function useVoice(voice: VoiceChannel | undefined, transcribe?: (audio: Blob) => Promise<string>) {
  const [talking, setTalking] = useState(false);
  const [settling, setSettling] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speakers, setSpeakers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [playback, setPlayback] = useState(true);
  const [dmMuted, setDmMuted] = useState(false);
  const held = useRef(false);
  const opening = useRef<Promise<void> | null>(null);
  const clip = useRef<Clip | null>(null);
  const dictating = !voice && Boolean(transcribe);

  useEffect(() => voice?.onSpeakers(setSpeakers), [voice]);
  useEffect(() => voice?.onPlayback(setPlayback), [voice]);
  useEffect(() => voice?.setDmMuted(dmMuted), [voice, dmMuted]);

  const press = useCallback(() => {
    if ((!voice && !transcribe) || held.current || settling || transcribing) return;
    held.current = true;
    setError(null);
    setTalking(true);
    const open = voice ? voice.setMicrophone(true) : startClip().then((started) => { clip.current = started; });
    opening.current = open.catch((cause: unknown) => {
      held.current = false;
      setTalking(false);
      setError(micProblem(cause));
    });
  }, [voice, transcribe, settling, transcribing]);

  /** Ends the hold; a discarded clip (canceled gesture, hidden tab) is dropped instead of transcribed. */
  const release = useCallback(async (discard = false): Promise<string | undefined> => {
    if (!held.current) return;
    held.current = false;
    setTalking(false);
    if (!voice) setSettling(true);
    await opening.current;
    if (voice) {
      await voice.setMicrophone(false).catch(() => undefined);
      return;
    }
    const recorded = clip.current;
    clip.current = null;
    try {
      if (!recorded) return;
      if (discard || !transcribe) {
        await stopClip(recorded);
        return;
      }
      const heard = await finishClip(recorded, transcribe, () => setTranscribing(true));
      if ("problem" in heard) setError(heard.problem);
      else return heard.text;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No pudimos pasar tu voz a texto. Probá de nuevo o escribilo.");
    } finally {
      setSettling(false);
      setTranscribing(false);
    }
  }, [voice, transcribe]);

  // A backgrounded tab can miss the key or pointer release; never leave the mic open behind it.
  useEffect(() => {
    const onHide = () => document.hidden && void release(true);
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [release]);

  const unlockAudio = useCallback(() => voice?.startAudio().catch(() => undefined), [voice]);

  return {
    available: Boolean(voice) || dictating,
    dictating,
    talking,
    settling,
    transcribing,
    speakers,
    error,
    clearError: useCallback(() => setError(null), []),
    press,
    release,
    playback,
    unlockAudio,
    dmMuted,
    toggleDm: useCallback(() => setDmMuted((muted) => !muted), []),
  };
}

export type Voice = ReturnType<typeof useVoice>;
