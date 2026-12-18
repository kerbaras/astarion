import { useTable } from "../state/context";
import { narrationControls, voiceLive } from "../state/table";

function Choice({ name, checked, label, hint, onChange }: { name: string; checked: boolean; label: string; hint: string; onChange: () => void }) {
  return (
    <label className="a-row choice">
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span className="a-row__text">
        <span className="a-row__title">{label}</span>
        <span className="a-row__note">{hint}</span>
      </span>
    </label>
  );
}

const CONTROL_LABELS = { pause: "Pausar", resume: "Seguir", skip: "Saltar al texto" } as const;

/** Ciro's voice and how you talk to the table. Prototype: nothing here touches audio. */
export function Voz() {
  const { state, dispatch } = useTable();
  const controls = narrationControls(state);
  const toggle = controls.find((control) => control !== "skip");
  return (
    <div className="voz">
      {voiceLive(state) ? (
        <section aria-label="Narración">
          <h3 className="a-section">Narración</h3>
          <div className="button-row">
            {/* Kept even where the strip has no inline pause (combat); its final place is still open. */}
            <button type="button" className="a-btn a-btn--secondary a-btn--sm" disabled={!toggle} onClick={() => toggle && dispatch({ type: toggle })}>
              {CONTROL_LABELS[toggle ?? "pause"]}
            </button>
            <button type="button" className="a-btn a-btn--secondary a-btn--sm" disabled={!controls.includes("skip")} onClick={() => dispatch({ type: "skip" })}>
              {CONTROL_LABELS.skip}
            </button>
          </div>
        </section>
      ) : null}
      <fieldset>
        <legend className="a-section">Voz de Ciro</legend>
        <Choice name="voz" checked={state.voice} label="Con voz" hint="Ciro lee en voz alta y el texto aparece a su ritmo." onChange={() => dispatch({ type: "voice", on: true })} />
        <Choice name="voz" checked={!state.voice} label="Solo texto" hint="La historia aparece entera, sin audio." onChange={() => dispatch({ type: "voice", on: false })} />
      </fieldset>
      <fieldset>
        <legend className="a-section">Cómo hablás</legend>
        <Choice name="mic" checked={state.mic === "ptt"} label="Mantené para hablar" hint="Hablás solo mientras apretás. Lo mejor con ruido." onChange={() => dispatch({ type: "mic", mode: "ptt" })} />
        <Choice name="mic" checked={state.mic === "llamada"} label="Llamada abierta" hint="Te escuchamos cuando hablás y Ciro no." onChange={() => dispatch({ type: "mic", mode: "llamada" })} />
      </fieldset>
      <p className="a-caption">Prototipo: no se pide permiso de micrófono ni se graba nada.</p>
    </div>
  );
}
