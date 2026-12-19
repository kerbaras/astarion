import { useState } from "react";
import { Icon } from "../design/Icon";
import { keptDie } from "../protocol/table";
import type { TableEvent } from "../protocol/table";
import { modeNote, rollLine } from "./rolls";

type Entry = Extract<TableEvent, { kind: "roll" | "roll_result" }>;

/** A roll in the story: who rolled what, the maths in small type, the total in ochre. */
export function RollCard({ entry, fresh, actor }: { entry: Entry; fresh: boolean; actor?: string }) {
  const [reveal] = useState(() => fresh && !entry.snapshot);
  if (entry.kind === "roll_result") {
    const natural = entry.dice.find((group) => group.natural)?.natural;
    return (
      <div className={`a-roll${natural === 20 ? " a-roll--critical" : ""}${reveal ? " live-roll" : ""}`} role="group" aria-label="Tirada de la mesa" data-entry>
        <Icon name="d20" size="sm" />
        <div className="a-roll__what">
          Tirada de la mesa
          <span className="a-roll__maths">{entry.text}</span>
        </div>
        {natural && <span className="a-roll__outcome">{natural === 20 ? "Crítico" : "Pifia"}</span>}
      </div>
    );
  }
  const natural = entry.sides === 20 && (entry.rolls.length === 1 || (entry.mode && entry.mode !== "normal")) ? keptDie(entry.rolls, entry.mode) : null;
  const crit = natural === 20;
  const fumble = natural === 1;
  const outcome = entry.success === undefined
    ? (crit ? "Crítico" : fumble ? "Pifia" : null)
    : entry.success ? (crit ? "Crítico" : "Éxito") : (fumble ? "Pifia" : "Falla");
  const note = modeNote(entry);
  return (
    <div className={`a-roll${crit ? " a-roll--critical" : ""}${reveal ? " live-roll" : ""}`} role="group" aria-label={`Tirada de ${actor}`} data-entry>
      <Icon name="d20" size="sm" />
      <div className="a-roll__what">
        {actor} · {entry.label}
        <span className="a-roll__maths">
          {rollLine(entry)}
          {entry.dc !== undefined && ` · necesitás ${entry.dc}`}
          {note && ` · ${note}`}
        </span>
      </div>
      <span className="a-roll__total">{entry.total}</span>
      {outcome && <span className="a-roll__outcome">{outcome}</span>}
    </div>
  );
}
