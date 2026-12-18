import { useEffect, useRef } from "react";
import { INITIATIVE, actorName } from "../data/party";
import { useTable } from "../state/context";
import { isMyTurn } from "../state/table";
import { Disc } from "../ui/Disc";
import { Ribbon } from "../ui/Ribbon";

/** Strict initiative in place of the narrator strip: the ribbon over whoever acts, spent slots as rings. */
export function InitiativeStrip() {
  const { state, dispatch } = useTable();
  const list = useRef<HTMLOListElement>(null);
  const canPass = isMyTurn(state) && !state.request && !state.sending && state.ptt === "ready" && state.narration === "idle";

  // Keep the acting slot in view when names are too wide for one screen, without moving the page.
  useEffect(() => {
    const strip = list.current;
    const slot = strip?.children[state.turn] as HTMLElement | undefined;
    if (!strip || !slot) return;
    if (slot.offsetLeft < strip.scrollLeft || slot.offsetLeft + slot.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = slot.offsetLeft - strip.offsetLeft;
  }, [state.turn]);

  return (
    <nav className="a-init initiative" aria-label={`Orden de iniciativa, ronda ${state.round}`}>
      <ol ref={list} className="initiative-slots">
        {INITIATIVE.map((id, index) => {
          const current = index === state.turn;
          const spent = index < state.turn;
          return (
            <li key={id} className={`a-init__slot${current ? " is-current" : ""}`} aria-current={current ? "step" : undefined}>
              {current ? <Ribbon size="short" /> : null}
              <Disc id={id} spent={spent} />
              <span className="initiative-name">{id === state.seatId ? "Vos" : actorName(id)}</span>
              {spent ? <span className="visually-hidden">, ya actuó</span> : null}
            </li>
          );
        })}
      </ol>
      {canPass ? (
        <div className="a-init__end">
          <button type="button" className="a-btn a-btn--secondary a-btn--sm" onClick={() => dispatch({ type: "passTurn" })}>
            Pasar
          </button>
        </div>
      ) : null}
    </nav>
  );
}
