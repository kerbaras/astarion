import { Keyboard, Mic, PhoneOff } from "lucide-react";
import { useTable } from "../state/context";

/** Call-mode overflow: the rare actions stay out of the thumb row. */
export function Mas() {
  const { state, dispatch, open, back } = useTable();
  return (
    <ul className="menu">
      <li>
        <button type="button" className="menu-row" onClick={() => open({ kind: "escribir" })}>
          <Keyboard size={24} strokeLinecap="square" aria-hidden />
          <span className="label">Escribir</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className="menu-row"
          disabled={state.muted}
          onClick={() => {
            dispatch({ type: "callSpeak", on: true });
            back();
            window.setTimeout(() => dispatch({ type: "send", text: "Esperen, ¿alguien más escucha la cadena?" }), 2400);
          }}
        >
          <Mic size={24} strokeLinecap="square" aria-hidden />
          <span>
            <span className="label">Simular que hablás</span>
            <span className="caption">Prototipo: muestra el estado «Hablás vos»</span>
          </span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className="menu-row is-exit"
          onClick={() => {
            dispatch({ type: "mic", mode: "ptt" });
            back();
          }}
        >
          <PhoneOff size={24} strokeLinecap="square" aria-hidden />
          <span className="label">Salir de llamada</span>
        </button>
      </li>
    </ul>
  );
}
