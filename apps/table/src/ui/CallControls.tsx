import { useRef } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { CallControls as Controls } from "../design/astarion";
import type { MicHandlers } from "../design/astarion";

/**
 * How the microphone behaves: `call` toggles an open call mic, `hold` is hold-to-talk
 * (slide left to cancel; Space or Enter on a keyboard, Escape cancels), `none` has no mic.
 */
export type MicMode = "call" | "hold" | "none";

type MicProps = {
  mode: MicMode;
  /** Open: an ink fill with a halo. Otherwise muted: an outline and the slashed glyph in danger. */
  open: boolean;
  /** Hold-to-talk at rest: filled and ready. */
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

/** Hold-to-talk: press and hold, slide left to cancel; Space or Enter on a keyboard, Escape cancels. */
function holdHandlers({ held, onPress, onRelease, onCancel, onCancelling }: MicProps, origin: { current: number | null }): MicHandlers {
  return {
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
    "aria-describedby": "talk-hint",
  };
}

/** Write, microphone, hang up: the three controls of the live table, directly on the ground. */
export function CallControls({ mic, onWrite, onHangUp, writeBadge }: { mic: MicProps; onWrite: () => void; onHangUp: () => void; writeBadge?: boolean }) {
  const origin = useRef<number | null>(null);
  const hold = mic.mode === "hold";
  return (
    <>
      <Controls
        muted={!mic.open && !mic.ready}
        typeLabel={writeBadge ? "Escribir · tenés un borrador" : "Escribir"}
        onType={onWrite}
        onHangUp={onHangUp}
        micLabel={mic.label}
        micPressed={hold ? mic.held : mic.mode === "call" ? mic.open : undefined}
        micDisabled={mic.disabled}
        onToggleMic={hold ? undefined : mic.onTap}
        micHandlers={hold ? holdHandlers(mic, origin) : undefined}
      />
      {hold && <span id="talk-hint" className="visually-hidden">Mantené Espacio o Enter para hablar; Escape cancela.</span>}
    </>
  );
}
