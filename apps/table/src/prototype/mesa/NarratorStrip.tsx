import { useTable } from "../state/context";
import { voiceLive } from "../state/table";
import { Icon } from "../../design/Icon";

const speedLabel = (speed: number) => `${String(speed).replace(".", ",")}×`;

/** Ciro's state under the top bar while he is active; it collapses to nothing when he is silent. */
export function NarratorStrip() {
  const { state, dispatch } = useTable();
  const { narration } = state;

  const variant = state.voice && state.voiceError ? "error" : !voiceLive(state) ? (narration === "thinking" ? "text" : null) : narration === "idle" ? null : narration;
  if (!variant) return null;

  const status = {
    error: (
      <>
        <Icon name="alert" size="sm" />
        No se pudo cargar la voz
      </>
    ),
    text: (
      <>
        <Icon name="voice" size="sm" />
        Solo texto · voz apagada
      </>
    ),
    thinking: (
      <>
        <span className="a-strip__dot" />
        Ciro está pensando…
      </>
    ),
    speaking: (
      <>
        <span className="a-strip__dot" />
        Ciro está narrando
      </>
    ),
    paused: (
      <>
        <Icon name="pause" size="sm" />
        Pausado · tocá para seguir
      </>
    ),
  }[variant];

  const modifier = variant === "speaking" ? "narrating" : variant;
  const paused = variant === "paused";
  return (
    <div className={`a-strip a-strip--${modifier}`}>
      <span className="a-strip__state" role="status">
        {status}
      </span>
      {variant === "error" ? (
        <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={() => dispatch({ type: "voiceError", on: false })}>
          Reintentar
        </button>
      ) : null}
      {variant === "text" ? (
        <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={() => dispatch({ type: "voice", on: true })}>
          Activar voz
        </button>
      ) : null}
      {variant === "speaking" ? (
        <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={() => dispatch({ type: "speed" })} aria-label={`Velocidad, ${speedLabel(state.speed)}`}>
          {speedLabel(state.speed)}
        </button>
      ) : null}
      {/* Pausa and Seguir are one button in one place, so it keeps focus when it flips. */}
      {variant === "speaking" || paused ? (
        <button type="button" className="a-iconbtn a-iconbtn--sm" onClick={() => dispatch({ type: paused ? "resume" : "pause" })} aria-label={paused ? "Seguir" : "Pausa"}>
          <Icon name={paused ? "play" : "pause"} size="sm" />
        </button>
      ) : null}
    </div>
  );
}
