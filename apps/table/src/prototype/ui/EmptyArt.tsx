import emptyBolso from "../../design/brand/empty-bolso.svg?raw";

/** The empty-bag drawing from Kerb's pass: line work in ink-2, 96px. */
export function EmptyBolso() {
  return <img className="empty-art" src={`data:image/svg+xml,${encodeURIComponent(emptyBolso)}`} alt="" width={96} height={96} />;
}
