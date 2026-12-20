import { Icon } from "../design/Icon";
import type { Motion } from "../hooks/useMotion";
import type { RollTerm } from "../protocol/table";
import { STAT_NAMES } from "./seats";

/** "Sumás +3 de Agilidad." — what gets added, as a sentence. */
export function addsSentence(terms: RollTerm[]) {
  const parts = terms.filter(({ value }) => value !== 0)
    .map(({ label, value }) => `${value > 0 ? "+" : "−"}${Math.abs(value)} de ${termName(label)}`);
  if (parts.length === 0) return null;
  return `Sumás ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`}.`;
}

export const termName = (label: string) => STAT_NAMES[label as keyof typeof STAT_NAMES] ?? label;

/** The head of a roll: who asks, the command, the reason and target, and what gets added. */
export function RollHead({ asked, reason, adds }: { asked: boolean; reason?: string | null; adds?: string | null }) {
  return (
    <div className="roll-head">
      {reason && <p className="roll-reason">{reason}</p>}
      {adds && <p className="roll-adds">{adds}</p>}
      {!asked && !reason && !adds && <p className="roll-reason">Una tirada tuya, sin que Ciro la pida.</p>}
    </div>
  );
}

/** The die waiting to be shaken. It rocks until shaken; a tap does the same. */
export function ShakeDie({ motion, onRoll, disabled, rolling, face }: {
  motion: Motion; onRoll: () => void; disabled?: boolean; rolling?: boolean; face?: string | number;
}) {
  const text = motion.state === "on" ? "Agitá el teléfono para tirar" : "Tocá el dado para tirar";
  return (
    <div className="shake-block">
      <button type="button" className={`m-shake shake-button${rolling ? " is-rolling" : ""}`} onClick={onRoll} disabled={disabled}
        aria-label={motion.state === "on" ? "Agitar o tocar para tirar" : "Tirar"}>
        <span className="m-shake__die">
          <svg width="14" height="34" viewBox="0 0 10 24" aria-hidden="true"><path d="M3 4l4 4-4 4 4 4-4 4" /></svg>
          <span className="die-face">
            <svg className="m-d20" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.5 20.2 7.25v9.5L12 21.5 3.8 16.75v-9.5Z" /><path d="M12 7.5 16.6 15.4H7.4Z" /><path d="M12 2.5v5" />
              <path d="m3.8 16.75 3.6-1.35" /><path d="m20.2 16.75-3.6-1.35" /><path d="M3.8 7.25 12 7.5l8.2-.25" />
              <path d="M7.4 15.4 12 21.5l4.6-6.1" /><path d="M3.8 7.25l3.6 8.15" /><path d="M20.2 7.25l-3.6 8.15" />
            </svg>
            {face !== undefined && <span className="die-number" aria-hidden="true">{face}</span>}
          </span>
          <svg width="14" height="34" viewBox="0 0 10 24" aria-hidden="true"><path d="M7 4l-4 4 4 4-4 4 4 4" /></svg>
        </span>
        <span className="m-shake__text">{rolling ? "Rodando…" : text}</span>
      </button>
      {motion.state === "ask" && (
        <button type="button" className="m-btn m-btn--text" onClick={motion.enable}>Activar agitar para tirar<Icon name="chevron-right" /></button>
      )}
      {motion.state === "insecure" && <p className="roll-hint">Para agitar, abrí la mesa con https://</p>}
    </div>
  );
}

/** A roll made with a real die: the bare faces, one tap. The chosen face is the only filled circle. */
export function NumberPicker({ sides, value, onPick }: { sides: number; value: number | null; onPick: (face: number) => void }) {
  return (
    <div className="m-picker" role="group" aria-label={`Lo que salió en el d${sides}`}>
      {Array.from({ length: sides }, (_, index) => index + 1).map((face) => (
        <button key={face} type="button" aria-pressed={value === face} onClick={() => onPick(face)} aria-label={String(face)}>
          <span>{face}</span>
        </button>
      ))}
    </div>
  );
}

/** "12 + 3 de Agilidad = 15"; a natural 20 "20 natural · pasa siempre". */
export function pickerReadout(face: number, sides: number, terms: RollTerm[]) {
  if (sides === 20 && face === 20) return "20 natural · pasa siempre";
  const bonus = terms.filter(({ value }) => value !== 0);
  if (bonus.length === 0) return `Sacaste ${face}`;
  const total = bonus.reduce((sum, { value }) => sum + value, face);
  return `${face}${bonus.map(({ label, value }) => ` ${value < 0 ? "−" : "+"} ${Math.abs(value)} de ${termName(label)}`).join("")} = ${total}`;
}
