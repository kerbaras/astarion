import { Mic, MicOff, SendHorizontal } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import type { useVoice } from "../hooks/useVoice";

type Props = {
  name: string;
  text: string;
  onText: (text: string) => void;
  voice: ReturnType<typeof useVoice>;
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
};

export function Composer({ name, text, onText, voice, disabled, onSend }: Props) {
  const [sending, setSending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const action = text.trim();
    if (!action || sending) return;
    setSending(true);
    try {
      await onSend(action);
      onText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <form className="composer" onSubmit={submit}>
      <button
        type="button"
        className={`mic${voice.micOn ? " on" : ""}`}
        onClick={voice.toggle}
        disabled={!voice.available || disabled}
        aria-pressed={voice.micOn}
        aria-label={voice.available ? (voice.micOn ? "Silenciar micrófono" : "Hablar") : "La voz llega con la sala LiveKit"}
        title={voice.error ?? undefined}
      >
        {voice.micOn ? <Mic size={20} /> : <MicOff size={20} />}
      </button>
      <input
        value={text}
        onChange={(event) => onText(event.target.value)}
        placeholder={`¿Qué hace ${name}?`}
        aria-label="Tu acción"
        maxLength={1000}
        enterKeyHint="send"
        disabled={disabled}
      />
      <button type="submit" className="send" disabled={disabled || sending || !text.trim()} aria-label="Enviar acción">
        <SendHorizontal size={19} />
      </button>
    </form>
  );
}
