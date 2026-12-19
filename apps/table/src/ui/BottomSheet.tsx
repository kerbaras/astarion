import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";

type Props = {
  label: string;
  /** The header's name block; defaults to the label as the sheet title. */
  head?: ReactNode;
  lead?: ReactNode;
  className?: string;
  full?: boolean;
  /** Opens over another sheet: its scrim stays clear so the screen does not darken twice. */
  nested?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

/** A sheet over the story: grab handle, flat scrim, one surface step up. Tapping the scrim or Escape closes it. */
export function BottomSheet({ label, head, lead, className, full, nested, onClose, children, footer }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    // Escape closes only the sheet on top, never one under the handout viewer.
    const onKey = (event: KeyboardEvent) => {
      const layer = ref.current?.parentElement;
      if (event.key === "Escape" && layer && [...document.querySelectorAll(".sheet-layer, .viewer")].at(-1) === layer) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={`sheet-layer${nested ? " is-nested" : ""}`}>
      <div className="a-scrim sheet-scrim" onClick={onClose} aria-hidden />
      <section
        ref={ref}
        className={`a-sheet sheet${full ? " is-full" : ""}${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        <div className="a-sheet__grab" aria-hidden />
        <header className="a-sheet__head">
          {lead}
          <div className="a-sheet__name">{head ?? <h2 className="a-title">{label}</h2>}</div>
          <button type="button" className="a-iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="close" />
          </button>
        </header>
        <div className="a-sheet__body sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </section>
    </div>
  );
}

/** A sheet title with the small line above it that says what kind of thing it is. */
export function SheetHead({ kicker, title }: { kicker?: string; title: string }) {
  return (
    <>
      {kicker && <p className="a-label sheet-kicker">{kicker}</p>}
      <h2 className="a-title">{title}</h2>
    </>
  );
}

export type Info = { eyebrow?: string; title: string; body: string; action?: { label: string; run: () => void } };

export function InfoSheet({ info, nested, onClose }: { info: Info; nested?: boolean; onClose: () => void }) {
  return (
    <BottomSheet label={info.title} head={<SheetHead kicker={info.eyebrow} title={info.title} />} className="info-sheet" nested={nested} onClose={onClose}
      footer={info.action && (
        <button type="button" className="a-btn a-btn--primary a-btn--block" onClick={() => { info.action!.run(); onClose(); }}>
          {info.action.label}
        </button>
      )}>
      <p className="t-body">{info.body}</p>
    </BottomSheet>
  );
}
