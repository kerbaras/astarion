import { useEffect, useRef } from "react";
import { Accelerometer } from "expo-sensors";
import { GravityFilter, ShakeDetector } from "@astarion/table/shake";

/** Expo reports acceleration in g. */
const G = 9.81;
const SAMPLE_MS = 20;

/** Calls `onShake` on a deliberate shake of the phone while `enabled`. */
export function useShake(enabled: boolean, onShake: () => void) {
  const callback = useRef(onShake);
  useEffect(() => {
    callback.current = onShake;
  });

  useEffect(() => {
    if (!enabled) return;
    let subscription: { remove: () => void } | undefined;
    let stopped = false;
    void Accelerometer.isAvailableAsync().then((available) => {
      if (!available || stopped) return;
      const detector = new ShakeDetector();
      const gravity = new GravityFilter();
      Accelerometer.setUpdateInterval(SAMPLE_MS);
      subscription = Accelerometer.addListener(({ x, y, z }) => {
        const [lx, ly, lz] = gravity.sample(x * G, y * G, z * G);
        if (detector.sample(lx, ly, lz, Date.now())) callback.current();
      });
    });
    return () => {
      stopped = true;
      subscription?.remove();
    };
  }, [enabled]);
}
