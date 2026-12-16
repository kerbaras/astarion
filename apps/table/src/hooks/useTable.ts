import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { PlayerIntent } from "../protocol/table";
import type { ConnectionStatus, TableSource } from "../sources/source";
import { applyTableEvent, emptyTable } from "../state/table";
import type { FeedEntry } from "../state/table";

export type Connection = { status: ConnectionStatus; detail?: string };

type Submission = PlayerIntent extends infer Intent ? (Intent extends PlayerIntent ? Omit<Intent, "inputId" | "turn"> : never) : never;

/** `crypto.randomUUID` needs a secure context, and players join over plain LAN HTTP. */
function newInputId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function useTable(source: TableSource) {
  const [state, dispatch] = useReducer(applyTableEvent, emptyTable);
  const [connection, setConnection] = useState<Connection>({ status: "connecting" });
  // Inputs this device sent; the DM echoes their ids, so only these read as "Vos".
  const sent = useRef(new Set<string>());
  const turn = useRef(0);
  turn.current = state.turn;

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

  const send = useCallback(
    (submission: Submission) => {
      const inputId = newInputId();
      sent.current.add(inputId);
      return source.send({ ...submission, inputId, turn: Math.max(1, turn.current) } as PlayerIntent);
    },
    [source],
  );

  const isMine = useCallback(
    (entry: FeedEntry) => (entry.kind === "action" || entry.kind === "roll") && entry.inputId !== undefined && sent.current.has(entry.inputId),
    [],
  );

  return { state, connection, send, isMine };
}
