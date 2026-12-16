import { useCallback, useState } from "react";
import { motionSupported, requestMotion } from "../dice/shake";

/** `ask`: iOS needs a tap to grant motion. `insecure`: browsers only send motion over HTTPS. */
export type MotionState = "on" | "ask" | "insecure" | "unsupported" | "denied";

function initial(): MotionState {
  if (typeof window === "undefined" || !("DeviceMotionEvent" in window)) return "unsupported";
  if (!motionSupported()) return "insecure";
  const permission = (DeviceMotionEvent as unknown as { requestPermission?: unknown }).requestPermission;
  return typeof permission === "function" ? "ask" : "on";
}

export function useMotion() {
  const [state, setState] = useState<MotionState>(initial);
  const enable = useCallback(async () => setState((await requestMotion()) ? "on" : "denied"), []);
  return { state, enable };
}

export type Motion = ReturnType<typeof useMotion>;
