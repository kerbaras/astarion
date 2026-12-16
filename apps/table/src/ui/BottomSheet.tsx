import { X } from "lucide-react";
import { useEffect } from "react";
import type { ReactNode } from "react";

type Props = { label: string; className?: string; onClose: () => void; children: ReactNode };

/** A modal sheet that rises from the bottom; tapping outside or Escape closes it. */
export function BottomSheet({ label, className, onClose, children }: Props) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section
        className={`bottom-sheet${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="grabber" aria-hidden />
        <button type="button" className="icon-button sheet-close" onClick={onClose} aria-label="Cerrar">
          <X size={20} />
        </button>
        {children}
      </section>
    </div>
  );
}

export type Info = { eyebrow?: string; title: string; body: string; action?: { label: string; run: () => void } };

export function InfoSheet({ info, onClose }: { info: Info; onClose: () => void }) {
  return (
    <BottomSheet label={info.title} className="info-sheet" onClose={onClose}>
      {info.eyebrow && <span className="eyebrow">{info.eyebrow}</span>}
      <h2>{info.title}</h2>
      <p>{info.body}</p>
      {info.action && (
        <button type="button" className="cta" onClick={() => { info.action!.run(); onClose(); }}>
          {info.action.label}
        </button>
      )}
    </BottomSheet>
  );
}
