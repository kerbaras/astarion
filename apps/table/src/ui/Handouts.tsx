import { useEffect, useRef, useState } from "react";
import { IconButton, Label, ListRow, SceneMap } from "../design/astarion";
import { Icon } from "../design/astarion";
import type { Handout } from "../protocol/table";

const kindLabel = (handout: Handout) => (handout.kind === "map" ? "Mapa" : "Imagen");

/** A map or an image Ciro shows: in the tray under the caption, and in the chat. */
export function MapFrame({ handout, onExpand, className }: { handout: Handout; onExpand: () => void; className?: string }) {
  return (
    <SceneMap className={className} title={handout.title} label={handout.title} tag={`${kindLabel(handout)} de la escena`} onExpand={onExpand}
      expandLabel={handout.kind === "map" ? "Ampliar mapa" : "Ampliar imagen"}>
      <button type="button" className="map-open" onClick={onExpand} aria-label={`Ampliar: ${handout.title}`}>
        <img src={handout.src} alt={handout.caption || handout.title} loading="lazy" />
      </button>
    </SceneMap>
  );
}

/** The map or image on the whole screen; a tap shows or hides its caption. The canvas has no design for it. */
export function HandoutViewer({ handout, onClose }: { handout: Handout; onClose: () => void }) {
  const [caption, setCaption] = useState(true);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    frame.current?.querySelector<HTMLElement>(".viewer-close")?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div ref={frame} className="as-root viewer" role="dialog" aria-modal="true" aria-label={handout.title}>
      <div className="viewer-image" onClick={() => setCaption((shown) => !shown)}>
        <img src={handout.src} alt={handout.caption || handout.title} />
      </div>
      <IconButton className="viewer-close" icon="x" align="end" label="Cerrar" onClick={onClose} />
      {caption && (
        <footer className="viewer-caption">
          <Label>{kindLabel(handout)} de Ciro</Label>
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
  const newest = [...handouts].reverse();
  return (
    <div className="rows">
      {newest.map((handout, index) => (
        <ListRow key={handout.id} className="row-button" title={handout.title} divider={index < newest.length - 1}
          meta={`${kindLabel(handout)}${handout.caption ? ` · ${handout.caption}` : ""}`} onClick={() => onOpen(handout)}
          trailing={<Icon name="chevron-right" size={16} />} />
      ))}
    </div>
  );
}
