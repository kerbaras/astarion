import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, StyleSheet, Text, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { DiceThrow, dieShape } from "@astarion/table/dice-throw";
import { color, font } from "../design/tokens";

const DIE_PX = 76;
/** How long the landed dice stay on screen before they fade. */
const SHOW_MS = 1600;
const FADE_MS = 300;
/** Longest the dice tumble waiting for the table's roll before they give up. */
const WAIT_MS = 15_000;
const BOUNCE_BUZZ_MS = 70;

export type ThrowStart = {
  sides: number;
  count: number;
  /** The rolled faces when they are known already; otherwise `land` gives them later. */
  faces?: readonly number[];
  kept?: number;
};

type Run = { id: number; sides: number; count: number };
type Landing = { faces: readonly number[]; kept?: number };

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
  const landing = useRef<Landing | null>(null);

  const start = useCallback(({ sides, count, faces, kept }: ThrowStart) => {
    if (reduceMotion) return false;
    toss.current = null;
    landing.current = faces ? { faces, kept } : null;
    setRun({ id: ++nextId.current, sides, count });
    return true;
  }, [reduceMotion]);

  const land = useCallback((faces: readonly number[], kept?: number) => {
    landing.current = { faces, kept };
    toss.current?.land(faces, kept);
  }, []);

  const cancel = useCallback(() => setRun(null), []);

  const attach = useCallback((throwing: DiceThrow | null) => {
    toss.current = throwing;
    if (throwing && landing.current) throwing.land(landing.current.faces, landing.current.kept);
  }, []);

  return useMemo(() => ({
    start, land, cancel, active: Boolean(run),
    layer: run && <DiceLayer key={run.id} run={run} onThrow={attach} onDone={cancel} />,
  }), [start, land, cancel, run, attach]);
}

export type DiceToss = ReturnType<typeof useDiceThrow>;

const radians = (value: Animated.Value) =>
  value.interpolate({ inputRange: [-1000, 1000], outputRange: ["-1000rad", "1000rad"], extrapolate: "extend" });

function DiceLayer({ run, onThrow, onDone }: { run: Run; onThrow: (throwing: DiceThrow | null) => void; onDone: () => void }) {
  const { width, height } = useWindowDimensions();
  const [dice] = useState(() => Array.from({ length: run.count }, () => ({
    position: new Animated.ValueXY({ x: -DIE_PX, y: -DIE_PX }),
    angle: new Animated.Value(0),
    labelAngle: new Animated.Value(0),
  })));
  const [faces, setFaces] = useState<{ face: number; kept: boolean }[]>([]);
  const [opacity] = useState(() => new Animated.Value(1));
  const [throwing] = useState(() => new DiceThrow({ width, height, sides: run.sides, count: run.count, size: DIE_PX }));
  useEffect(() => throwing.resize(width, height), [throwing, width, height]);

  useEffect(() => {
    onThrow(throwing);
    let frame = 0, last = Date.now(), lastBuzz = 0;
    let fade: ReturnType<typeof setTimeout> | undefined;
    const leave = () => Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }).start(onDone);
    const giveUp = setTimeout(leave, WAIT_MS);
    const draw = () => {
      const now = Date.now();
      const bounces = throwing.step((now - last) / 1000);
      last = now;
      if (bounces && now - lastBuzz > BOUNCE_BUZZ_MS) {
        lastBuzz = now;
        void Haptics.selectionAsync();
      }
      throwing.dice.forEach((die, index) => {
        dice[index].position.setValue({ x: die.x - DIE_PX / 2, y: die.y - DIE_PX / 2 });
        dice[index].angle.setValue(die.angle);
        dice[index].labelAngle.setValue(die.labelAngle);
      });
      const shown = throwing.dice.map((die) => ({ face: die.face, kept: die.kept || !throwing.settled }));
      setFaces((before) => (before.length === shown.length && before.every((entry, index) =>
        entry.face === shown[index].face && entry.kept === shown[index].kept) ? before : shown));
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
  }, [throwing, dice, opacity, onThrow, onDone]);

  const shape = dieShape(run.sides);
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity }]} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {dice.map((die, index) => (
        <Animated.View key={index} style={[styles.die, { opacity: faces[index]?.kept === false ? 0.4 : 1,
          transform: die.position.getTranslateTransform() }]}>
          <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: radians(die.angle) }] }]}>
            <Svg width={DIE_PX} height={DIE_PX} viewBox="0 0 24 24">
              <Path d={shape.outline} fill={color.surface2} stroke={color.ink} strokeWidth={1} strokeLinejoin="round" />
              {shape.facets.map((facet) => (
                <Path key={facet} d={facet} fill="none" stroke={color.ink2} strokeWidth={0.5} strokeLinejoin="round" />
              ))}
            </Svg>
          </Animated.View>
          <Animated.View style={[StyleSheet.absoluteFill, styles.center, { transform: [{ rotate: radians(die.labelAngle) }] }]}>
            <Text style={styles.face}>{faces[index]?.face ?? ""}</Text>
          </Animated.View>
        </Animated.View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  die: { position: "absolute", top: 0, left: 0, width: DIE_PX, height: DIE_PX },
  center: { alignItems: "center", justifyContent: "center" },
  face: { fontFamily: font.monoMedium, fontSize: 22, lineHeight: 26, color: color.ink, fontVariant: ["tabular-nums"] },
});

