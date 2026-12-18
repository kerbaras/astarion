import { X } from "lucide-react";
import type { ReactNode } from "react";
import { actorName } from "../data/party";
import { useTable } from "../state/context";
import { currentActor, isMyTurn, type NarrationControl, narrationControls, nextActor } from "../state/table";

const clock = (seconds: number) => `0:${String(seconds).padStart(2, "0")}`;

function LevelBars() {
  return (
    <span className="level-bars" aria-hidden>
      {[0, 1, 2, 3, 4].map((bar) => (
        <span key={bar} />
      ))}
    </span>
  );
}

const CONTROL_LABELS: Record<NarrationControl, string> = { pause: "Pausar", resume: "Seguir", skip: "Saltar al texto" };

function NarrationActions() {
  const { state, dispatch } = useTable();
  const controls = narrationControls(state);
  if (!controls.length) return null;
  return (
    <span className="context-actions">
      {/* Pausar and Seguir share a key so the toggle keeps focus when it flips. */}
      {controls.map((control) => (
        <button key={control === "skip" ? "skip" : "toggle"} type="button" className="tertiary" onClick={() => dispatch({ type: control })}>
          {CONTROL_LABELS[control]}
        </button>
      ))}
    </span>
  );
}

/** Status beside Ciro's controls. Call and narration lines both render this, so a flip between them keeps the focused button. */
function NarrationLine({ bars = false, children }: { bars?: boolean; children: ReactNode }) {
  return (
    <>
      {bars ? <LevelBars /> : null}
      {children}
      <NarrationActions />
    </>
  );
}

/** One status line above the dock: the single most relevant thing, never a stack of bands. */
export function ContextRow({ elapsed }: { elapsed: number }) {
  const { state, dispatch } = useTable();
  const name = actorName(state.seatId);
  const ciroHasFloor = state.narration === "speaking" || state.narration === "thinking";

  const line = (() => {
    if (state.reconnecting) return <span className="context-text">Reconectando… la historia sigue acá.</span>;
    if (state.ptt === "recording") return <span className="context-text is-live">Grabando {clock(elapsed)} · Deslizá a la izquierda para cancelar</span>;
    if (state.ptt === "cancelling") return <span className="context-text is-live">Soltá para cancelar</span>;
    if (state.ptt === "transcribing") return <span className="context-text">Pasando a texto…</span>;
    if (state.undo) return <span className="context-text">Enviado. Ciro lo toma en un momento.</span>;
    if (state.request) return <span className="context-text">Ciro te pide {state.request.label} · CD {state.request.dc}</span>;
    if (state.mic === "llamada" && state.narration !== "paused") {
      const status = state.muted ? (
        <span className="context-text">Silenciado</span>
      ) : state.callSpeaking ? (
        <span className="context-text is-live">Hablás vos</span>
      ) : ciroHasFloor ? (
        <span className="context-text">Ciro tiene la palabra: tu micrófono espera</span>
      ) : (
        <span className="context-text">Mesa abierta · te escuchamos</span>
      );
      return <NarrationLine>{status}</NarrationLine>;
    }
    if (state.voice && state.voiceError) return <span className="context-text">Sin voz por ahora: seguí leyendo</span>;
    if (state.narration === "thinking") return <span className="context-text is-ciro">Ciro está pensando…</span>;
    if (state.narration === "speaking" || state.narration === "paused") {
      const paused = state.narration === "paused";
      return (
        <NarrationLine bars={!paused}>
          <span className="context-text is-ciro">{paused ? "En pausa" : "Ciro está narrando"}</span>
        </NarrationLine>
      );
    }
    if (state.draft)
      return (
        <>
          <span className="context-text">Borrador: {state.draft}</span>
          <span className="context-actions">
            <button type="button" className="tertiary" onClick={() => dispatch({ type: "send", text: state.draft ?? "" })}>
              Enviar
            </button>
            <button type="button" className="icon-button" aria-label="Descartar borrador" onClick={() => dispatch({ type: "draft" })}>
              <X size={20} strokeLinecap="square" />
            </button>
          </span>
        </>
      );
    if (state.mode === "combate") {
      if (isMyTurn(state)) return <span className="context-text is-live">Te toca: decí qué hace {name}</span>;
      const actor = actorName(currentActor(state));
      return <span className="context-text">Turno de {actor}{nextActor(state) === state.seatId ? " · después vos" : ""}</span>;
    }
    if (state.other) return <span className="context-text">{state.other} está hablando…</span>;
    return <span className="context-text muted">Hablá cuando quieras: Ciro escucha a toda la mesa</span>;
  })();

  return (
    <div className="context-row" role="status">
      {line}
      {isMyTurn(state) && !state.request && !state.undo && state.ptt === "ready" && state.narration === "idle" ? (
        <span className="context-actions">
          <button type="button" className="tertiary" onClick={() => dispatch({ type: "passTurn" })}>
            Pasar turno
          </button>
        </span>
      ) : null}
    </div>
  );
}
