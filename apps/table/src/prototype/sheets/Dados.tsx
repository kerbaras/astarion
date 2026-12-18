import { useId, useState } from "react";
import { useTable } from "../state/context";
import { rollSucceeds, type Request } from "../state/table";
import { D20 } from "../ui/Glyphs";
import { signed } from "./Personaje";

type Result = { request: Request; die: number; physical: boolean; earnsInspiration: boolean };

/** Contextual dice: only exists while Ciro asks for a roll. Digital or your own physical d20. */
export function Dados() {
  const { state, dispatch, back } = useTable();
  const [result, setResult] = useState<Result | null>(null);
  const [physical, setPhysical] = useState("");
  const fieldId = useId();
  const request = result?.request ?? state.request;

  if (!request) return <p className="body muted">Ciro no pidió ninguna tirada. Los dados aparecen cuando hacen falta.</p>;

  const roll = (die: number, isPhysical: boolean) => {
    const earnsInspiration = !rollSucceeds(die, request.bonus, request.dc) && !state.inspiration;
    setResult({ request, die, physical: isPhysical, earnsInspiration });
    dispatch({ type: "roll", die, physical: isPhysical });
  };
  const typed = Number(physical);
  const typedOk = Number.isInteger(typed) && typed >= 1 && typed <= 20;

  if (result) {
    const total = result.die + request.bonus;
    const success = rollSucceeds(result.die, request.bonus, request.dc);
    const note = result.die === 20 ? "20 natural: éxito sin importar la suma." : result.earnsInspiration ? "Ganás Inspiración: gastala en otra tirada para tener Ventaja." : null;
    return (
      <div className="dice">
        <p className={`dice-total numeral numeral-xl ${success ? "is-success" : "is-failure"}`}>{total}</p>
        <p className={`result-word heading ${success ? "is-success" : "is-failure"}`}>{success ? "Éxito" : "Falla"}</p>
        <p className="numeral ledger-math">
          {result.physical ? "dado físico" : "d20"} {result.die} {signed(request.bonus)} = {total} vs CD {request.dc}
        </p>
        {note ? <p className="body muted">{note}</p> : null}
        <button type="button" className="primary wide" onClick={back}>
          Volver a la historia
        </button>
      </div>
    );
  }

  return (
    <div className="dice">
      <p className="heading">
        {request.label} · CD {request.dc}
      </p>
      <p className="body muted">Tirás d20 y sumás {signed(request.bonus)}. Necesitás {request.dc} o más.</p>
      <button type="button" className="primary wide dice-roll" onClick={() => roll(1 + Math.floor(Math.random() * 20), false)}>
        <D20 size={28} />
        Tirar d20
      </button>
      <div className="physical">
        <label htmlFor={fieldId} className="label">
          Tiré mi dado físico
        </label>
        <div className="physical-row">
          <input
            id={fieldId}
            className="input numeral"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={2}
            placeholder="1–20"
            value={physical}
            onChange={(event) => setPhysical(event.target.value.replace(/\D/g, ""))}
          />
          <button type="button" className="secondary" disabled={!typedOk} onClick={() => roll(typed, true)}>
            Usar este número
          </button>
        </div>
      </div>
    </div>
  );
}
