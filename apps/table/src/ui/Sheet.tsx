import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";

type Props = {
  label: string;
  /** The heading; defaults to the label. */
  title?: ReactNode;
  /** A mono count beside the title, as in "La mesa 5". */
  count?: number;
  /** A small mono line above the title that says what kind of thing this is. */
  kicker?: ReactNode;
  lead?: ReactNode;
  /** A sheet that asks for something, like a roll, has no close icon; the scrim and Escape still put it away. */
  closable?: boolean;
  className?: string;
  /** Opens over another sheet: its scrim stays clear so the table does not darken twice. */
  nested?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

/** A temporary layer from the bottom over a scrim, sized to its content and never past 88% of the screen. */
export function Sheet({ label, title, count, kicker, lead, closable = true, className, nested, onClose, children, footer }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    // Escape closes only the layer on top.
    const onKey = (event: KeyboardEvent) => {
      const layer = ref.current?.parentElement;
      if (event.key === "Escape" && layer && [...document.querySelectorAll(".sheet-layer, .viewer")].at(-1) === layer) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={`sheet-layer${nested ? " is-nested" : ""}`}>
      <div className="m-scrim" onClick={onClose} aria-hidden="true" />
      <section ref={ref} className={`m-sheet sheet${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <div className="m-sheet__grab" aria-hidden="true" />
        <header className={`m-sheet__head${lead ? " has-lead" : ""}${kicker ? " has-kicker" : ""}`}>
          {lead}
          <div className="sheet-name">
            {kicker && <p className="m-label sheet-kicker">{kicker}</p>}
            <h2 className="m-sheet__title">{title ?? label}{count !== undefined && <small>{count}</small>}</h2>
          </div>
          {closable && (
            <button type="button" className="m-iconbtn" onClick={onClose} aria-label="Cerrar">
              <Icon name="close" />
            </button>
          )}
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </section>
    </div>
  );
}

export type Info = { eyebrow?: string; title: string; body: string; action?: { label: string; run: () => void } };

export function InfoSheet({ info, nested, onClose }: { info: Info; nested?: boolean; onClose: () => void }) {
  return (
    <Sheet label={info.title} kicker={info.eyebrow} nested={nested} onClose={onClose}
      footer={info.action && (
        <button type="button" className="m-btn m-btn--primary m-btn--block" onClick={() => { info.action!.run(); onClose(); }}>
          {info.action.label}
        </button>
      )}>
      <p className="sheet-text">{info.body}</p>
    </Sheet>
  );
}

/** A section label inside a sheet, with an optional "Qué es" link beside it. */
export function SheetSection({ children, info, onInfo }: { children: ReactNode; info?: { title: string; body: string }; onInfo?: (info: Info) => void }) {
  return (
    <h3 className="m-label sheet-section">
      <span>{children}</span>
      {info && onInfo && (
        <button type="button" className="section-link" onClick={() => onInfo(info)} aria-label={`Qué es: ${info.title}`}>Qué es</button>
      )}
    </h3>
  );
}
