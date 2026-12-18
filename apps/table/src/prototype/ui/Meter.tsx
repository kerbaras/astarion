type Props = { label: string; value: number; max: number; tone: "pv" | "pm" };

/** PV and PM. At 30% or less PV turns ember and says «Grave», never color alone. */
export function Meter({ label, value, max, tone }: Props) {
  const grave = tone === "pv" && value / max <= 0.3;
  return (
    <div className={`meter meter-${tone}${grave ? " is-grave" : ""}`}>
      <div className="meter-head">
        <span className="meter-label">{label}</span>
        {grave ? <span className="meter-grave">Grave</span> : null}
        <span className="meter-value numeral">
          {value}/{max}
        </span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value} de ${max}${grave ? ", grave" : ""}`}
      >
        <span className="meter-fill" style={{ width: `${(value / max) * 100}%` }} />
      </div>
    </div>
  );
}
