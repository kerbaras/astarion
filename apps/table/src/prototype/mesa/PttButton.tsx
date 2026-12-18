import { Mic, MicOff } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { useTable } from "../state/context";
import { isMyTurn } from "../state/table";

const CANCEL_PX = 72;

/**
 * Push to talk, simulated: holding records nothing and asks for no permission.
 * Pointer: hold, slide left to cancel, release to send. Keyboard: hold Space or Enter.
 */
export function PttButton() {
  const { state, dispatch } = useTable();
  const origin = useRef<number | null>(null);
  const blocked = state.reconnecting;
  const callout = state.mode === "combate" && !isMyTurn(state);
  const held = state.ptt === "recording" || state.ptt === "cancelling";

  const label = blocked
    ? "Sin conexión"
    : state.ptt === "recording"
      ? "Soltá para enviar"
      : state.ptt === "cancelling"
        ? "Soltá para cancelar"
        : state.ptt === "transcribing"
          ? "Pasando a texto…"
          : callout
            ? "Aviso rápido"
            : "Mantené para hablar";

  const start = () => !blocked && state.ptt === "ready" && dispatch({ type: "pttStart" });
  const release = () => dispatch({ type: "pttRelease" });

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    origin.current = event.clientX;
    start();
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (origin.current === null || !held) return;
    dispatch({ type: "pttCancelling", on: origin.current - event.clientX > CANCEL_PX });
  };
  const onPointerUp = () => {
    origin.current = null;
    release();
  };
  const onPointerCancel = () => {
    origin.current = null;
    if (!held) return;
    dispatch({ type: "pttCancelling", on: true });
    release();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      start();
    }
    if (event.key === "Escape" && held) {
      event.preventDefault();
      dispatch({ type: "pttCancelling", on: true });
      release();
    }
  };
  const onKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      release();
    }
  };

  return (
    <div className="ptt-wrap">
      <button
        type="button"
        className={`ptt is-${state.ptt}${callout ? " is-callout" : ""}`}
        disabled={blocked || state.ptt === "transcribing"}
        aria-label={label}
        aria-pressed={held}
        aria-describedby="ptt-hint"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onContextMenu={(event) => event.preventDefault()}
      >
        {blocked ? <MicOff size={28} strokeLinecap="square" /> : <Mic size={28} strokeLinecap="square" />}
      </button>
      <span className="ptt-label label" aria-hidden>
        {label}
      </span>
      <span id="ptt-hint" className="visually-hidden">
        Prototipo: no se usa el micrófono. Mantené Espacio para hablar, Escape cancela.
      </span>
    </div>
  );
}

export function MuteButton() {
  const { state, dispatch } = useTable();
  return (
    <div className="ptt-wrap">
      <button
        type="button"
        className={`ptt is-call${state.muted ? " is-muted" : ""}${state.callSpeaking ? " is-recording" : ""}`}
        aria-pressed={state.muted}
        aria-label={state.muted ? "Micrófono silenciado. Activar" : "Micrófono abierto. Silenciar"}
        onClick={() => dispatch({ type: "mute" })}
      >
        {state.muted ? <MicOff size={28} strokeLinecap="square" /> : <Mic size={28} strokeLinecap="square" />}
      </button>
      <span className="ptt-label label" aria-hidden>
        {state.muted ? "Silenciado" : "Mesa abierta"}
      </span>
    </div>
  );
}
