import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DiceThrow, dieShape } from "../dice/throw";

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
  /** Runs once the dice come to rest on their faces. */
  onSettled?: () => void;
};

type Run = { id: number; sides: number; count: number };

/** Dice thrown across the whole screen. `start` returns false when the player asked for reduced motion. */
export function useDiceThrow() {
  const [run, setRun] = useState<Run | null>(null);
  const nextId = useRef(0);
  const toss = useRef<DiceThrow | null>(null);
  const landing = useRef<{ faces: readonly number[]; kept?: number } | null>(null);
  const settled = useRef<(() => void) | undefined>(undefined);

  const start = useCallback(({ sides, count, faces, kept, onSettled }: ThrowStart) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    toss.current = null;
    landing.current = faces ? { faces, kept } : null;
    settled.current = onSettled;
    setRun({ id: ++nextId.current, sides, count });
    return true;
  }, []);

  const land = useCallback((faces: readonly number[], kept?: number) => {
    landing.current = { faces, kept };
    toss.current?.land(faces, kept);
  }, []);

  const cancel = useCallback(() => setRun(null), []);

  const attach = useCallback((throwing: DiceThrow | null) => {
    toss.current = throwing;
    if (throwing && landing.current) throwing.land(landing.current.faces, landing.current.kept);
  }, []);
  const onSettled = useCallback(() => settled.current?.(), []);

  return useMemo(() => ({
    start, land, cancel, active: Boolean(run),
    layer: run && <DiceLayer key={run.id} run={run} onThrow={attach} onSettled={onSettled} onDone={cancel} />,
  }), [start, land, cancel, run, attach, onSettled]);
}

export type DiceToss = ReturnType<typeof useDiceThrow>;

function DiceLayer({ run, onThrow, onSettled, onDone }: {
  run: Run;
  onThrow: (throwing: DiceThrow | null) => void;
  onSettled: () => void;
  onDone: () => void;
}) {
  const dice = useRef<(HTMLDivElement | null)[]>([]);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const throwing = new DiceThrow({ width: innerWidth, height: innerHeight, sides: run.sides, count: run.count, size: DIE_PX });
    onThrow(throwing);
    const onResize = () => throwing.resize(innerWidth, innerHeight);
    addEventListener("resize", onResize);

    let frame = 0, last = performance.now(), lastBuzz = 0;
    let fade: number | undefined;
    // Frames can stop (a hidden tab) while timers still run: give up, and let a roll already made show.
    const giveUp = window.setTimeout(() => {
      onSettled();
      setLeaving(true);
    }, WAIT_MS);
    const draw = (now: number) => {
      const bounces = throwing.step((now - last) / 1000);
      last = now;
      if (bounces && now - lastBuzz > BOUNCE_BUZZ_MS) {
        lastBuzz = now;
        navigator.vibrate?.(8);
      }
      throwing.dice.forEach((die, index) => {
        const node = dice.current[index];
        if (!node) return;
        node.style.transform = `translate3d(${die.x - DIE_PX / 2}px, ${die.y - DIE_PX / 2}px, 0)`;
        (node.firstElementChild as SVGElement).style.transform = `rotate(${die.angle}rad)`;
        const face = node.lastElementChild as HTMLElement;
        face.style.transform = `rotate(${die.labelAngle}rad)`;
        if (face.textContent !== String(die.face)) face.textContent = String(die.face);
        node.classList.toggle("is-dropped", !die.kept && throwing.settled);
      });
      if (!throwing.settled) {
        frame = requestAnimationFrame(draw);
        return;
      }
      clearTimeout(giveUp);
      navigator.vibrate?.(30);
      onSettled();
      fade = window.setTimeout(() => setLeaving(true), SHOW_MS);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(giveUp);
      clearTimeout(fade);
      removeEventListener("resize", onResize);
      onThrow(null);
    };
  }, [run, onThrow, onSettled]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(onDone, FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving, onDone]);

  const shape = dieShape(run.sides);
  return (
    <div className={`dice-throw${leaving ? " is-leaving" : ""}`} aria-hidden="true">
      {Array.from({ length: run.count }, (_, index) => (
        <div key={index} className="dice-throw__die" ref={(node) => { dice.current[index] = node; }}>
          <svg className="dice-throw__art" viewBox="0 0 24 24">
            <path className="dice-throw__body" d={shape.outline} />
            {shape.facets.map((facet) => <path key={facet} className="dice-throw__facet" d={facet} />)}
          </svg>
          <span className="dice-throw__face" />
        </div>
      ))}
    </div>
  );
}
