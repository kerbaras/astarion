import { useCallback, useEffect, useRef, useState } from "react";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { File } from "expo-file-system";
import { heardSpeech, SPEECH_DB } from "./speech";

const CLIP = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, isMeteringEnabled: true };
const CLIP_TYPE = "audio/mp4";
const METER_MS = 100;
const NOT_HEARD = "No te escuchamos. Probá de nuevo más cerca del micrófono.";
const NO_MIC = "Astarion no tiene permiso para usar el micrófono. Activalo en los ajustes del teléfono y probá de nuevo.";

type Hold = { opening: Promise<boolean>; metered: boolean; voiced: number; started: number };

/**
 * The held clip as a Blob the hosted source can upload, typed so the host knows how to read it. Expo's fetch
 * cannot read `file://` URIs, so the native XHR loads the recording into a React Native Blob.
 */
async function clipBlob(uri: string) {
  const blob = await new Promise<Blob>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.responseType = "blob";
    request.onload = () => resolve(request.response as Blob);
    request.onerror = () => reject(new Error("No pudimos leer tu grabación."));
    request.open("GET", uri);
    request.send();
  });
  return new Blob([blob], { type: CLIP_TYPE });
}

/**
 * Hold-to-talk on a phone: only held speech is recorded, nothing leaves the device until the player lets go,
 * and a clip with no speech in it is never sent. Release returns the words to send as the player's action.
 */
export function useDictation(transcribe?: (audio: Blob) => Promise<string>) {
  const recorder = useAudioRecorder(CLIP);
  const hold = useRef<Hold | null>(null);
  const [talking, setTalking] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!talking) return;
    const meter = setInterval(() => {
      const current = hold.current;
      const status = recorder.getStatus();
      if (!current || !status.isRecording) return;
      setElapsed(Math.floor(status.durationMillis / 1000));
      if (status.metering === undefined) return;
      current.metered = true;
      if (status.metering >= SPEECH_DB) current.voiced += METER_MS;
    }, METER_MS);
    return () => clearInterval(meter);
  }, [talking, recorder]);

  const press = useCallback(() => {
    if (!transcribe || hold.current || transcribing) return;
    setError(null);
    setElapsed(0);
    setTalking(true);
    const current: Hold = { opening: Promise.resolve(false), metered: false, voiced: 0, started: Date.now() };
    hold.current = current;
    current.opening = (async () => {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) throw new Error(NO_MIC);
      // The permission prompt can outlast the hold; a hold released meanwhile records nothing.
      if (hold.current !== current) return false;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      if (hold.current !== current) {
        // A prepared recorder refuses the next prepare until it is stopped.
        await recorder.stop().catch(() => undefined);
        return false;
      }
      recorder.record();
      return true;
    })().catch((cause: unknown) => {
      if (hold.current === current) hold.current = null;
      setTalking(false);
      setError(cause instanceof Error && cause.message === NO_MIC ? NO_MIC : "No pudimos abrir el micrófono. Probá de nuevo.");
      return false;
    });
  }, [transcribe, transcribing, recorder]);

  /** Ends the hold: the words heard, or null when nothing should be sent (a discarded or silent clip, or an error). */
  const release = useCallback(async (discard = false): Promise<string | null> => {
    const current = hold.current;
    if (!current) return null;
    hold.current = null;
    setTalking(false);
    if (!(await current.opening)) return null;
    const { durationMillis } = recorder.getStatus();
    await recorder.stop().catch(() => undefined);
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    const uri = recorder.uri;
    if (!uri) return null;
    const file = new File(uri);
    try {
      if (discard || !transcribe) return null;
      const heldMs = Math.max(durationMillis, Date.now() - current.started);
      if (!heardSpeech({ heldMs, metered: current.metered, voicedMs: current.voiced })) {
        setError(NOT_HEARD);
        return null;
      }
      setTranscribing(true);
      const text = (await transcribe(await clipBlob(uri))).trim();
      if (!text) setError(NOT_HEARD);
      return text || null;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No pudimos pasar tu voz a texto. Probá de nuevo o escribilo.");
      return null;
    } finally {
      setTranscribing(false);
      if (file.exists) file.delete();
    }
  }, [recorder, transcribe]);

  return {
    available: Boolean(transcribe),
    talking,
    transcribing,
    elapsed,
    error,
    clearError: useCallback(() => setError(null), []),
    press,
    release,
  };
}
