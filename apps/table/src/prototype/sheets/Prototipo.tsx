import { useTable } from "../state/context";
import { statRequest } from "../state/table";

function Toggle({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" className="a-row row-button toggle-row" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="a-row__text">
        <span className="a-row__title">{label}</span>
        {hint ? <span className="a-row__note">{hint}</span> : null}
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
      <p className="t-body t-muted">Este panel existe solo en el prototipo. Nada se conecta a una partida real.</p>
      <h3 className="a-section">Momento</h3>
      <div className="button-row" role="group" aria-label="Momento de la partida">
        {(["exploracion", "combate"] as const).map((mode) => (
          <button key={mode} type="button" className="a-btn a-btn--secondary a-btn--sm" aria-pressed={state.mode === mode} onClick={() => dispatch({ type: "mode", mode })}>
            {mode === "exploracion" ? "Exploración" : "Combate"}
          </button>
        ))}
      </div>
      <h3 className="a-section">Ciro</h3>
      <ul>
        <li>
          <Toggle label="Error de voz" hint="«No se pudo cargar la voz»" on={state.voiceError} onChange={(on) => dispatch({ type: "voiceError", on })} />
        </li>
        <li>
          <button
            type="button"
            className="a-row row-button"
            disabled={Boolean(state.request)}
            onClick={() => {
              dispatch({ type: "request", request: statRequest(state.seatId, "PER", "Escuchás algo bajo el agua") });
              reset();
            }}
          >
            <span className="a-row__text">
              <span className="a-row__title">Ciro pide una tirada de Percepción</span>
            </span>
          </button>
        </li>
      </ul>
      <h3 className="a-section">Mesa</h3>
      <ul>
        <li>
          <Toggle label="Tomás está hablando" disabled={state.mode === "combate"} on={state.other === "tomas"} onChange={(on) => dispatch({ type: "other", name: on ? "tomas" : undefined })} />
        </li>
        <li>
          <Toggle label="Sin micrófono" hint="El navegador no dio permiso; queda Escribir" on={state.micDenied} onChange={(on) => dispatch({ type: "micDenied", on })} />
        </li>
        <li>
          <Toggle label="Reconectando" hint="El micrófono se bloquea; la lectura sigue" on={state.reconnecting} onChange={(on) => dispatch({ type: "reconnecting", on })} />
        </li>
        <li>
          <Toggle label="Mesa vacía" hint="Antes de la primera narración" on={state.empty} onChange={(on) => dispatch({ type: "empty", on })} />
        </li>
        <li>
          <Toggle label="Fin de la partida" on={state.ended} onChange={(on) => dispatch({ type: "ended", on })} />
        </li>
      </ul>
    </div>
  );
}
