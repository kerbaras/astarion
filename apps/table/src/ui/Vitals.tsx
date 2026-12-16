import type { Sheet } from "../protocol/table";
import { jobIcon } from "./seats";

type MeterProps = { kind: "hp" | "mp"; value: number; max: number; compact?: boolean };

export function Meter({ kind, value, max, compact }: MeterProps) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const label = kind === "hp" ? "PV" : "PM";
  return (
    <div
      className={`meter ${kind}${compact ? " compact" : ""}${kind === "hp" && ratio <= 0.3 ? " low" : ""}`}
      role="meter"
      aria-label={kind === "hp" ? "Puntos de vida" : "Puntos de maná"}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      {!compact && <span className="meter-label">{label}</span>}
      <span className="meter-track"><span className="meter-fill" style={{ transform: `scaleX(${ratio})` }} /></span>
      <span className="meter-value">{value}<small>/{max}</small></span>
    </div>
  );
}

export function Vitals({ sheet, speaking }: { sheet: Sheet; speaking: boolean }) {
  const Icon = jobIcon(sheet.job);
  return (
    <section className={`vitals${sheet.down ? " down" : ""}`} aria-label="Tu personaje">
      <span className={`sigil${speaking ? " speaking" : ""}`}><Icon size={22} strokeWidth={1.6} /></span>
      <div className="vitals-body">
        <div className="vitals-name">
          <strong>{sheet.name}</strong>
          <span>{sheet.job} · Nv {sheet.level}{sheet.defense !== undefined && ` · DEF ${sheet.defense}`}</span>
        </div>
        <div className="meters">
          <Meter kind="hp" value={sheet.hp} max={sheet.maxHp} />
          <Meter kind="mp" value={sheet.mp} max={sheet.maxMp} />
        </div>
      </div>
    </section>
  );
}
