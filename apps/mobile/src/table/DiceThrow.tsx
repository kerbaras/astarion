import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, StyleSheet, Text, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { DiceThrow, dieShape } from "@astarion/table/dice-throw";
import type { DiceGroup, LandedGroup } from "@astarion/table/dice-throw";
import { color, font } from "../design/tokens";

/** How long the landed dice stay on screen before they fade. */
const SHOW_MS = 1600;
const FADE_MS = 300;
/** Longest the dice tumble waiting for the table's roll before they give up. */
const WAIT_MS = 15_000;
const BOUNCE_BUZZ_MS = 70;

export type ThrowStart = {
  groups: readonly DiceGroup[];
  /** The rolled faces when they are known already; otherwise `land` gives them later. */
  landing?: readonly LandedGroup[];
};

type Run = { id: number; groups: readonly DiceGroup[]; leaving?: boolean };

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => subscription.remove();
  }, []);
  return reduce;
}

/** Dice thrown across the whole screen. `start` returns false when the player asked for reduced motion. */
export function useDiceThrow() {
  const reduceMotion = useReduceMotion();
  const [run, setRun] = useState<Run | null>(null);
  const nextId = useRef(0);
  const toss = useRef<DiceThrow | null>(null);
  const landing = useRef<readonly LandedGroup[] | null>(null);

  const start = useCallback(({ groups, landing: landed }: ThrowStart) => {
    if (reduceMotion) return false;
    toss.current = null;
    landing.current = landed ?? null;
    setRun({ id: ++nextId.current, groups });
    return true;
  }, [reduceMotion]);

  const land = useCallback((landed: readonly LandedGroup[]) => {
    landing.current = landed;
    toss.current?.land(landed);
  }, []);

  const cancel = useCallback(() => setRun((run) => run && { ...run, leaving: true }), []);
  const done = useCallback(() => setRun(null), []);

  const attach = useCallback((throwing: DiceThrow | null) => {
    toss.current = throwing;
    if (throwing && landing.current) throwing.land(landing.current);
  }, []);

  return useMemo(() => ({
    start, land, cancel, active: Boolean(run && !run.leaving),
    layer: run && <DiceLayer key={run.id} run={run} onThrow={attach} onDone={done} />,
  }), [start, land, cancel, done, run, attach]);
}

export type DiceToss = ReturnType<typeof useDiceThrow>;

const radians = (value: Animated.Value) =>
  value.interpolate({ inputRange: [-1000, 1000], outputRange: ["-1000rad", "1000rad"], extrapolate: "extend" });

type Shown = {
  id: number; sides: number; label: string; dropped: boolean;
  position: Animated.ValueXY; angle: Animated.Value; labelAngle: Animated.Value;
};

function DiceLayer({ run, onThrow, onDone }: { run: Run; onThrow: (throwing: DiceThrow | null) => void; onDone: () => void }) {
  const { width, height } = useWindowDimensions();
  const [throwing] = useState(() => new DiceThrow({ width, height, groups: run.groups }));
  const [shown, setShown] = useState<readonly Shown[]>([]);
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => throwing.resize(width, height), [throwing, width, height]);
  const leave = useCallback(
    () => Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(onDone),
    [opacity, onDone],
  );
  useEffect(() => {
    if (run.leaving) leave();
  }, [run.leaving, leave]);

  useEffect(() => {
    onThrow(throwing);
    let frame = 0, last = Date.now(), lastBuzz = 0;
    let fade: ReturnType<typeof setTimeout> | undefined;
    const giveUp = setTimeout(leave, WAIT_MS);
    const draw = () => {
      const now = Date.now();
      const bounces = throwing.step((now - last) / 1000);
      last = now;
      if (bounces && now - lastBuzz > BOUNCE_BUZZ_MS) {
        lastBuzz = now;
        void Haptics.selectionAsync();
      }
      const half = throwing.size / 2;
      // Animated values carry the motion; a render happens only when a die joins, leaves or shows another face.
      setShown((before) => {
        let changed = before.length !== throwing.dice.length;
        const next = throwing.dice.map((die, index) => {
          const old = before.find((entry) => entry.id === die.id);
          const dropped = !die.kept && throwing.settled;
          const entry = old ?? {
            id: die.id, sides: die.sides, label: die.label, dropped,
            position: new Animated.ValueXY(), angle: new Animated.Value(0), labelAngle: new Animated.Value(0),
          };
          entry.position.setValue({ x: die.x - half, y: die.y - half });
          entry.angle.setValue(die.angle);
          entry.labelAngle.setValue(die.labelAngle);
          if (!old || before[index] !== old || old.label !== die.label || old.dropped !== dropped) changed = true;
          return old && (old.label !== die.label || old.dropped !== dropped) ? { ...old, label: die.label, dropped } : entry;
        });
        return changed ? next : before;
      });
      if (!throwing.settled) {
        frame = requestAnimationFrame(draw);
        return;
      }
      clearTimeout(giveUp);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      fade = setTimeout(leave, SHOW_MS);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(giveUp);
      clearTimeout(fade);
      onThrow(null);
    };
  }, [throwing, onThrow, leave]);

  const size = throwing.size;
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity }]} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {shown.map((die) => {
        const shape = dieShape(die.sides);
        return (
          <Animated.View key={die.id} style={[styles.die, { width: size, height: size, opacity: die.dropped ? 0.4 : 1,
            transform: die.position.getTranslateTransform() }]}>
            <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: radians(die.angle) }] }]}>
              <Svg width={size} height={size} viewBox="0 0 24 24">
                <Path d={shape.outline} fill={color.surface2} stroke={color.ink} strokeWidth={1} strokeLinejoin="round" />
                {shape.facets.map((facet) => (
                  <Path key={facet} d={facet} fill="none" stroke={color.ink2} strokeWidth={0.5} strokeLinejoin="round" />
                ))}
              </Svg>
            </Animated.View>
            <Animated.View style={[StyleSheet.absoluteFill, styles.center, { transform: [{ rotate: radians(die.labelAngle) }] }]}>
              <Text style={[styles.face, { fontSize: Math.round(size * 0.29), lineHeight: Math.round(size * 0.34) }]}>{die.label}</Text>
            </Animated.View>
          </Animated.View>
        );
      })}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  die: { position: "absolute", top: 0, left: 0 },
  center: { alignItems: "center", justifyContent: "center" },
  face: { fontFamily: font.monoMedium, color: color.ink, fontVariant: ["tabular-nums"] },
});
