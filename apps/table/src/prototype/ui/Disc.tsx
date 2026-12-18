import { actorName, seat } from "../data/party";

type Props = { id: string; large?: boolean; spent?: boolean };

/** Identity: a seat-coloured disc with an initial. Foes are neutral; a spent disc is a ring, never faded. */
export function Disc({ id, large, spent }: Props) {
  const player = seat(id);
  const classes = ["a-disc", player ? `a-seat-${player.seat}` : "a-disc--foe", large ? "a-disc--lg" : "", spent ? "a-disc--spent" : ""];
  return (
    <span className={classes.filter(Boolean).join(" ")} aria-hidden>
      {actorName(id).charAt(0)}
    </span>
  );
}
