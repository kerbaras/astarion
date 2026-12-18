import { Mic, SendHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { Voice } from "../hooks/useVoice";

type Props = {
  name: string;
  text: string;
  onText: (text: string) => void;
  voice: Voice;
  callMode: boolean;
  /** Why the composer is closed, shown in place of the prompt; null when open. */
  closed: string | null;
  /** Changes when something else filled the draft and wants the player to keep typing. */
  focusToken: number;
  onFocus: (focused: boolean) => void;
  onSend: (text: string) => Promise<void>;
  query?: boolean;
  prompt?: string;
  reportFailure?: boolean;
};

const MAX_HEIGHT_PX = 120;
const MAX_TEXT = 1000;

export function Composer({ name, text, onText, voice, callMode, closed, focusToken, onFocus, onSend, query, prompt, reportFailure = true }: Props) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(text);

  useLayoutEffect(() => {
    latest.current = text;
  }, [text]);

  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);

  useEffect(() => {
    if (!focusToken) return;
    const element = field.current!;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [focusToken]);

  const submit = async (event?: FormEvent, action = text.trim()) => {
    event?.preventDefault();
    if (!action || sending || closed) return;
    setTooLong(action.length > MAX_TEXT);
    if (action.length > MAX_TEXT) return;
    setSending(true);
    setFailed(false);
    try {
      await onSend(action);
    } catch {
      setFailed(reportFailure);
    } finally {
      setSending(false);
    }
  };

  // A transcribed clip joins whatever is typed by the time it returns and goes out exactly like a typed message.
  const releaseMic = async () => {
    const heard = await voice.release();
    if (!heard) return;
    const spoken = [latest.current.trim(), heard].filter(Boolean).join(" ");
    onText(spoken);
    await submit(undefined, spoken);
  };
  const cancelMic = () => void voice.release(true);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) void submit(event);
  };

  const notice = voice.error ?? (tooLong ? `Tu mensaje supera los ${MAX_TEXT} caracteres: recortalo y envialo.`
    : failed ? "No se pudo enviar. Revisá la conexión y probá de nuevo." : null);

  return (
    <form className="composer" onSubmit={submit}>
      {notice && (
        <p className="composer-notice" role="alert" onClick={() => (voice.error ? voice.clearError() : (setFailed(false), setTooLong(false)))}>
          {notice}
        </p>
      )}
      <div className="composer-row">
        {voice.available && !callMode && (
          <button
            type="button"
            className={`mic${voice.talking ? " on" : ""}${voice.transcribing ? " busy" : ""}`}
            disabled={Boolean(closed) || voice.settling || voice.transcribing || sending}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              voice.press();
            }}
            onPointerUp={releaseMic}
            onPointerCancel={cancelMic}
            onKeyDown={(event) => {
              if ((event.key === " " || event.key === "Enter") && !event.repeat) {
                event.preventDefault();
                voice.press();
              }
            }}
            onKeyUp={(event) => (event.key === " " || event.key === "Enter") && void releaseMic()}
            onBlur={cancelMic}
            onContextMenu={(event) => event.preventDefault()}
            aria-pressed={voice.talking}
            aria-label="Mantené apretado para hablarle al DM"
          >
            <Mic size={20} />
          </button>
        )}
        <textarea
          ref={field}
          rows={1}
          value={text}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => onFocus(true)}
          onBlur={() => onFocus(false)}
          placeholder={closed ?? (voice.transcribing ? "Pasando tu voz a texto…" : voice.talking ? "Te escucha el DM…" : prompt
            ?? (query ? "Consultá tu ficha o las reglas…" : `Contá qué hace ${name}`))}
          aria-label={query ? "Tu consulta" : "Tu acción"}
          maxLength={MAX_TEXT}
          enterKeyHint="send"
          disabled={Boolean(closed)}
        />
        <button type="submit" className="send" disabled={Boolean(closed) || sending || !text.trim()} aria-label={query ? "Enviar consulta" : "Enviar acción"}>
          <SendHorizontal size={19} />
        </button>
      </div>
    </form>
  );
}
