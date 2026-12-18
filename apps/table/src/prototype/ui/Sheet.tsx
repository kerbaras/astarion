import { ChevronLeft, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useReturnFocus } from "../hooks/useReturnFocus";

type Props = {
  label: string;
  title?: ReactNode;
  /** Nested sheets show «Volver» instead of a close cross. */
  nested?: boolean;
  full?: boolean;
  top: boolean;
  onBack: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

/** Bottom sheet: r24 top, grabber, flat scrim. Escape and the system back pop one level. */
export function Sheet({ label, title, nested, full, top, onBack, children, footer }: Props) {
  const ref = useRef<HTMLElement>(null);
  useReturnFocus();

  useEffect(() => {
    if (!top) return;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onBack();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [top, onBack]);

  return (
    <div className={`sheet-layer${nested ? " is-nested" : ""}`} inert={!top}>
      <div className="sheet-scrim" onClick={onBack} aria-hidden />
      <section ref={ref} className={`sheet${full ? " is-full" : ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <span className="sheet-grabber" aria-hidden />
        <header className="sheet-head">
          <button type="button" className="icon-button" onClick={onBack} aria-label={nested ? "Volver" : "Cerrar"}>
            {nested ? <ChevronLeft size={24} strokeLinecap="square" /> : <X size={24} strokeLinecap="square" />}
          </button>
          {title ? <h2 className="sheet-title">{title}</h2> : null}
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </section>
    </div>
  );
}
