import { useCallback, useEffect, useState } from "react";
import type { VoiceChannel } from "../sources/source";

export function useVoice(voice: VoiceChannel | undefined) {
  const [micOn, setMicOn] = useState(false);
  const [speakers, setSpeakers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => voice?.onSpeakers(setSpeakers), [voice]);

  const toggle = useCallback(async () => {
    if (!voice) return;
    try {
      await voice.setMicrophone(!micOn);
      setMicOn(!micOn);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo abrir el micrófono");
    }
  }, [voice, micOn]);

  return { available: Boolean(voice), micOn, speakers, error, toggle };
}
