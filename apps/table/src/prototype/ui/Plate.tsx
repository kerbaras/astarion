// Two-tone flat scene plates (ground + one accent + bone), 3:2, drawn for the
// demo. No painterly art, no vignettes: shapes only.
import type { ReactElement } from "react";
import type { PlateId } from "../data/types";

const W = 300;
const H = 200;

const art: Record<PlateId, { tone: string; label: string; draw: ReactElement }> = {
  faro: {
    tone: "var(--tide)",
    label: "Un faro apagado sobre la roca, de noche, con el mar quieto abajo.",
    draw: (
      <>
        <path d="M0 150h300v50H0z" className="plate-accent" />
        <path d="M0 150c40-8 70-8 110 0s70 8 110 0 60-8 80 0" className="plate-line" />
        <path d="M60 150 90 118h70l30 32z" className="plate-bone" />
        <path d="M118 118 126 50h18l8 68z" className="plate-bone" />
        <path d="M120 38h30v12h-30z" className="plate-bone" />
        <path d="M128 26h14v12h-14z" className="plate-ground-stroke" />
        <path d="M131 70h8v14h-8zM131 94h8v14h-8z" className="plate-ground" />
        <circle cx="236" cy="44" r="14" className="plate-bone" />
        <circle cx="242" cy="40" r="12" className="plate-ground" />
      </>
    ),
  },
  pilotes: {
    tone: "var(--tide)",
    label: "Pilotes de madera que bajan al agua bajo un muelle, con marcas pintadas.",
    draw: (
      <>
        <path d="M0 0h300v34H0z" className="plate-bone" />
        <path d="M0 34h300v6H0z" className="plate-accent" />
        {[30, 92, 154, 216, 270].map((x, index) => (
          <g key={x}>
            <path d={`M${x} 40h14v${120 - index * 6}h-14z`} className="plate-bone" />
            <path d={`M${x} ${76 + index * 4}h14v8h-14z`} className="plate-accent" />
          </g>
        ))}
        <path d="M0 150h300v50H0z" className="plate-accent" />
        <path d="M0 162h60M90 174h70M200 166h80" className="plate-line" />
      </>
    ),
  },
  muelle: {
    tone: "var(--ochre)",
    label: "Plano del muelle visto desde arriba, con pilotes marcados.",
    draw: (
      <>
        <path d="M20 20h260v160H20z" className="plate-line" />
        <path d="M20 120h260v60H20z" className="plate-accent" />
        <path d="M120 20h40v110h-40z" className="plate-bone" />
        <path d="M160 70h80v30h-80z" className="plate-bone" />
        {[136, 146, 196, 226].map((x) => (
          <rect key={x} x={x} y={x > 160 ? 110 : 140} width="8" height="8" className="plate-ground" />
        ))}
        <path d="M44 44h48M44 60h30" className="plate-line" />
      </>
    ),
  },
  sello: {
    tone: "var(--tide)",
    label: "Un sello de cera con una campana y tres olas.",
    draw: (
      <>
        <circle cx="150" cy="100" r="74" className="plate-accent" />
        <circle cx="150" cy="100" r="58" className="plate-ground-stroke" />
        <path d="M132 56h36l6 40h-48z" className="plate-bone" />
        <path d="M120 96h60v8h-60z" className="plate-bone" />
        <circle cx="150" cy="112" r="5" className="plate-bone" />
        <path d="M112 128c8-6 14-6 19 0s12 6 19 0 12-6 19 0 12 6 19 0M112 142c8-6 14-6 19 0s12 6 19 0 12-6 19 0 12 6 19 0" className="plate-line" />
      </>
    ),
  },
  campana: {
    tone: "var(--verdigris)",
    label: "Una campana de bronce verde colgada de una viga.",
    draw: (
      <>
        <path d="M40 30h220v12H40z" className="plate-bone" />
        <path d="M146 42h8v18h-8z" className="plate-bone" />
        <path d="M118 60h64l14 84h-92z" className="plate-accent" />
        <path d="M92 144h116v12H92z" className="plate-accent" />
        <circle cx="150" cy="168" r="8" className="plate-bone" />
        <path d="M60 188h180" className="plate-line" />
      </>
    ),
  },
  mercado: {
    tone: "var(--ochre)",
    label: "Puestos del mercado de redes con toldos.",
    draw: (
      <>
        <path d="M0 160h300v40H0z" className="plate-bone" />
        {[20, 120, 220].map((x) => (
          <g key={x}>
            <path d={`M${x} 70h70l-8 24h-54z`} className="plate-accent" />
            <path d={`M${x + 8} 94h4v66h-4zM${x + 58} 94h4v66h-4z`} className="plate-bone" />
          </g>
        ))}
      </>
    ),
  },
};

export function Plate({ id, className }: { id: PlateId; className?: string }) {
  const plate = art[id];
  return (
    <svg
      className={`plate${className ? ` ${className}` : ""}`}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={plate.label}
      style={{ color: plate.tone }}
      preserveAspectRatio="xMidYMid slice"
    >
      {plate.draw}
    </svg>
  );
}
