import { useState } from "react";
import type { CSSProperties } from "react";
import { keptDie } from "../protocol/table";
import type { RollDiceGroup, TableEvent } from "../protocol/table";
import { DieGlyph } from "./Die";
import { modeNote, rollLine } from "./rolls";

type Entry = Extract<TableEvent, { kind: "roll" | "roll_result" }>;

function rollGroups(entry: Entry): RollDiceGroup[] {
  if (entry.kind === "roll_result") return entry.dice;
  const { rolls, sides, mode } = entry;
  const total = keptDie(rolls, mode);
  const natural = sides === 20 && (rolls.length === 1 || mode && mode !== "normal")
    && (total === 1 || total === 20) ? total : undefined;
  return [{ count: rolls.length, sides, faces: rolls, total, mode, natural }];
}

function DiceFaces({ groups }: { groups: RollDiceGroup[] }) {
  let slot = 0;
  return (
    <div className="roll-dice" aria-hidden>
      {groups.map(({ count, sides, faces, total, mode, natural }, index) => (
        <span className="roll-dice-group" key={index}>
          {(faces ?? [`${count}d${sides}`]).map((value, i) => (
            <span
              key={i}
              className={`roll-die${mode && mode !== "normal" && value !== total ? " dropped" : ""}${value === natural ? ` natural-${natural}` : ""}`}
              style={{ "--stagger": `${Math.min(slot++, 4) * 55}ms` } as CSSProperties}
            >
              <DieGlyph sides={sides} value={value} />
            </span>
          ))}
        </span>
      ))}
    </div>
  );
}

export function RollCard({ entry, fresh, actor, hue }: { entry: Entry; fresh: boolean; actor?: string; hue?: string }) {
  const [animate] = useState(() => fresh && !entry.snapshot);
  const rolled = entry.kind === "roll" ? entry : null;
  const groups = rollGroups(entry);
  const spotlight = groups.find((group) => group.natural)?.natural;
  const outcome = rolled?.success === undefined ? "" : rolled.success ? " success" : " fail";
  const note = rolled && modeNote(rolled);
  return (
    <article className={`roll-card${animate ? " live-roll" : ""}${outcome}${spotlight === 20 ? " crit" : spotlight === 1 ? " fumble" : ""}`} data-entry>
      <DiceFaces groups={groups} />
      <div className="roll-text">
        {entry.kind === "roll_result" ? (
          <>
            <span className="eyebrow">Tirada de la mesa</span>
            <span className="roll-math dice-notation">{entry.text}</span>
          </>
        ) : (
          <>
            <span className="roll-who" style={{ color: hue }}>{actor}</span>
            <span className="roll-label">{entry.label}</span>
            <span className="roll-math dice-notation">{rollLine(entry)}{entry.dc !== undefined && ` · CD ${entry.dc}`}</span>
            {note && <span className="roll-math">{note}</span>}
          </>
        )}
      </div>
      {(spotlight || rolled?.success !== undefined) && (
        <div className="roll-badges">
          {spotlight && <span className="verdict natural">{spotlight} natural</span>}
          {rolled?.success !== undefined && <span className="verdict">{rolled.success ? "Éxito" : "Falla"}</span>}
        </div>
      )}
    </article>
  );
}
