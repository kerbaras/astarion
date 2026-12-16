import { useCallback, useEffect, useReducer, useState } from "react";
import type { PlayerIntent } from "../protocol/table";
import type { ConnectionStatus, TableSource } from "../sources/source";
import { applyTableEvent, emptyTable } from "../state/table";

export type Connection = { status: ConnectionStatus; detail?: string };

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

  const send = useCallback((intent: PlayerIntent) => source.send(intent), [source]);
  return { state, connection, send };
}
