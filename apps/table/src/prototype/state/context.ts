import { createContext, useContext } from "react";
import type { SheetRoute } from "../hooks/useSheets";
import type { Action, TableState } from "./table";

export type Table = {
  state: TableState;
  dispatch: (action: Action) => void;
  open: (route: SheetRoute) => void;
  back: () => void;
  reset: (route?: SheetRoute) => void;
};

export const TableContext = createContext<Table | null>(null);

export function useTable() {
  const table = useContext(TableContext);
  if (!table) throw new Error("useTable outside the prototype table");
  return table;
}
