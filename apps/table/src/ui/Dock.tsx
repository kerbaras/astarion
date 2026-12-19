import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode, RefObject } from "react";
import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";

/** What the talk control looks like and says right now. */
export type TalkFace = {
  variant?: "recording" | "busy" | "sent" | "blocked" | "aside" | "muted" | "live" | "ciro";
  icon: IconName;
  label: string;
  tone?: "now" | "narrator";
  disabled?: boolean;
};

type TalkProps = {
  face: TalkFace;
  /** Hold to talk; false when a tap is the whole gesture (a call, a roll, writing instead). */
  hold: boolean;
  held: boolean;
  onTap: () => void;
  onPress: () => void;
  onRelease: () => void;
  onCancel: () => void;
  onCancelling: (on: boolean) => void;
  ariaLabel?: string;
  pressed?: boolean;
};

const CANCEL_PX = 72;

/**
 * The 72px talk control and its one-line label. Hold to talk, slide left to cancel,
 * release to send; on a keyboard hold Space or Enter, Escape cancels.
 */
export function Talk({ face, hold, held, onTap, onPress, onRelease, onCancel, onCancelling, ariaLabel, pressed }: TalkProps) {
  const origin = useRef<number | null>(null);
  const gestures = hold
    ? {
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          origin.current = event.clientX;
          onPress();
        },
        onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
          if (origin.current !== null && held) onCancelling(origin.current - event.clientX > CANCEL_PX);
        },
        onPointerUp: () => {
          origin.current = null;
          onRelease();
        },
        onPointerCancel: () => {
          origin.current = null;
          onCancel();
        },
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          if ((event.key === " " || event.key === "Enter") && !event.repeat) {
            event.preventDefault();
            onPress();
          }
          if (event.key === "Escape" && held) {
            event.preventDefault();
            onCancel();
          }
        },
        onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => {
          if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            onRelease();
          }
        },
        onBlur: () => held && onCancel(),
        onContextMenu: (event: MouseEvent) => event.preventDefault(),
      }
    : { onClick: onTap };

  return (
    <div className="a-dock__talk">
      <div className="a-dock__well">
        <button
          type="button"
          className={`a-talk${face.variant ? ` a-talk--${face.variant}` : ""}`}
          disabled={face.disabled}
          aria-label={ariaLabel ?? face.label}
          aria-pressed={pressed ?? (hold ? held : undefined)}
          aria-describedby={hold ? "talk-hint" : undefined}
          {...gestures}
        >
          <Icon name={face.icon} size="lg" />
        </button>
      </div>
      <span className={`a-dock__label dock-label${face.tone ? ` a-dock__label--${face.tone}` : ""}`} aria-live="polite">
        {face.label}
      </span>
      <span className="a-dock__label dock-label dock-probe" data-probe aria-hidden>
        {face.label}
      </span>
      {hold && <span id="talk-hint" className="visually-hidden">Mantené Espacio o Enter para hablar; Escape cancela.</span>}
    </div>
  );
}

type SideProps = { icon: IconName; label: string; ariaLabel?: string; onClick: () => void; disabled?: boolean; badge?: boolean };

export function DockSide({ icon, label, ariaLabel, onClick, disabled, badge }: SideProps) {
  return (
    <div className="a-dock__side">
      <button type="button" className="a-iconbtn a-iconbtn--outlined" onClick={onClick} disabled={disabled} aria-label={ariaLabel ?? label}>
        <Icon name={icon} />
        {badge && <span className="pip" aria-hidden />}
      </button>
      <span className="dock-label" aria-hidden>{label}</span>
      <span className="dock-label dock-probe" data-probe aria-hidden>{label}</span>
    </div>
  );
}

/** The thumb row: Personaje, the talk control, Escribir (Colgar in a call). Nothing stacks above it. */
export function Dock({ clock, children }: { clock?: number | null; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const labels = useLabelsFit(ref);
  return (
    <footer ref={ref} className={`a-dock dock${labels ? "" : " is-bare"}`}>
      {clock != null && <span className="a-dock__clock" style={{ width: `${clock * 100}%` }} aria-hidden />}
      {children}
    </footer>
  );
}

/** Seconds since `running` turned on. */
export function useElapsed(running: boolean) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) return setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  return elapsed;
}

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * Whether every dock label fits its column at the text size actually rendered. Enlarged
 * text does not trip `em` media queries, so the dock measures hidden copies of its labels
 * and drops them all, before the controls ever shrink.
 */
function useLabelsFit(ref: RefObject<HTMLElement | null>) {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const dock = ref.current;
    if (!dock || typeof ResizeObserver === "undefined") return;
    const probes = () => Array.from(dock.querySelectorAll<HTMLElement>("[data-probe]"));
    const measure = () => setFits(probes().every((probe) => probe.offsetWidth <= (probe.parentElement?.clientWidth ?? 0)));
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    for (const probe of probes()) observer.observe(probe);
    measure();
    return () => observer.disconnect();
  }, [ref]);
  return fits;
}
