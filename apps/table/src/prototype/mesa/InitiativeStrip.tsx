import { INITIATIVE, actorName } from "../data/party";
import { useTable } from "../state/context";
import { currentActor, nextActor } from "../state/table";
import { Disc } from "../ui/Disc";
import { Ribbon } from "../ui/Ribbon";

/** Strict initiative: who acts, in order, with the ribbon on the current slot. */
export function InitiativeStrip() {
  const { state } = useTable();
  const current = currentActor(state);
  const next = nextActor(state);
  const summary = current === state.seatId ? "Te toca a vos" : `Turno de ${actorName(current)}${next === state.seatId ? " · después vos" : ""}`;
  return (
    <nav className="initiative" aria-label="Orden de iniciativa">
      <p className="initiative-summary label">{summary}</p>
      <ol className="initiative-list">
        {INITIATIVE.map((id, index) => {
          const active = index === state.turn;
          const mine = id === state.seatId;
          return (
            <li key={id} className={`initiative-slot${active ? " is-current" : ""}${mine ? " is-mine" : ""}`} aria-current={active ? "step" : undefined}>
              {active ? <Ribbon className="initiative-ribbon" height={16} /> : <span className="initiative-ribbon-space" />}
              <Disc seatId={id} size={36} />
              <span className="caption">{mine ? "Vos" : actorName(id)}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
