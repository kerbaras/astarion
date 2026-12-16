import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceChannel } from "../sources/source";

function micProblem(cause: unknown): string {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "La voz necesita una conexión segura: abrí la mesa con https:// o desde este mismo equipo.";
  }
  const name = cause instanceof DOMException ? cause.name : "";
  if (name === "NotAllowedError") return "El navegador bloqueó el micrófono. Permitilo en los ajustes del sitio y probá de nuevo.";
  if (name === "NotFoundError") return "No encontramos un micrófono en este dispositivo.";
  return "No pudimos abrir el micrófono. Probá de nuevo.";
}

/** Hold-to-talk: only held speech reaches the DM, so table talk is never captured. */
export function useVoice(voice: VoiceChannel | undefined) {
  const [talking, setTalking] = useState(false);
  const [speakers, setSpeakers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [playback, setPlayback] = useState(true);
  const [dmMuted, setDmMuted] = useState(false);
  const held = useRef(false);
  const opening = useRef<Promise<void> | null>(null);

  useEffect(() => voice?.onSpeakers(setSpeakers), [voice]);
  useEffect(() => voice?.onPlayback(setPlayback), [voice]);
  useEffect(() => voice?.setDmMuted(dmMuted), [voice, dmMuted]);

  const press = useCallback(() => {
    if (!voice || held.current) return;
    held.current = true;
    setError(null);
    setTalking(true);
    opening.current = voice.setMicrophone(true).catch((cause: unknown) => {
      held.current = false;
      setTalking(false);
      setError(micProblem(cause));
    });
  }, [voice]);

  const release = useCallback(async () => {
    if (!voice || !held.current) return;
    held.current = false;
    setTalking(false);
    await opening.current;
    await voice.setMicrophone(false).catch(() => undefined);
  }, [voice]);

  // A backgrounded tab can miss the key or pointer release; never leave the mic open behind it.
  useEffect(() => {
    const onHide = () => document.hidden && void release();
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [release]);

  const unlockAudio = useCallback(() => voice?.startAudio().catch(() => undefined), [voice]);

  return {
    available: Boolean(voice),
    talking,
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
