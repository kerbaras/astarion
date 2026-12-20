import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Composer as Field, Icon } from "../design/astarion";

type Props = {
  name: string;
  text: string;
  onText: (text: string) => void;
  /** Why writing is closed, shown in place of the prompt; null when open. */
  closed: string | null;
  onFocus: (focused: boolean) => void;
  onSend: (text: string) => Promise<void>;
  /** Out of character: a private question whose answer only this seat sees. */
  offroll: boolean;
  /** Switches the mode; absent when the table has no private answers. */
  onOffroll?: (offroll: boolean) => void;
  prompt?: string;
  reportFailure?: boolean;
  focusKey?: number;
};

const MAX_TEXT = 1000;

/** Where a player types what their character does. The switch says who is speaking; Enter sends. */
export function Composer({ name, text, onText, closed, onFocus, onSend, offroll, onOffroll, prompt, reportFailure = true, focusKey }: Props) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusKey === undefined) return;
    const element = field.current;
    if (!element || element.disabled) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, [focusKey, offroll]);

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

  const note = tooLong ? `Tu mensaje supera los ${MAX_TEXT} caracteres: recortalo y envialo.`
    : failed ? "No se pudo enviar. Revisá la conexión y probá de nuevo." : null;

  return (
    <form className="composer" onSubmit={submit}>
      {note && (
        <p className="composer-note" role="alert" onClick={() => { setFailed(false); setTooLong(false); }}>
          <Icon name="alert" size={16} />{note}
        </p>
      )}
      <Field
        character={name}
        mode={offroll ? "offroll" : "character"}
        onToggleMode={() => onOffroll?.(!offroll)}
        modeDisabled={!onOffroll}
        value={text}
        onChange={(event) => onText(event.target.value)}
        onFocus={() => onFocus(true)}
        onBlur={() => onFocus(false)}
        placeholder={closed ?? prompt ?? (offroll ? "Preguntá fuera de personaje" : undefined)}
        inputLabel={offroll ? "Tu consulta: solo vos ves la respuesta" : `Lo que dice o hace ${name}`}
        inputRef={field}
        maxLength={MAX_TEXT}
        disabled={Boolean(closed)}
        sendType="submit"
        sendDisabled={Boolean(closed) || sending || !text.trim()}
        sendLabel={sending ? "Enviando" : offroll ? "Enviar consulta" : "Enviar"}
      />
    </form>
  );
}
