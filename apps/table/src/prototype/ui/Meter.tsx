import { Icon } from "../../design/Icon";

type Props = { label: "PV" | "PM"; value: number; max: number };

/** PV and PM. At a quarter or less PV says «grave» with the alert glyph, never with colour alone. */
export function Meter({ label, value, max }: Props) {
  const magic = label === "PM";
  const low = !magic && value / max <= 0.25;
  return (
    <div className={`a-meter${magic ? " a-meter--magic" : ""}${low ? " a-meter--low" : ""}`}>
      <Icon name={low ? "alert" : magic ? "rune" : "heart"} size="sm" />
      <div
        className="a-meter__track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value} de ${max}${low ? ", grave" : ""}`}
      >
        <div className="a-meter__fill" style={{ width: `${(value / max) * 100}%` }} />
      </div>
      <span className="a-meter__value" aria-hidden>
        {label} <b>{value}</b>/{max}
        {low ? " · grave" : ""}
      </span>
    </div>
  );
}
