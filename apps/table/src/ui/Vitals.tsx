import type { Sheet } from "../protocol/table";
import type { Info } from "./BottomSheet";
import { TERMS, conditionInfo } from "./glossary";
import { jobIcon, jobLabel } from "./seats";

type MeterProps = { kind: "hp" | "mp"; value: number; max: number; compact?: boolean };

export function Meter({ kind, value, max, compact }: MeterProps) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <div
      className={`meter ${kind}${compact ? " compact" : ""}${kind === "hp" && ratio <= 0.3 ? " low" : ""}`}
      role="meter"
      aria-label={kind === "hp" ? "Puntos de vida" : "Puntos de maná"}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      <span className="meter-label">{kind === "hp" ? "PV" : "PM"}</span>
      <span className="meter-track"><span className="meter-fill" style={{ transform: `scaleX(${ratio})` }} /></span>
      <span className="meter-value">{value}<small>/{max}</small></span>
    </div>
  );
}

export function ConditionChips({ sheet, onInfo }: { sheet: Sheet; onInfo: (info: Info) => void }) {
  if (!sheet.down && sheet.conditions.length === 0) return null;
  return (
    <ul className="conditions" aria-label="Estados">
      {sheet.down && <li><span className="condition down">Caído</span></li>}
      {sheet.conditions.map((condition) => {
        const info = conditionInfo(condition);
        return (
          <li key={condition}>
            <button type="button" className="condition" onClick={() => onInfo({ eyebrow: "Estado", ...info })}>{info.title}</button>
          </li>
        );
      })}
    </ul>
  );
}

type Props = { sheet: Sheet; speaking: boolean; onInfo: (info: Info) => void };

export function Vitals({ sheet, speaking, onInfo }: Props) {
  const Icon = jobIcon(sheet.job);
  return (
    <section className={`vitals${sheet.down ? " down" : ""}`} aria-label="Tu personaje">
      <span className={`sigil${speaking ? " speaking" : ""}`}><Icon size={22} strokeWidth={1.6} /></span>
      <div className="vitals-body">
        <div className="vitals-name">
          <strong>{sheet.name}</strong>
          <span>{jobLabel(sheet.job, sheet.gender)}{(!sheet.system || sheet.level > 0) && ` · Nivel ${sheet.level}`}</span>
          {sheet.system && sheet.system.showVitals !== false && <span className="def-chip">{sheet.system.defenseLabel} <b>{sheet.defense}</b></span>}
          {!sheet.system && sheet.defense !== undefined && (
            <button type="button" className="def-chip" onClick={() => onInfo(TERMS.DEF)} aria-label={`Defensa ${sheet.defense}: qué es`}>
              DEF <b>{sheet.defense}</b>
            </button>
          )}
        </div>
        {sheet.system?.showVitals !== false && <div className="meters">
          <button type="button" onClick={() => onInfo(TERMS.PV)} aria-label="Qué son los PV">
            <Meter kind="hp" value={sheet.hp} max={sheet.maxHp} />
          </button>
          {!sheet.system && <button type="button" onClick={() => onInfo(TERMS.PM)} aria-label="Qué son los PM">
            <Meter kind="mp" value={sheet.mp} max={sheet.maxMp} />
          </button>}
        </div>}
        <ConditionChips sheet={sheet} onInfo={onInfo} />
      </div>
    </section>
  );
}
