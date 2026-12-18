import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Handout } from "../protocol/table";

export function HandoutViewer({ handout, onClose }: { handout: Handout; onClose: () => void }) {
  const [caption, setCaption] = useState(true);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={handout.title}>
      <div className="viewer-image" onClick={() => setCaption((shown) => !shown)}>
        <img src={handout.src} alt={handout.title} />
      </div>
      <button ref={close} type="button" className="icon-button viewer-close" onClick={onClose} aria-label="Cerrar">
        <X size={22} />
      </button>
      {caption && (
        <footer className="viewer-caption">
          <span className="eyebrow">{handout.kind === "map" ? "Mapa" : "Imagen"} del DM</span>
          <h2>{handout.title}</h2>
          {handout.caption && <p>{handout.caption}</p>}
        </footer>
      )}
    </div>
  );
}

const TOAST_MS = 7000;

export function HandoutToast({ handout, onOpen, onDismiss }: { handout: Handout; onOpen: () => void; onDismiss: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, TOAST_MS);
    return () => clearTimeout(timer);
  }, [handout, onDismiss]);

  return (
    <button type="button" className="toast" onClick={onOpen}>
      <img src={handout.src} alt="" />
      <span>
        <span className="eyebrow">El DM compartió {handout.kind === "map" ? "un mapa" : "una imagen"}</span>
        <strong>{handout.title}</strong>
      </span>
      <span className="toast-open">Ver</span>
    </button>
  );
}
