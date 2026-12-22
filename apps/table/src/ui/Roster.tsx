import type { ReactNode } from "react";
import { Avatar, Icon, Label, ListRow, NarratorMark, Radio, Status, VoiceBars } from "../design/astarion";
import type { Seat, Sheet as CharacterSheet } from "../protocol/table";
import { Sheet } from "./Sheet";
import { jobLabel } from "./seats";

export type SeatState = { talking?: boolean; typing?: boolean; muted?: boolean; open?: boolean; turn?: boolean; offroll?: boolean };

type Props = {
  seats: Seat[];
  sheets: Record<string, CharacterSheet>;
  me: string;
  ciroState: string;
  seatState: (id: string) => SeatState;
  onClose: () => void;
  /** Rows that act on the table: narration, maps, leaving. */
  children: ReactNode;
};

type RowsProps = Pick<Props, "seats" | "sheets" | "me" | "ciroState" | "seatState">;

/** La mesa: Ciro, then every seat with what it is doing, then what you can do at the table. */
export function Roster({ onClose, children, ...rows }: Props) {
  return (
    <Sheet label="La mesa" count={rows.seats.length + 1} className="roster" onClose={onClose}>
      <RosterRows {...rows} />
      {children}
    </Sheet>
  );
}

/** Ciro and every seat with what it is doing: the roster sheet on a phone, the sidebar on a wider screen. */
export function RosterRows({ seats, sheets, me, ciroState, seatState }: RowsProps) {
  return (
    <div className="rows">
      <ListRow strong leading={<NarratorMark />} title="Ciro" meta="Narrador" trailing={<Status>{ciroState}</Status>} />
      {seats.map((seat) => {
        const mine = seat.id === me;
        const state = seatState(seat.id);
        const sheet = sheets[seat.id];
        const doing = state.talking ? "hablando" : state.typing ? "escribiendo" : state.turn ? "su turno"
          : state.offroll ? "fuera de personaje"
          : mine ? (state.open ? "micrófono abierto" : state.muted ? "silenciado" : null) : null;
        const who = mine ? "Vos" : jobLabel(sheet?.job ?? seat.job, sheet?.gender);
        return (
          <ListRow key={seat.id} leading={<Avatar initial={seat.name.charAt(0).toUpperCase()} speaking={state.talking} />} title={seat.name}
            meta={[who, sheet?.down ? "caído" : null, doing].filter(Boolean).join(" · ")}
            trailing={state.talking ? <VoiceBars />
              : state.offroll ? <Label as="span">Offroll</Label>
              : mine && state.muted ? <span className="roster-muted"><Icon name="mic-off" size={18} title="Micrófono silenciado" /></span>
              : mine && state.open ? <Icon name="mic" size={18} title="Micrófono abierto" /> : null} />
        );
      })}
    </div>
  );
}

/** A row that acts at the table: a title, a note, and what it shows at the end. */
export function ActionRow({ title, note, end, disabled, pressed, last, onClick }: {
  title: string; note?: string; end?: ReactNode; disabled?: boolean; pressed?: boolean; last?: boolean; onClick: () => void;
}) {
  return (
    <ListRow className="row-button" title={title} meta={note} disabled={disabled} pressed={pressed} divider={!last} onClick={onClick}
      trailing={end ?? <Icon name="chevron-right" size={16} />} />
  );
}

/** The end of a switch row: the radio, filled with a check when on. */
export const SwitchMark = ({ on }: { on: boolean }) => <Radio checked={on} />;
