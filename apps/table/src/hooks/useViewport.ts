import { useEffect, useState } from "react";

/**
 * Tracks the visible height, which shrinks when the on-screen keyboard opens
 * (iOS keeps the layout viewport, so CSS units alone cannot see it).
 */
export function useViewportHeight() {
  const [height, setHeight] = useState(() => window.visualViewport?.height ?? window.innerHeight);
  useEffect(() => {
    const viewport = window.visualViewport;
    const update = () => {
      const next = viewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty("--app-height", `${next}px`);
      setHeight(next);
    };
    update();
    viewport?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return height;
}
