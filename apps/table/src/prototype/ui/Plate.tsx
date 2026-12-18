// Scene plates after Kerb's «La torre» example: 16:6 cut planes in the four
// greens with one ink light. No signal hue, nothing behind text, no motion.
import type { ReactElement } from "react";
import type { ScenePlateId } from "../data/types";

const PLATES: Record<ScenePlateId, { label: string; draw: ReactElement }> = {
  faro: {
    label: "Un faro apagado sobre la roca, de noche, con el mar quieto abajo.",
    draw: (
      <>
        <rect className="a-plate__sky" width="320" height="120" />
        <circle className="a-plate__light" cx="252" cy="34" r="14" />
        <path className="a-plate__far" d="M0 84 L70 70 L130 80 L200 66 L260 76 L320 70 V120 H0Z" />
        <path className="a-plate__dark" d="M70 100 L88 78 L150 78 L170 100Z" />
        <path className="a-plate__dark" d="M108 78 L114 30 H128 L134 78Z" />
        <path className="a-plate__dark" d="M106 30 H136 V24 H106Z M112 24 L121 14 L130 24Z" />
        <path className="a-plate__near" d="M0 100 L90 94 L180 102 L320 92 V120 H0Z" />
      </>
    ),
  },
  pilotes: {
    label: "Pilotes de madera que bajan al agua bajo un muelle, con una linterna al fondo.",
    draw: (
      <>
        <rect className="a-plate__sky" width="320" height="120" />
        <path className="a-plate__far" d="M0 74 L80 70 L160 76 L240 68 L320 72 V120 H0Z" />
        <circle className="a-plate__light" cx="214" cy="58" r="5" />
        <path className="a-plate__dark" d="M0 0 H320 V22 H0Z" />
        <path className="a-plate__dark" d="M36 22 H50 V104 H36Z M110 22 H122 V96 H110Z M176 22 H186 V88 H176Z M232 22 H240 V84 H232Z M280 22 H286 V82 H280Z" />
        <path className="a-plate__near" d="M0 98 L70 92 L150 100 L240 94 L320 100 V120 H0Z" />
      </>
    ),
  },
};

export function Plate({ id }: { id: ScenePlateId }) {
  const plate = PLATES[id];
  return (
    <svg className="a-plate" viewBox="0 0 320 120" preserveAspectRatio="xMidYMid slice" role="img" aria-label={plate.label}>
      {plate.draw}
    </svg>
  );
}

export const PLATE_IDS = Object.keys(PLATES) as ScenePlateId[];
