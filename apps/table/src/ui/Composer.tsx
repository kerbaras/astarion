import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { Icon } from "../design/Icon";

type Props = {
  name: string;
  text: string;
  onText: (text: string) => void;
  /** Why writing is closed, shown in place of the prompt; null when open. */
  closed: string | null;
  onFocus: (focused: boolean) => void;
  onSend: (text: string) => Promise<void>;
  query?: boolean;
  prompt?: string;
  reportFailure?: boolean;
};

const MAX_TEXT = 1000;

/** Escribir: the typed way to act, for when talking is not an option. Enter sends, Shift+Enter breaks the line. */
export function Composer({ name, text, onText, closed, onFocus, onSend, query, prompt, reportFailure = true }: Props) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    const element = field.current;
    if (!element || element.disabled) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, [query]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const action = text.trim();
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

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) void submit(event);
  };

  const notice = tooLong ? `Tu mensaje supera los ${MAX_TEXT} caracteres: recortalo y envialo.`
    : failed ? "No se pudo enviar. Revisá la conexión y probá de nuevo." : null;

  return (
    <form className="escribir" onSubmit={submit}>
      <label htmlFor={id} className="a-label">
        {closed ?? (query ? "Tu consulta: solo vos ves la respuesta" : `Lo que dice o hace ${name}`)}
      </label>
      <textarea
        ref={field}
        id={id}
        className="a-field field-area"
        rows={4}
        value={text}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => onFocus(true)}
        onBlur={() => onFocus(false)}
        placeholder={closed ?? prompt ?? (query ? "¿Cuántos PM me quedan?" : "Me acerco despacio a la puerta…")}
        aria-label={query ? "Tu consulta" : "Tu acción"}
        maxLength={MAX_TEXT}
        enterKeyHint="send"
        disabled={Boolean(closed)}
      />
      {notice && <p className="a-note" role="alert" onClick={() => { setFailed(false); setTooLong(false); }}>{notice}</p>}
      <button type="submit" className="a-btn a-btn--primary a-btn--block" disabled={Boolean(closed) || sending || !text.trim()}>
        <Icon name="send" size="sm" />
        {sending ? "Enviando…" : query ? "Enviar consulta" : "Enviar"}
      </button>
    </form>
  );
}
