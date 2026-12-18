import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { callWindowCurrent, callWindowOpen, encodeCallClip, SpeechSegmenter, transcribeCallClip } from "./callAudio";
import type { CallClip, CallWindow } from "./callAudio";
import workletUrl from "./callMic.worklet.js?url&no-inline";
import { micProblem } from "./useVoice";

const MAX_QUEUED_CLIPS = 3;

type Options = {
  transcribe?: (audio: Blob) => Promise<string>;
  allowed: boolean;
  turnWindow: CallWindow;
  blocksMic: () => boolean;
  send: (text: string) => Promise<void>;
};

type Capture = {
  context: AudioContext;
  stream?: MediaStream;
  mic?: AudioWorkletNode;
  segmenter: SpeechSegmenter;
  queue: CallClip[];
  busy: boolean;
  hearing: boolean;
};

export function useCallVoice(options: Options) {
  const latest = useRef(options);
  const active = useRef<Capture | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [mic, setMic] = useState<"muted" | "opening" | "open">("muted");
  const [hearing, setHearing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    const capture = active.current;
    active.current = null;
    if (!capture) return;
    capture.queue.length = 0;
    capture.segmenter.reset();
    capture.mic?.port.close();
    capture.stream?.getTracks().forEach((track) => track.stop());
    void capture.context.close().catch(() => undefined);
  }, []);

  const mute = useCallback(() => {
    close();
    setMic("muted");
    setHearing(false);
    setTranscribing(false);
  }, [close]);

  useLayoutEffect(() => {
    const previous = latest.current.turnWindow;
    const current = options.allowed ? options.turnWindow : undefined;
    latest.current = options;
    const capture = active.current;
    if (capture && !callWindowCurrent(previous, current)) {
      capture.queue = capture.queue.filter((clip) => callWindowCurrent(clip, current));
      if (previous.kind === "aside" && current?.kind === "action") capture.segmenter.discardSpeech();
      else capture.segmenter.reset();
      if (capture.hearing) {
        capture.hearing = false;
        setHearing(false);
      }
    }
  });

  useEffect(() => {
    const onHide = () => { if (document.hidden) mute(); };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      close();
    };
  }, [close, mute]);

  useLayoutEffect(() => {
    if (options.transcribe) return;
    mute();
    setEnabled(false);
  }, [options.transcribe, mute]);

  const drain = async (capture: Capture) => {
    if (capture.busy || !capture.queue.length || latest.current.blocksMic()) return;
    capture.busy = true;
    setTranscribing(true);
    try {
      while (active.current === capture && !latest.current.blocksMic()) {
        const clip = capture.queue.shift();
        const { transcribe, allowed } = latest.current;
        if (!clip || !allowed || !transcribe) break;
        await transcribeCallClip(clip, transcribe,
          () => active.current === capture ? latest.current.turnWindow : undefined,
          async (text) => {
            if (!latest.current.allowed) throw new Error("La mesa ya no puede recibir este mensaje de voz.");
            await latest.current.send(text);
          });
      }
    } catch (cause) {
      if (active.current === capture) {
        setError(cause instanceof Error ? cause.message : "No pudimos enviar tu voz a la mesa.");
        mute();
      }
    } finally {
      if (active.current === capture) {
        capture.busy = false;
        setTranscribing(false);
      }
    }
  };

  const open = async () => {
    if (active.current || !latest.current.transcribe || document.hidden) return;
    setError(null);
    setMic("opening");
    let capture: Capture | undefined;
    try {
      const context = new AudioContext({ sampleRate: 16_000 });
      const current: Capture = { context, segmenter: new SpeechSegmenter(context.sampleRate), queue: [], busy: false, hearing: false };
      capture = current;
      active.current = current;
      const resumed = context.resume();
      const streamRequest = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } })
        .then((stream) => {
          if (active.current === current) current.stream = stream;
          else stream.getTracks().forEach((track) => track.stop());
          return stream;
        });
      const [stream] = await Promise.all([streamRequest, resumed, context.audioWorklet.addModule(workletUrl)]);
      if (active.current !== current) return;
      const mic = current.mic = new AudioWorkletNode(context, "call-mic", { numberOfOutputs: 0, channelCount: 1 });
      mic.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (active.current !== current) return;
        const { allowed, blocksMic, turnWindow } = latest.current;
        if (!allowed || blocksMic() || !callWindowOpen(turnWindow)) current.segmenter.reset();
        else {
          const clip = current.segmenter.push(data);
          if (clip && current.queue.length >= MAX_QUEUED_CLIPS) {
            setError("Hay demasiados mensajes de voz pendientes. Volvé a activar el micrófono para seguir.");
            mute();
            return;
          }
          if (clip) current.queue.push({ ...turnWindow, audio: encodeCallClip(clip, context.sampleRate) });
          void drain(current);
        }
        if (current.hearing !== current.segmenter.speaking) {
          current.hearing = current.segmenter.speaking;
          setHearing(current.hearing);
        }
      };
      context.createMediaStreamSource(stream).connect(mic);
      for (const track of stream.getAudioTracks()) {
        track.addEventListener("ended", () => { if (active.current === current) mute(); }, { once: true });
      }
      setMic("open");
    } catch (cause) {
      if (!capture || active.current === capture) {
        setError(micProblem(cause));
        mute();
      }
    }
  };

  const toggle = () => {
    setError(null);
    setEnabled(!enabled);
    if (enabled) mute();
    else void open();
  };

  return { enabled, mic, hearing, transcribing, error, toggle, toggleMute: mic === "muted" ? open : mute };
}
