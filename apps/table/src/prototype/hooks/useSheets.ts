import { useCallback, useEffect, useRef, useState } from "react";

export type SheetRoute =
  | { kind: "personaje" }
  | { kind: "gift"; giftId: string }
  | { kind: "item"; itemId: string }
  | { kind: "capitulos" }
  | { kind: "handout"; handoutId: string }
  | { kind: "dados"; physical?: boolean }
  | { kind: "voz" }
  | { kind: "escribir" }
  | { kind: "menu" }
  | { kind: "prototipo" };

/** An open sheet and the control that opened it, which gets focus back when it closes. */
export type OpenSheet = { route: SheetRoute; trigger?: HTMLElement };

const asTrigger = (element?: Element | null) => (element instanceof HTMLElement ? element : undefined);

/**
 * A stack of bottom sheets that the system back gesture unwinds one level at a
 * time: every sheet is a history entry, so back closes the top sheet first.
 * History only stores the depth; openers stay in React state.
 */
export function useSheets() {
  const [stack, setStack] = useState<OpenSheet[]>([]);
  const stackRef = useRef<OpenSheet[]>([]);

  const commit = (next: OpenSheet[]) => {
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

  /** Opens a sheet on top. Pass the button that opened it (`event.currentTarget`) so focus can return there. */
  const open = useCallback((route: SheetRoute, trigger?: Element | null) => {
    const next = [...stackRef.current, { route, trigger: asTrigger(trigger) }];
    history.pushState({ sheets: next.length }, "");
    commit(next);
  }, []);

  const back = useCallback(() => {
    if (stackRef.current.length) history.back();
  }, []);

  /**
   * Close every sheet, then optionally open one fresh on top of the reader. The
   * new sheet returns focus to `trigger`, or else to whatever opened the first sheet.
   */
  const reset = useCallback(
    (route?: SheetRoute, trigger?: Element | null) => {
      const depth = stackRef.current.length;
      const opener = asTrigger(trigger) ?? stackRef.current[0]?.trigger;
      if (depth) {
        commit([]);
        history.go(-depth);
      }
      if (!route) return;
      if (!depth) return open(route, opener);
      const reopen = () => {
        window.removeEventListener("popstate", reopen);
        open(route, opener);
      };
      window.addEventListener("popstate", reopen);
    },
    [open],
  );

  return { stack, open, back, reset };
}
