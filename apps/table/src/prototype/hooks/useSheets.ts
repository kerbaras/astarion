import { useCallback, useEffect, useRef, useState } from "react";
import type { StatId } from "../data/types";

export type SheetRoute =
  | { kind: "personaje"; tab?: PersonajeTab }
  | { kind: "stat"; stat: StatId }
  | { kind: "gift"; giftId: string }
  | { kind: "item"; itemId: string }
  | { kind: "capitulos" }
  | { kind: "handout"; handoutId: string }
  | { kind: "dados" }
  | { kind: "voz" }
  | { kind: "escribir" }
  | { kind: "mas" }
  | { kind: "prototipo" };

export type PersonajeTab = "ficha" | "grimorio" | "bolso";

/**
 * A stack of bottom sheets that the system back gesture unwinds one level at a
 * time: every sheet is a history entry, so back closes the top sheet first.
 */
export function useSheets() {
  const [stack, setStack] = useState<SheetRoute[]>([]);
  const stackRef = useRef<SheetRoute[]>([]);

  const commit = (next: SheetRoute[]) => {
    stackRef.current = next;
    setStack(next);
  };

  useEffect(() => {
    history.replaceState({ ...history.state, sheets: 0 }, "");
    const onPop = (event: PopStateEvent) => {
      const depth = typeof event.state?.sheets === "number" ? event.state.sheets : 0;
      // Forward cannot reopen a closed sheet: step history back to the sheets still open.
      if (depth > stackRef.current.length) return history.go(stackRef.current.length - depth);
      commit(stackRef.current.slice(0, depth));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = useCallback((route: SheetRoute) => {
    const next = [...stackRef.current, route];
    history.pushState({ sheets: next.length }, "");
    commit(next);
  }, []);

  const back = useCallback(() => {
    if (stackRef.current.length) history.back();
  }, []);

  /** Close every sheet, then optionally open one fresh on top of the reader. */
  const reset = useCallback((route?: SheetRoute) => {
    const depth = stackRef.current.length;
    if (depth) {
      commit([]);
      history.go(-depth);
    }
    if (!route) return;
    if (!depth) return open(route);
    const reopen = () => {
      window.removeEventListener("popstate", reopen);
      open(route);
    };
    window.addEventListener("popstate", reopen);
  }, [open]);

  return { stack, open, back, reset };
}
