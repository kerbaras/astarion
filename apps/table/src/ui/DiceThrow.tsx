import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { DiceThrow, dieShape } from "../dice/throw";
import type { DiceGroup, LandedGroup } from "../dice/throw";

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
  /** Runs once the dice come to rest on their faces. */
  onSettled?: () => void;
};

type Run = { id: number; groups: readonly DiceGroup[]; leaving?: boolean };

/** Dice thrown across the whole screen. `start` returns false when the player asked for reduced motion. */
export function useDiceThrow() {
  const [run, setRun] = useState<Run | null>(null);
  const nextId = useRef(0);
  const toss = useRef<DiceThrow | null>(null);
  const landing = useRef<readonly LandedGroup[] | null>(null);
  const settled = useRef<(() => void) | undefined>(undefined);

  const start = useCallback(({ groups, landing: landed, onSettled }: ThrowStart) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    toss.current = null;
    landing.current = landed ?? null;
    settled.current = onSettled;
    setRun({ id: ++nextId.current, groups });
    return true;
  }, []);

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
  const onSettled = useCallback(() => settled.current?.(), []);

  return useMemo(() => ({
    start, land, cancel, active: Boolean(run && !run.leaving),
    layer: run && <DiceLayer key={run.id} run={run} onThrow={attach} onSettled={onSettled} onDone={done} />,
  }), [start, land, cancel, done, run, attach, onSettled]);
}

export type DiceToss = ReturnType<typeof useDiceThrow>;

type Shown = { id: number; sides: number };
const sameDice = (shown: readonly Shown[], dice: readonly Shown[]) =>
  shown.length === dice.length && shown.every((die, index) => die.id === dice[index].id);

function DiceLayer({ run, onThrow, onSettled, onDone }: {
  run: Run;
  onThrow: (throwing: DiceThrow | null) => void;
  onSettled: () => void;
  onDone: () => void;
}) {
  const nodes = useRef(new Map<number, HTMLDivElement>());
  const [throwing] = useState(() => new DiceThrow({ width: innerWidth, height: innerHeight, groups: run.groups }));
  const [shown, setShown] = useState<readonly Shown[]>([]);
  const [settledLeaving, setLeaving] = useState(false);
  const leaving = settledLeaving || Boolean(run.leaving);

  useEffect(() => {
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
      // A landing can bring dice the throw lacked: render them before placing them.
      setShown((before) => (sameDice(before, throwing.dice) ? before : throwing.dice.map(({ id, sides }) => ({ id, sides }))));
      const half = throwing.size / 2;
      for (const die of throwing.dice) {
        const node = nodes.current.get(die.id);
        if (!node) continue;
        node.style.transform = `translate3d(${die.x - half}px, ${die.y - half}px, 0)`;
        (node.firstElementChild as SVGElement).style.transform = `rotate(${die.angle}rad)`;
        const face = node.lastElementChild as HTMLElement;
        face.style.transform = `rotate(${die.labelAngle}rad)`;
        if (face.textContent !== die.label) face.textContent = die.label;
        node.classList.toggle("is-dropped", !die.kept && throwing.settled);
      }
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
  }, [throwing, onThrow, onSettled]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(onDone, FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving, onDone]);

  return (
    <div className={`dice-throw${leaving ? " is-leaving" : ""}`} style={{ "--die": `${throwing.size}px` } as CSSProperties} aria-hidden="true">
      {shown.map(({ id, sides }) => {
        const shape = dieShape(sides);
        return (
          <div key={id} className="dice-throw__die" ref={(node) => { if (node) nodes.current.set(id, node); else nodes.current.delete(id); }}>
            <svg className="dice-throw__art" viewBox="0 0 24 24">
              <path className="dice-throw__body" d={shape.outline} />
              {shape.facets.map((facet) => <path key={facet} className="dice-throw__facet" d={facet} />)}
            </svg>
            <span className="dice-throw__face" />
          </div>
        );
      })}
    </div>
  );
}
