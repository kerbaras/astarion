// Handouts the table finds, after Kerb's map example: line engravings in
// paper-ink on paper, 1.5 stroke with round ends. Printed matter, not app chrome.
import type { ReactElement } from "react";
import type { HandoutArtId } from "../data/types";

const ART: Record<HandoutArtId, { label: string; draw: ReactElement }> = {
  muelle: {
    label: "Plano del muelle: la costa, el muelle sobre pilotes y un camino punteado hasta la escalera.",
    draw: (
      <>
        <path d="M0 150 C60 140 90 120 140 126 S240 150 320 136" />
        <path d="M120 128 V40 H200 V132" />
        <path d="M120 64 H200 M120 88 H200 M120 112 H200" />
        <path d="M140 40 V132 M160 40 V132 M180 40 V132" strokeDasharray="2 6" />
        <path d="M40 180 C70 160 100 150 120 112" strokeDasharray="4 5" />
        <circle cx="200" cy="40" r="5" />
        <path d="M280 36 V60 M268 48 H292 M280 30 l-4 8 h8z" />
        <path d="M24 188 H72 M24 184 V192 M48 186 V190 M72 184 V192" />
      </>
    ),
  },
  sello: {
    label: "Sello de cera: una campana con tres olas debajo.",
    draw: (
      <>
        <circle cx="160" cy="100" r="74" />
        <circle cx="160" cy="100" r="64" strokeDasharray="2 5" />
        <path d="M136 112 C136 84 142 62 160 62 S184 84 184 112 Z" />
        <path d="M130 112 H190 M160 52 V62 M156 112 a4 4 0 0 0 8 0" />
        <path d="M128 128 q8 -6 16 0 t16 0 t16 0 t16 0" />
        <path d="M132 140 q7 -5 14 0 t14 0 t14 0 t14 0" />
        <path d="M138 152 q6 -4 11 0 t11 0 t11 0 t11 0" />
      </>
    ),
  },
  faro: {
    label: "El faro de Salmuera: una torre sobre la roca, con rayos de luz apagados.",
    draw: (
      <>
        <path d="M138 170 L146 64 H174 L182 170 Z" />
        <path d="M140 140 H180 M143 110 H177 M145 84 H175" />
        <path d="M140 64 H180 V52 H140 Z M146 52 L160 36 L174 52" />
        <path d="M190 46 L250 30 M190 58 L262 58 M130 46 L70 30 M130 58 L58 58" strokeDasharray="3 6" />
        <path d="M96 170 C120 160 200 160 224 170 L240 184 H80 Z" />
        <path d="M10 192 q15 -8 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0" />
      </>
    ),
  },
  campana: {
    label: "La campana del faro, de bronce, colgada de una viga.",
    draw: (
      <>
        <path d="M70 34 H250 M90 34 V24 M230 34 V24" />
        <path d="M160 34 V48" />
        <path d="M114 150 C114 92 128 56 160 56 S206 92 206 150 Z" />
        <path d="M100 150 H220 C220 160 100 160 100 150 Z" />
        <path d="M128 96 H192 M122 120 H198" strokeDasharray="2 5" />
        <path d="M160 150 V170 M160 176 a6 6 0 1 0 0.1 0" />
      </>
    ),
  },
};

export function Engraving({ id }: { id: HandoutArtId }) {
  const art = ART[id];
  return (
    <svg className="engraving" viewBox="0 0 320 200" role="img" aria-label={art.label}>
      <rect className="engraving-paper" width="320" height="200" />
      <g className="engraving-lines">{art.draw}</g>
    </svg>
  );
}
