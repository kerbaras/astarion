import { Icon } from "../design/Icon";
import type { Sheet } from "../protocol/table";
import type { Info } from "./BottomSheet";
import { TERMS, conditionInfo } from "./glossary";
import { jobLabel } from "./seats";

const LOW = 0.25;

/** PV and PM. Low PV says «grave» with the alert glyph, never with colour alone. */
export function Meter({ kind, value, max, onInfo }: { kind: "hp" | "mp"; value: number; max: number; onInfo?: (info: Info) => void }) {
  const magic = kind === "mp";
  const label = magic ? "PM" : "PV";
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const low = !magic && ratio <= LOW;
  const body = (
    <>
      <Icon name={low ? "alert" : magic ? "rune" : "heart"} size="sm" />
      <span className="a-meter__track" role="meter" aria-label={magic ? "Puntos de maná" : "Puntos de vida"}
        aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value} de ${max}${low ? ", grave" : ""}`}>
        <span className="a-meter__fill" style={{ width: `${ratio * 100}%` }} />
      </span>
      <span className="a-meter__value" aria-hidden>
        {label} <b>{value}</b>/{max}{low ? " · grave" : ""}
      </span>
    </>
  );
  const className = `a-meter${magic ? " a-meter--magic" : ""}${low ? " a-meter--low" : ""}`;
  return onInfo ? (
    <button type="button" className={`${className} meter-button`} onClick={() => onInfo(magic ? TERMS.PM : TERMS.PV)}>{body}</button>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Identity: a seat-coloured disc with an initial; down is a grey disc, never a faded one. */
export function Disc({ name, seat, large, down }: { name: string; seat: string; large?: boolean; down?: boolean }) {
  return (
    <span className={`a-disc ${seat}${large ? " a-disc--lg" : ""}${down ? " a-disc--down" : ""}`} aria-hidden>
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

export function sheetCaption(sheet: Sheet) {
  return `${jobLabel(sheet.job, sheet.gender)}${!sheet.system || sheet.level > 0 ? ` · nivel ${sheet.level}` : ""}${sheet.down ? " · caído" : ""}`;
}

/** The top of Personaje: PV and PM, then Defensa, Inspiración and PX on one line. */
export function Vitals({ sheet, onInfo }: { sheet: Sheet; onInfo: (info: Info) => void }) {
  const system = sheet.system;
  return (
    <div className="vitals-block">
      {system?.showVitals !== false && (
        <div className="vitals">
          <Meter kind="hp" value={sheet.hp} max={sheet.maxHp} onInfo={onInfo} />
          {!system && <Meter kind="mp" value={sheet.mp} max={sheet.maxMp} onInfo={onInfo} />}
        </div>
      )}
      <p className="vitals-row">
        {system ? (
          system.showVitals !== false && <span className="vital"><Icon name="shield" size="sm" />{system.defenseLabel} <b>{sheet.defense}</b></span>
        ) : sheet.defense !== undefined && (
          <button type="button" className="vital vital-button" onClick={() => onInfo(TERMS.DEF)}>
            <Icon name="shield" size="sm" />Defensa <b>{sheet.defense}</b>
          </button>
        )}
        {sheet.inspiration ? <span className="vital"><Icon name="flame" size="sm" />Inspiración <b>{sheet.inspiration}</b></span> : null}
        {!system && (
          <button type="button" className="vital vital-button t-muted" onClick={() => onInfo(TERMS.PX)}>{sheet.xp} PX</button>
        )}
      </p>
      <Conditions sheet={sheet} onInfo={onInfo} />
    </div>
  );
}

/** Estados as plain chips; tapping one says what it does. */
export function Conditions({ sheet, onInfo }: { sheet: Sheet; onInfo: (info: Info) => void }) {
  if (!sheet.down && sheet.conditions.length === 0) return null;
  return (
    <ul className="condition-chips" aria-label="Estados">
      {sheet.down && <li><span className="a-chip a-chip--now">Caído</span></li>}
      {sheet.conditions.map((condition) => {
        const info = conditionInfo(condition);
        return (
          <li key={condition}>
            <button type="button" className="a-chip condition-chip" onClick={() => onInfo({ eyebrow: "Estado", ...info })}>{info.title}</button>
          </li>
        );
      })}
    </ul>
  );
}
