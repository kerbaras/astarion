// Flat die silhouettes: a face outline per die type, with the value centred.
const SHAPES: Record<number, { outline: string; facets?: string }> = {
  4: { outline: "50,8 94,86 6,86" },
  6: { outline: "14,14 86,14 86,86 14,86" },
  8: { outline: "50,4 94,50 50,96 6,50", facets: "M6 50H94" },
  10: { outline: "50,4 94,42 50,96 6,42", facets: "M6 42 50 58 94 42M50 58V96" },
  12: { outline: "50,4 93,35 77,88 23,88 7,35" },
  20: { outline: "50,4 90,27 90,73 50,96 10,73 10,27", facets: "M50 24 74 64H26ZM50 4v20M90 27 74 64M90 73 74 64M50 96V64M10 73l16-9M10 27l16 37M26 64 50 24M10 27 50 24 90 27" },
};

type Props = { sides: number; value?: number | string; className?: string };

export function DieGlyph({ sides, value, className }: Props) {
  const shape = SHAPES[sides] ?? SHAPES[20];
  return (
    <svg className={`die-glyph${className ? ` ${className}` : ""}`} viewBox="0 0 100 100" aria-hidden>
      <polygon className="die-face" points={shape.outline} />
      {shape.facets && <path className="die-facets" d={shape.facets} />}
      {value !== undefined && (
        <text x="50" y={sides === 4 ? 68 : sides === 10 ? 50 : 56} className="die-value" textAnchor="middle" dominantBaseline="middle">
          {value}
        </text>
      )}
    </svg>
  );
}
