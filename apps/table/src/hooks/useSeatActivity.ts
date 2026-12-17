import { useEffect, useRef } from "react";
import type { TableSource } from "../sources/source";

/** Tells the table while this seat types or holds push-to-talk, so the narrator lets them finish. */
export function useSeatActivity(source: TableSource, enabled: boolean, text: string, talking: boolean) {
  const typed = useRef(text);
  useEffect(() => {
    if (!source.activity) return;
    const changed = typed.current !== text;
    typed.current = text;
    source.activity(!enabled ? "idle" : talking ? "talking" : changed && text.trim() ? "typing" : "idle");
  }, [source, enabled, text, talking]);
}
