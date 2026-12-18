import { useTable } from "../state/context";
import { statRequest } from "../state/table";

function Toggle({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className="toggle-row" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span>
        <span className="label">{label}</span>
        {hint ? <span className="caption">{hint}</span> : null}
      </span>
      <span className="switch" aria-hidden />
    </button>
  );
}

/** Every simulated state, reachable on demand for design review. Never shipped as product UI. */
export function Prototipo() {
  const { state, dispatch, reset } = useTable();
  return (
    <div className="prototipo">
      <p className="body muted">Este panel existe solo en el prototipo. Nada se conecta a una partida real.</p>
      <section className="section">
        <h3 className="heading">Momento</h3>
        <div className="segmented" role="radiogroup" aria-label="Momento de la partida">
          {(["exploracion", "combate"] as const).map((mode) => (
            <button key={mode} type="button" role="radio" aria-checked={state.mode === mode} className={state.mode === mode ? "is-active" : undefined} onClick={() => dispatch({ type: "mode", mode })}>
              {mode === "exploracion" ? "Exploración" : "Combate"}
            </button>
          ))}
        </div>
      </section>
      <section className="section">
        <h3 className="heading">Ciro</h3>
        <Toggle label="Error de voz" hint="«Sin voz por ahora: seguí leyendo»" on={state.voiceError} onChange={(on) => dispatch({ type: "voiceError", on })} />
        <button
          type="button"
          className="secondary wide"
          disabled={Boolean(state.request)}
          onClick={() => {
            dispatch({ type: "request", request: statRequest(state.seatId, "PER") });
            reset();
          }}
        >
          Ciro pide una tirada de Percepción
        </button>
      </section>
      <section className="section">
        <h3 className="heading">Mesa</h3>
        <Toggle label="Tomás está hablando" disabled={state.mode === "combate"} on={state.other === "Tomás"} onChange={(on) => dispatch({ type: "other", name: on ? "Tomás" : undefined })} />
        <Toggle label="Reconectando" hint="El micrófono se bloquea; la lectura sigue" on={state.reconnecting} onChange={(on) => dispatch({ type: "reconnecting", on })} />
        <Toggle label="Mesa vacía" hint="Antes de la primera narración" on={state.empty} onChange={(on) => dispatch({ type: "empty", on })} />
        <Toggle label="Fin de la partida" on={state.ended} onChange={(on) => dispatch({ type: "ended", on })} />
      </section>
      <section className="section">
        <h3 className="heading">Más</h3>
        <a className="secondary wide" href="#/guia">
          Guía de diseño
        </a>
        <a className="tertiary" href="#/">
          Cambiar de personaje
        </a>
      </section>
    </div>
  );
}
