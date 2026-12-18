import { useEffect, useState } from "react";

/**
 * Gives focus back to the control that opened a dialog once it closes. Openers pass
 * themselves as `trigger`, because a tap does not focus a button on Safari; without
 * one, it falls back to whatever had focus when the dialog first rendered.
 */
export function useReturnFocus(trigger?: HTMLElement) {
  const [fallback] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      const target = trigger?.isConnected ? trigger : fallback;
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    },
    [trigger, fallback],
  );
}
