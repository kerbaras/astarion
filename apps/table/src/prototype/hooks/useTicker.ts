import { useEffect, useState } from "react";

/** Whole seconds since `running` turned on or `restart` changed; zero while stopped. */
export function useTicker(running: boolean, restart?: unknown) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!running) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running, restart]);
  return seconds;
}

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
