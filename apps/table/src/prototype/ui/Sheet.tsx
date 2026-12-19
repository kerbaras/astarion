import { type ReactNode, useEffect, useRef } from "react";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { Icon } from "../../design/Icon";

type Props = {
  label: string;
  /** The header's name block; defaults to the label as the sheet title. */
  head?: ReactNode;
  lead?: ReactNode;
  /** Nested sheets go back one level with «Volver» instead of closing. */
  nested?: boolean;
  full?: boolean;
  top: boolean;
  trigger?: HTMLElement;
  onBack: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

/** Bottom sheet over the story: grab handle, flat scrim, one surface step up. Escape and system back pop one level. */
export function Sheet({ label, head, lead, nested, full, top, trigger, onBack, children, footer }: Props) {
  const ref = useRef<HTMLElement>(null);
  useReturnFocus(trigger);

  useEffect(() => {
    if (!top) return;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onBack();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [top, onBack]);

  return (
    <div className={`sheet-layer${nested ? " is-nested" : ""}`} inert={!top}>
      <div className="a-scrim sheet-scrim" onClick={onBack} aria-hidden />
      <section ref={ref} className={`a-sheet sheet${full ? " is-full" : ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <div className="a-sheet__grab" aria-hidden />
        <header className="a-sheet__head">
          {lead}
          <div className="a-sheet__name">{head ?? <h2 className="a-title">{label}</h2>}</div>
          {nested ? (
            <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={onBack}>
              Volver
            </button>
          ) : (
            <button type="button" className="a-iconbtn" onClick={onBack} aria-label="Cerrar">
              <Icon name="close" />
            </button>
          )}
        </header>
        <div className="a-sheet__body sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </section>
    </div>
  );
}
