import { useEffect, useRef, useState } from "react";
import type { HostedIntent, PlayerIntent, Receipt } from "@astarion/table/protocol";
import type { TableSource } from "@astarion/table/sources/source";

type Intent = PlayerIntent | HostedIntent;
type Submission<T = Intent> = T extends Intent ? Omit<T, "inputId" | "turn" | "playerId"> : never;

export const inputId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Sends one intent at a time to the table and keeps its receipt for this turn, as the web table's controls do. */
export function useHostedControls(source: TableSource, turn: number, playerId: string, rollId?: string) {
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const [receipt, setReceipt] = useState<{ turn: number; result: Exclude<Receipt, { kind: "query" }> } | null>(null);
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const key = `${turn}:${rollId ?? ""}`;

  const submit = async (submission: Submission) => {
    if (pending.current || !source.submit) return false;
    pending.current = true;
    setSending(true);
    setReceipt(null);
    try {
      const result = await source.submit({ ...submission, inputId: inputId(), turn, playerId });
      if (result.kind !== "query") setReceipt({ turn, result });
      if (result.kind === "accepted") setAcknowledged(key);
      return result.kind !== "rejected";
    } finally {
      pending.current = false;
      setSending(false);
    }
  };

  const retry = async () => {
    if (!source.retry || pending.current) return;
    pending.current = true;
    setSending(true);
    setReceipt(null);
    try { await source.retry(turn); }
    catch (error) { setReceipt({ turn, result: { kind: "rejected", error: error instanceof Error ? error.message : "No se pudo retomar el turno." } }); }
    finally { pending.current = false; setSending(false); }
  };

  return { submit, retry, sending, receipt: receipt?.turn === turn ? receipt.result : null, confirmed: key === acknowledged };
}

/** Seconds left on the turn clock, ticking while there is a deadline. */
export function useTurnClock(deadline: number | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => setNow(Date.now());
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [deadline]);
  return deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1_000));
}
