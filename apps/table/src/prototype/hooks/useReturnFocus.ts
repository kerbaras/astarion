import { useEffect, useState } from "react";

/** Gives focus back to whatever opened a dialog once it closes. Captured during render, before the opener goes inert. */
export function useReturnFocus() {
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );
}
