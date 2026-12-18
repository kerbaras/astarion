import { createContext, useContext } from "react";
import type { SheetRoute } from "../hooks/useSheets";
import type { Action, TableState } from "./table";

export type Table = {
  state: TableState;
  dispatch: (action: Action) => void;
  /** Openers pass themselves (`event.currentTarget`) so focus returns to them on close. */
  open: (route: SheetRoute, trigger?: Element | null) => void;
  back: () => void;
  reset: (route?: SheetRoute, trigger?: Element | null) => void;
};

export const TableContext = createContext<Table | null>(null);

export function useTable() {
  const table = useContext(TableContext);
  if (!table) throw new Error("useTable outside the prototype table");
  return table;
}
