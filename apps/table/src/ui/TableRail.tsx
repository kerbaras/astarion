import type { ReactNode } from "react";
import { AccountButton } from "../account";
import { Icon, ListRow } from "../design/astarion";
import type { TableView } from "./Table";

type Props = {
  view: TableView;
  people: number;
  onCall: () => void;
  onChat: () => void;
  inert?: boolean;
  /** Who sits at the table. */
  roster: ReactNode;
  /** What the seat can do at the table. */
  children: ReactNode;
};

/**
 * The table's sidebar on a tablet or a desktop: the two places to be (the live table and its history), who is sitting
 * there, what you can do, and your account at the bottom.
 */
export function TableRail({ view, people, onCall, onChat, inert, roster, children }: Props) {
  return (
    <nav className="as-root table-rail" aria-label="La mesa" inert={inert}>
      <header className="table-rail__top">
        <span className="entrada-wordmark">Astarion</span>
      </header>
      <ListRow className="rail-place" height={44} divider={false} strong={view === "call"} pressed={view === "call"}
        leading={<Icon name="mic" size={20} />} title="La mesa" figure={people} onClick={onCall} />
      {roster}
      <ListRow className="rail-place" height={44} divider={false} strong={view === "chat"} pressed={view === "chat"}
        leading={<Icon name="menu" size={20} />} title="Historia" onClick={onChat} />
      <div className="table-rail__actions">{children}</div>
      <footer className="table-rail__account">
        <AccountButton showName />
      </footer>
    </nav>
  );
}
