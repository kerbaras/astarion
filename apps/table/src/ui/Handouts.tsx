import { useEffect, useRef, useState } from "react";
import { Icon } from "../design/Icon";
import type { Handout } from "../protocol/table";

const kindLabel = (handout: Handout) => (handout.kind === "map" ? "Mapa" : "Imagen");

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
    <div className="a-root viewer" role="dialog" aria-modal="true" aria-label={handout.title}>
      <div className="viewer-image" onClick={() => setCaption((shown) => !shown)}>
        <img src={handout.src} alt={handout.title} />
      </div>
      <button ref={close} type="button" className="a-iconbtn viewer-close" onClick={onClose} aria-label="Cerrar">
        <Icon name="close" />
      </button>
      {caption && (
        <footer className="viewer-caption">
          <p className="a-label">{kindLabel(handout)} del narrador</p>
          <h2 className="a-title">{handout.title}</h2>
          {handout.caption && <p className="t-body t-muted">{handout.caption}</p>}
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
    <button type="button" className="a-toast handout-toast" onClick={onOpen}>
      <Icon name="map" size="sm" />
      <span className="toast-text">El narrador compartió {handout.kind === "map" ? "un mapa" : "una imagen"}: {handout.title}</span>
      <span className="toast-action">Ver</span>
    </button>
  );
}

/** Mapas e imágenes: everything the narrator has shown, newest first. */
export function MapsList({ handouts, onOpen }: { handouts: Handout[]; onOpen: (handout: Handout) => void }) {
  if (handouts.length === 0) {
    return (
      <div className="empty">
        <Icon name="map" size="lg" />
        <p className="t-body t-muted">El narrador todavía no compartió mapas ni imágenes.</p>
      </div>
    );
  }
  return (
    <ul className="handouts">
      {[...handouts].reverse().map((handout) => (
        <li key={handout.id}>
          <button type="button" className="handout" onClick={() => onOpen(handout)}>
            <img src={handout.src} alt="" loading="lazy" />
            <span className="a-caption">{kindLabel(handout)}</span>
            <span className="a-row__title">{handout.title}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
