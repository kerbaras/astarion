import { createContext, useContext, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Button, Label, Sheet as Panel } from "../design/astarion";

type Props = {
  label: string;
  /** The heading; defaults to the label. */
  title?: string;
  /** A mono count beside the title, as in "La mesa 5". */
  count?: number;
  /** A mono line above the title that says what kind of thing this is. */
  kicker?: ReactNode;
  /** A header of the sheet's own, such as the character's disc and name. */
  header?: ReactNode;
  /** A sheet that asks for something, like a roll, has no close button and its scrim takes no tap. */
  closable?: boolean;
  /** Distance from the top of the screen, for a tall sheet. */
  top?: number;
  className?: string;
  /** Opens over another sheet: its scrim stays clear so the table does not darken twice. */
  nested?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

const Docked = createContext(false);

/** Sheets inside it are docked in the desktop side panel: in place, with no scrim, and the panel's header for a title. */
export const DockedSheets = Docked.Provider;
export const useDocked = () => useContext(Docked);

/** A temporary layer from the bottom over a scrim. Escape and the back gesture close the one on top. */
export function Sheet({ label, title, count, kicker, header, closable = true, top, className, nested, onClose, children, footer }: Props) {
  const ref = useRef<HTMLElement>(null);
  const docked = useDocked();
  useEffect(() => {
    if (docked) return;
    const previous = document.activeElement;
    const covered = document.querySelector(".viewer");
    if (!covered && !ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, [docked]);
  useEffect(() => {
    if (docked) return;
    const onKey = (event: KeyboardEvent) => {
      const layer = ref.current?.parentElement;
      if (event.key === "Escape" && layer && [...document.querySelectorAll(".sheet-layer, .viewer")].at(-1) === layer) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [docked, onClose]);

  if (docked) {
    return (
      <section ref={ref} className={`dock-sheet${className ? ` ${className}` : ""}`} aria-label={label}>
        {header}
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </section>
    );
  }

  const standard = closable && !kicker && !header;
  return (
    <div className={`sheet-layer${nested ? " is-nested" : ""}`}>
      <Panel sheetRef={ref} label={label} title={standard ? title ?? label : undefined} count={standard ? count : undefined} top={top}
        onClose={closable ? onClose : undefined} className={`sheet${className ? ` ${className}` : ""}`}>
        {!standard && (header ?? (
          <div className="sheet-head">
            {kicker && <Label>{kicker}</Label>}
            <h1 className="sheet-title">{title ?? label}</h1>
          </div>
        ))}
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </Panel>
    </div>
  );
}

export type Info = { eyebrow?: string; title: string; body: string; action?: { label: string; run: () => void } };

export function InfoSheet({ info, nested, onClose }: { info: Info; nested?: boolean; onClose: () => void }) {
  return (
    <Sheet label={info.title} nested={nested} onClose={onClose}
      footer={info.action && <Button size="lg" onClick={() => { info.action!.run(); onClose(); }}>{info.action.label}</Button>}>
      <p className="sheet-text">{info.body}</p>
    </Sheet>
  );
}

/** A section label inside a sheet, with an optional "Qué es" link beside it. */
export function SheetSection({ children, info, onInfo }: { children: ReactNode; info?: { title: string; body: string }; onInfo?: (info: Info) => void }) {
  return (
    <div className="sheet-section">
      <Label as="h2">{children}</Label>
      {info && onInfo && <button type="button" className="section-link" onClick={() => onInfo(info)} aria-label={`Qué es: ${info.title}`}>Qué es</button>}
    </div>
  );
}
