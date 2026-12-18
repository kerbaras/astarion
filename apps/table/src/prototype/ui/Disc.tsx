import type { CSSProperties } from "react";
import { seat } from "../data/party";

type Props = { seatId: string; size?: 28 | 36 | 48 | 56; enemy?: boolean };

/** A seat's identity: a solid initial disc in the seat hue. Never colored text. */
export function Disc({ seatId, size = 36, enemy }: Props) {
  const player = seat(seatId);
  const label = player?.name ?? "Ahogado";
  return (
    <span
      className={`disc disc-${size}${enemy || !player ? " disc-enemy" : ""}`}
      style={player ? ({ "--hue": player.hue } as CSSProperties) : undefined}
      aria-hidden
    >
      {label.charAt(0)}
    </span>
  );
}
