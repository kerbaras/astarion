import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { useTable } from "../state/context";
import { isMyTurn, type TableState } from "../state/table";
import { Icon, type IconName } from "../ui/Icon";

const CANCEL_PX = 72;
/** Shorter than this is a tap, not a hold: nothing is sent and the dock says how to talk. */
const SHORT_PRESS_MS = 300;
const HINT_MS = 1200;

type Face = { variant?: string; icon: IconName; label: string; tone?: "now" | "narrator"; disabled?: boolean };

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function pttFace(state: TableState, elapsed: number, remaining: number | null, hint: boolean): Face {
  if (state.reconnecting) return { variant: "blocked", icon: "mic-off", label: "Sin conexión", disabled: true };
  if (state.micDenied) return { variant: "blocked", icon: "mic-off", label: "Sin micrófono · escribí" };
  if (state.ptt === "recording") return { variant: "recording", icon: "mic", label: `Te escucha Ciro · ${clock(elapsed)}`, tone: "now" };
  if (state.ptt === "cancelling") return { variant: "busy", icon: "close", label: "Soltá para cancelar" };
  if (state.ptt === "transcribing") return { variant: "busy", icon: "mic", label: "Pasando tu voz a texto…", disabled: true };
  if (state.sending) return { variant: "sent", icon: "check", label: "Enviado" };
  if (state.narration === "thinking") return { variant: "blocked", icon: "mic", label: "Esperá a Ciro", disabled: true };
  if (hint) return { icon: "mic", label: "Mantené apretado" };
  if (state.mode === "combate" && !isMyTurn(state)) return { variant: "aside", icon: "hand", label: "Aviso rápido" };
  if (isMyTurn(state)) return { icon: "mic", label: remaining === null ? "Te toca" : `Te toca · ${clock(remaining)}`, tone: "now" };
  return { icon: "mic", label: "Mantené para hablar" };
}

function callFace(state: TableState): Face {
  if (state.reconnecting) return { variant: "blocked", icon: "mic-off", label: "Sin conexión", disabled: true };
  if (state.muted) return { variant: "muted", icon: "mic-off", label: "Silenciado" };
  if (state.callSpeaking) return { variant: "live", icon: "mic", label: "Te escucha Ciro", tone: "now" };
  if (state.narration === "speaking" || state.narration === "thinking") return { variant: "ciro", icon: "voice", label: "Ciro tiene la palabra", tone: "narrator" };
  if (state.sending) return { variant: "sent", icon: "check", label: "Enviado" };
  return { variant: "live", icon: "mic", label: "Llamada abierta" };
}

type Props = { elapsed: number; remaining: number | null };

/**
 * The 72px talk control and its one-line label. Simulated: holding records nothing and
 * asks for no permission. Hold to talk, slide left to cancel, release to send; on a
 * keyboard hold Space or Enter. In a call it mutes and unmutes.
 */
export function Talk({ elapsed, remaining }: Props) {
  const { state, dispatch, open } = useTable();
  const origin = useRef<number | null>(null);
  const pressedAt = useRef(0);
  const [hint, setHint] = useState(false);
  const call = state.mic === "llamada";
  const held = state.ptt === "recording" || state.ptt === "cancelling";
  const face = call ? callFace(state) : pttFace(state, elapsed, remaining, hint);

  useEffect(() => {
    if (!hint) return;
    const timer = window.setTimeout(() => setHint(false), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [hint]);

  const start = () => {
    if (face.disabled || state.micDenied || state.ptt !== "ready") return;
    pressedAt.current = performance.now();
    setHint(false);
    dispatch({ type: "pttStart" });
  };
  const cancel = () => {
    dispatch({ type: "pttCancelling", on: true });
    dispatch({ type: "pttRelease" });
  };
  const release = () => {
    if (!held) return;
    if (state.ptt === "recording" && performance.now() - pressedAt.current < SHORT_PRESS_MS) {
      cancel();
      setHint(true);
      return;
    }
    dispatch({ type: "pttRelease" });
  };

  const gestures = call
    ? { onClick: () => dispatch({ type: "mute" }) }
    : {
        onClick: (event: React.MouseEvent<HTMLButtonElement>) => state.micDenied && open({ kind: "escribir" }, event.currentTarget),
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          origin.current = event.clientX;
          start();
        },
        onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
          if (origin.current === null || !held) return;
          dispatch({ type: "pttCancelling", on: origin.current - event.clientX > CANCEL_PX });
        },
        onPointerUp: () => {
          origin.current = null;
          release();
        },
        onPointerCancel: () => {
          origin.current = null;
          if (held) cancel();
        },
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          if ((event.key === " " || event.key === "Enter") && !event.repeat) {
            event.preventDefault();
            if (state.micDenied) open({ kind: "escribir" }, event.currentTarget);
            else start();
          }
          if (event.key === "Escape" && held) {
            event.preventDefault();
            cancel();
          }
        },
        onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            release();
          }
        },
        onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
      };

  return (
    <div className="a-dock__talk">
      <div className="a-dock__well">
        <button
          type="button"
          className={`a-talk${face.variant ? ` a-talk--${face.variant}` : ""}`}
          disabled={face.disabled}
          aria-label={call ? "Silenciar micrófono" : face.label}
          aria-pressed={call ? state.muted : held}
          aria-describedby={call ? undefined : "talk-hint"}
          {...gestures}
        >
          <Icon name={face.icon} size="lg" />
        </button>
      </div>
      <span className={`a-dock__label dock-label${face.tone ? ` a-dock__label--${face.tone}` : ""}`} aria-hidden={!call}>
        {face.label}
      </span>
      <span className="a-dock__label dock-probe" data-probe aria-hidden>
        {face.label}
      </span>
      {call ? null : (
        <span id="talk-hint" className="visually-hidden">
          Prototipo: no se usa el micrófono. Mantené Espacio para hablar, Escape cancela.
        </span>
      )}
    </div>
  );
}
