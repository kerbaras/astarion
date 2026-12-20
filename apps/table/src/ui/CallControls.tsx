import { useRef } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { Icon } from "../design/Icon";

/**
 * How the microphone behaves: `call` toggles an open call mic, `hold` is hold-to-talk
 * (slide left to cancel; Space or Enter on a keyboard, Escape cancels), `none` has no mic.
 */
export type MicMode = "call" | "hold" | "none";

type MicProps = {
  mode: MicMode;
  /** Open: an ink fill with a halo. Otherwise muted: an outline and the slashed glyph in alert. */
  open: boolean;
  /** Hold-to-talk at rest: filled, ready, without the halo. */
  ready?: boolean;
  label: string;
  disabled?: boolean;
  held: boolean;
  onTap: () => void;
  onPress: () => void;
  onRelease: () => void;
  onCancel: () => void;
  onCancelling: (on: boolean) => void;
};

const CANCEL_PX = 72;

export function Mic({ mode, open, ready, label, disabled, held, onTap, onPress, onRelease, onCancel, onCancelling }: MicProps) {
  const origin = useRef<number | null>(null);
  const gestures = mode === "hold"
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
  const muted = !open && !ready;
  return (
    <>
      <button type="button" className={`m-mic${muted ? " m-mic--muted" : ""}${open ? " is-open" : " is-quiet"}`} disabled={disabled}
        aria-label={label} aria-pressed={mode === "hold" ? held : mode === "call" ? open : undefined}
        aria-describedby={mode === "hold" ? "talk-hint" : undefined} {...gestures}>
        <Icon name={muted ? "mic-off" : "mic"} />
      </button>
      {mode === "hold" && <span id="talk-hint" className="visually-hidden">Mantené Espacio o Enter para hablar; Escape cancela.</span>}
    </>
  );
}

/** Write, microphone, hang up: the three controls of the live table, directly on the ground. */
export function CallControls({ mic, onWrite, onHangUp, writeBadge }: { mic: MicProps; onWrite: () => void; onHangUp: () => void; writeBadge?: boolean }) {
  return (
    <div className="m-controls">
      <button type="button" className="m-iconbtn" onClick={onWrite} aria-label={writeBadge ? "Escribir · tenés un borrador" : "Escribir"}>
        <Icon name="keyboard" size="lg" />
        {writeBadge && <span className="pip" aria-hidden="true" />}
      </button>
      <Mic {...mic} />
      <button type="button" className="m-iconbtn m-hangup" onClick={onHangUp} aria-label="Colgar">
        <Icon name="hang-up" size="lg" />
      </button>
    </div>
  );
}
