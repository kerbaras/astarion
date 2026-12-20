import { useEffect, useRef, useState } from "react";
import { drawAura } from "./aura";
import type { AuraHandle, AuraState } from "./aura";

export type { AuraState };

/** Ciro, the largest thing on the table. The still ring shows until WebGL draws, and stays when it cannot. */
export function Aura({ state, compact }: { state: AuraState; compact?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<AuraHandle | null>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const color = getComputedStyle(element).getPropertyValue("--narrator").trim();
    handle.current = drawAura(element, state, color);
    setDrawn(Boolean(handle.current));
    return () => {
      handle.current?.stop();
      handle.current = null;
    };
    // The canvas is drawn once; state changes go through `set`.
  }, []);

  useEffect(() => handle.current?.set(state), [state]);

  return (
    <div className={`m-aura table-aura${compact ? " is-compact" : ""}`} aria-hidden="true">
      <div className="m-aura__grid" />
      {!drawn && <div className="m-aura__still" />}
      {/* Twice the CSS size of the largest Aura, so it stays sharp at either size. */}
      <canvas ref={canvas} width={660} height={660} />
    </div>
  );
}
