import { useTable } from "../state/context";

function Choice({ name, checked, label, hint, onChange }: { name: string; checked: boolean; label: string; hint: string; onChange: () => void }) {
  return (
    <label className={`choice${checked ? " is-checked" : ""}`}>
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span>
        <span className="label">{label}</span>
        <span className="caption">{hint}</span>
      </span>
    </label>
  );
}

/** Ciro's voice and how you talk to the table. Prototype: nothing here touches audio. */
export function Voz() {
  const { state, dispatch } = useTable();
  return (
    <div className="voz">
      <fieldset className="section">
        <legend className="heading">Voz de Ciro</legend>
        <Choice name="voz" checked={state.voice} label="Con voz" hint="Ciro lee en voz alta y el texto aparece a su ritmo." onChange={() => dispatch({ type: "voice", on: true })} />
        <Choice name="voz" checked={!state.voice} label="Solo texto" hint="La historia aparece entera, sin audio." onChange={() => dispatch({ type: "voice", on: false })} />
      </fieldset>
      <fieldset className="section">
        <legend className="heading">Cómo hablás</legend>
        <Choice name="mic" checked={state.mic === "ptt"} label="Mantené para hablar" hint="Hablás solo mientras apretás. Lo mejor con ruido." onChange={() => dispatch({ type: "mic", mode: "ptt" })} />
        <Choice name="mic" checked={state.mic === "llamada"} label="Llamada abierta" hint="Como una llamada: te escuchamos cuando hablás y Ciro no." onChange={() => dispatch({ type: "mic", mode: "llamada" })} />
      </fieldset>
      <p className="caption">Prototipo: no se pide permiso de micrófono ni se graba nada.</p>
    </div>
  );
}
