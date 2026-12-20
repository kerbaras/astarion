import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";
import type { Seat, Sheet as CharacterSheet } from "../protocol/table";
import { ActionDisc, Bars, Disc, NarratorMark } from "./people";
import { Sheet } from "./Sheet";
import { jobLabel } from "./seats";

export type SeatState = { talking?: boolean; typing?: boolean; muted?: boolean; open?: boolean; turn?: boolean };

type Props = {
  seats: Seat[];
  sheets: Record<string, CharacterSheet>;
  me: string;
  ciroState: string;
  ciroSpeaking: boolean;
  seatState: (id: string) => SeatState;
  onClose: () => void;
  /** Rows that act on the table: narration, maps, leaving. */
  children: ReactNode;
};

/** La mesa: Ciro, then every seat with what it is doing, then what you can do at the table. */
export function Roster({ seats, sheets, me, ciroState, ciroSpeaking, seatState, onClose, children }: Props) {
  return (
    <Sheet label="La mesa" count={seats.length + 1} className="roster" onClose={onClose}>
      <ul className="rows">
        <li className="m-row">
          <NarratorMark speaking={ciroSpeaking} />
          <span className="m-row__text"><span className="m-row__title is-strong">Ciro</span><span className="m-row__note">Narrador</span></span>
          <span className="m-label m-state">{ciroState}</span>
        </li>
        {seats.map((seat) => {
          const mine = seat.id === me;
          const state = seatState(seat.id);
          const sheet = sheets[seat.id];
          const doing = state.talking ? "hablando" : state.typing ? "escribiendo" : state.turn ? "su turno"
            : mine ? (state.open ? "micrófono abierto" : state.muted ? "silenciado" : null) : null;
          const who = mine ? "Vos" : jobLabel(sheet?.job ?? seat.job, sheet?.gender);
          return (
            <li key={seat.id} className="m-row">
              <Disc name={seat.name} speaking={state.talking} down={sheet?.down} />
              <span className="m-row__text">
                <span className="m-row__title">{seat.name}</span>
                <span className="m-row__note">{[who, sheet?.down ? "caído" : null, doing].filter(Boolean).join(" · ")}</span>
              </span>
              {state.talking ? <Bars />
                : mine && state.muted ? <span className="m-row__end m-row__end--alert"><Icon name="mic-off" /></span>
                : mine && state.open ? <span className="m-row__end"><Icon name="mic" /></span> : null}
            </li>
          );
        })}
      </ul>
      {children}
    </Sheet>
  );
}

/** A row that acts: the dashed disc with its glyph, a title, a note, and an optional trailing mark. */
export function ActionRow({ icon, title, note, end, disabled, onClick, ...aria }: {
  icon: IconName; title: string; note?: string; end?: ReactNode; disabled?: boolean; onClick: () => void;
  role?: "switch"; "aria-checked"?: boolean;
}) {
  return (
    <li>
      <button type="button" className="m-row row-button" disabled={disabled} onClick={onClick} {...aria}>
        <ActionDisc icon={icon} />
        <span className="m-row__text">
          <span className="m-row__title">{title}</span>
          {note && <span className="m-row__note">{note}</span>}
        </span>
        {end}
      </button>
    </li>
  );
}

/** The trailing mark of a switch row: a filled circle with a check when on. */
export function SwitchMark({ on }: { on: boolean }) {
  return <span className={`m-radio${on ? " m-radio--on" : ""}`} aria-hidden="true">{on && <Icon name="check" />}</span>;
}
