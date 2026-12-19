import type { ReactNode } from "react";
import { useTable } from "../state/context";
import { type TableState, canSpeakInCall } from "../state/table";
import { Icon, type IconName } from "../../design/Icon";

function callSpeakNote(state: TableState) {
  if (canSpeakInCall(state)) return "Prototipo: Ciro te escucha una frase en la llamada";
  if (state.narration === "thinking" || state.narration === "speaking") return "Ahora no: Ciro tiene la palabra";
  return "Ahora no: el micrófono está silenciado o bloqueado";
}

function MenuRow({ icon, title, note, disabled, onClick, href }: { icon: IconName; title: string; note?: string; disabled?: boolean; onClick?: (event: React.MouseEvent<HTMLElement>) => void; href?: string }) {
  const body: ReactNode = (
    <>
      <Icon name={icon} />
      <span className="a-row__text">
        <span className="a-row__title">{title}</span>
        {note ? <span className="a-row__note">{note}</span> : null}
      </span>
    </>
  );
  return (
    <li>
      {href ? (
        <a className="a-row row-button" href={href}>
          {body}
        </a>
      ) : (
        <button type="button" className="a-row row-button" disabled={disabled} onClick={onClick}>
          {body}
        </button>
      )}
    </li>
  );
}

/** The top bar's menu: what you change rarely, out of the reading and the thumb row. */
export function Menu() {
  const { state, dispatch, open, back } = useTable();
  const ciro = !state.voice ? "Solo texto" : state.narration === "paused" ? "Pausado" : "Con voz";
  return (
    <ul className="menu">
      <MenuRow icon="voice" title="Voz y micrófono" note={`${ciro} · ${state.mic === "llamada" ? "llamada abierta" : "mantené para hablar"}`} onClick={(event) => open({ kind: "voz" }, event.currentTarget)} />
      {state.mic === "llamada" ? (
        <MenuRow
          icon="mic"
          title="Simular que hablás"
          note={callSpeakNote(state)}
          disabled={!canSpeakInCall(state)}
          onClick={() => {
            dispatch({ type: "callSpeak", on: true });
            back();
          }}
        />
      ) : null}
      <MenuRow icon="keyboard" title="Escribir" onClick={(event) => open({ kind: "escribir" }, event.currentTarget)} />
      <MenuRow icon="alert" title="Estados del prototipo" note="Combate, errores, mesa vacía…" onClick={(event) => open({ kind: "prototipo" }, event.currentTarget)} />
      <MenuRow icon="map" title="Guía de diseño" href="#/guia" />
      <MenuRow icon="character" title="Cambiar de personaje" href="#/" />
    </ul>
  );
}
