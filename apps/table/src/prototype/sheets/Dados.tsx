import { useId, useState } from "react";
import { spaced } from "../mesa/Entries";
import { useTable } from "../state/context";
import { type Request, rollOutcome, rollSucceeds } from "../state/table";
import { Icon } from "../../design/Icon";

type Result = { request: Request; die: number; physical: boolean; earnsInspiration: boolean };

/** Dice only exist while Ciro asks for a roll: the app's d20, or the number from your own die. */
export function Dados({ physical: ownDie = false }: { physical?: boolean }) {
  const { state, dispatch, back } = useTable();
  const [result, setResult] = useState<Result | null>(null);
  const [typed, setTyped] = useState("");
  const fieldId = useId();
  const request = result?.request ?? state.request;

  if (!request) return <p className="t-body t-muted">Ciro no pidió ninguna tirada. Los dados aparecen cuando hacen falta.</p>;

  const roll = (die: number, physical: boolean) => {
    const earnsInspiration = !rollSucceeds(die, request.bonus, request.dc) && !state.inspiration;
    setResult({ request, die, physical, earnsInspiration });
    dispatch({ type: "roll", die, physical });
  };
  const number = Number(typed);
  const valid = Number.isInteger(number) && number >= 1 && number <= 20;

  if (result) {
    const total = result.die + request.bonus;
    const outcome = rollOutcome(result.die, request.bonus, request.dc, request.label);
    const note = result.die === 20 ? "20 natural: sale bien sin importar la suma." : result.earnsInspiration ? "Ganás Inspiración: gastala en otra tirada para tener Ventaja." : null;
    return (
      <div className="dice" role="status">
        <div className="a-die" role="img" aria-label={`El dado sacó ${result.die}`}>
          <span>{result.die}</span>
        </div>
        <p className="dice-result">
          <span className="t-num">{total}</span>
          <span className="t-strong">{outcome}</span>
        </p>
        <p className="a-caption">
          {result.physical ? "dado físico" : "d20"} {result.die} {spaced(request.bonus)} = {total} · necesitás {request.dc}
        </p>
        {note ? <p className="t-body t-muted">{note}</p> : null}
        <button type="button" className="a-btn a-btn--primary a-btn--block" onClick={back}>
          Volver a la historia
        </button>
      </div>
    );
  }

  return (
    <div className="dice">
      <p className="t-strong">{request.command}</p>
      <p className="a-caption">
        {request.why} · tirás d20 {spaced(request.bonus)} y necesitás {request.dc}
      </p>
      {ownDie ? (
        <form
          className="physical"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) roll(number, true);
          }}
        >
          <label htmlFor={fieldId} className="a-label">
            ¿Qué sacó tu dado?
          </label>
          <input
            id={fieldId}
            className="a-field"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={2}
            placeholder="Del 1 al 20"
            autoFocus
            value={typed}
            onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
          />
          <button type="submit" className="a-btn a-btn--primary a-btn--block" disabled={!valid}>
            Usar {valid ? number : "este número"}
          </button>
        </form>
      ) : (
        <>
          <div className="a-die" aria-hidden>
            <span>20</span>
          </div>
          <button type="button" className="a-btn a-btn--primary a-btn--block" onClick={() => roll(1 + Math.floor(Math.random() * 20), false)}>
            <Icon name="d20" size="sm" />
            Tirar d20 {spaced(request.bonus)}
          </button>
        </>
      )}
    </div>
  );
}
