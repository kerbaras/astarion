import { useCallback, useSyncExternalStore } from "react";

/**
 * The phone layout is one column. A tablet or a desktop window adds the table's sidebar, and a desktop window wide
 * enough keeps a panel open beside the stage. A phone on its side stays a phone: it is too short for a sidebar.
 */
export type Layout = "phone" | "tablet" | "desktop";

const TABLET = "(min-width: 768px) and (min-height: 520px)";
const DESKTOP = "(min-width: 1200px) and (min-height: 520px)";

export function useMediaQuery(query: string) {
  const subscribe = useCallback((onChange: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

export function useLayout(): Layout {
  const tablet = useMediaQuery(TABLET);
  const desktop = useMediaQuery(DESKTOP);
  return desktop ? "desktop" : tablet ? "tablet" : "phone";
}
