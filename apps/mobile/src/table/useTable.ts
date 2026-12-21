import { useEffect, useReducer, useState } from "react";
import { applyTableEvent, emptyTable } from "@astarion/table/state";
import type { ConnectionStatus, TableSource } from "@astarion/table/sources/source";

export type Connection = { status: ConnectionStatus; detail?: string };

/** The table as the shared reducer folds it from a source's events, and the source's connection. */
export function useTable(source: TableSource) {
  const [state, dispatch] = useReducer(applyTableEvent, emptyTable);
  const [connection, setConnection] = useState<Connection>({ status: "connecting" });

  useEffect(() => {
    let active = true;
    source
      .connect({
        event: (event) => active && dispatch(event),
        status: (status, detail) => active && setConnection({ status, detail }),
      })
      .catch(() => undefined);
    return () => {
      active = false;
      source.disconnect();
    };
  }, [source]);

  return { state, connection };
}
