import { useEffect, useRef } from "react";
import { ShakeDetector } from "../dice/shake";

/** Calls `onShake` on a deliberate shake while `enabled`. */
export function useShake(enabled: boolean, onShake: () => void) {
  const callback = useRef(onShake);
  callback.current = onShake;

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || !("DeviceMotionEvent" in window)) return;
    const detector = new ShakeDetector();
    const handle = ({ acceleration, accelerationIncludingGravity, timeStamp }: DeviceMotionEvent) => {
      const sample = acceleration?.x != null ? acceleration : accelerationIncludingGravity;
      if (sample?.x == null || sample.y == null || sample.z == null) return;
      // Without gravity-free data, z carries ~9.8 m/s² at rest; the detector keys on direction flips.
      if (detector.sample(sample.x, sample.y, acceleration?.x != null ? sample.z : 0, timeStamp)) callback.current();
    };
    window.addEventListener("devicemotion", handle);
    return () => window.removeEventListener("devicemotion", handle);
  }, [enabled]);
}
