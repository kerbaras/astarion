import { useEffect, useRef, useState } from "react";
import { Icon } from "../design/Icon";
import type { Handout } from "../protocol/table";
import { ActionDisc } from "./people";

const kindLabel = (handout: Handout) => (handout.kind === "map" ? "Mapa" : "Imagen");

/** A map or an image Ciro shows, in the tray under the caption. */
export function MapFrame({ handout, onExpand }: { handout: Handout; onExpand: () => void }) {
  return (
    <section className="m-map table-map" aria-label={handout.title}>
      <button type="button" className="map-image" onClick={onExpand} aria-label={`Ampliar: ${handout.title}`}>
        <img className="m-map__frame" src={handout.src} alt={handout.caption || handout.title} />
      </button>
      <div className="m-map__foot">
        <div className="m-row__text">
          <span className="m-label">{kindLabel(handout)} de la escena</span>
          <span className="m-map__title">{handout.title}</span>
        </div>
        <button type="button" className="m-iconbtn" onClick={onExpand} aria-label="Ampliar mapa">
          <Icon name="expand" />
        </button>
      </div>
    </section>
  );
}

/** The map or image on the whole screen; a tap shows or hides its caption. */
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
    <div className="m-root viewer" role="dialog" aria-modal="true" aria-label={handout.title}>
      <div className="viewer-image" onClick={() => setCaption((shown) => !shown)}>
        <img src={handout.src} alt={handout.caption || handout.title} />
      </div>
      <button ref={close} type="button" className="m-iconbtn viewer-close" onClick={onClose} aria-label="Cerrar">
        <Icon name="close" />
      </button>
      {caption && (
        <footer className="viewer-caption">
          <p className="m-label">{kindLabel(handout)} de Ciro</p>
          <h2 className="viewer-title">{handout.title}</h2>
          {handout.caption && <p className="viewer-text">{handout.caption}</p>}
        </footer>
      )}
    </div>
  );
}

/** Mapas e imágenes: everything Ciro has shown, newest first. */
export function MapsList({ handouts, onOpen }: { handouts: Handout[]; onOpen: (handout: Handout) => void }) {
  if (handouts.length === 0) return <p className="sheet-text sheet-muted">Ciro todavía no mostró mapas ni imágenes.</p>;
  return (
    <ul className="rows">
      {[...handouts].reverse().map((handout) => (
        <li key={handout.id}>
          <button type="button" className="m-row row-button" onClick={() => onOpen(handout)}>
            <ActionDisc icon="map" />
            <span className="m-row__text">
              <span className="m-row__title">{handout.title}</span>
              <span className="m-row__note">{kindLabel(handout)}{handout.caption ? ` · ${handout.caption}` : ""}</span>
            </span>
            <span className="m-row__end"><Icon name="chevron-right" size="sm" /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}
