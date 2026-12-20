import { Button, IconButton, Label, ShakeDie as Die } from "../design/astarion";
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

/** The head of a roll sheet: who asks, the command, the reason and target, and what gets added. */
export function RollHead({ asked, title, reason, adds, onClose }: {
  asked: boolean; title: string; reason?: string | null; adds?: string | null; onClose?: () => void;
}) {
  return (
    <header className="roll-head">
      <div className="roll-head__top">
        {asked ? <Label mark>Ciro pide una tirada</Label> : <Label icon="d20-outline" iconSize={14}>Tirada libre</Label>}
        {onClose && <IconButton icon="x" align="end" label="Cerrar" onClick={onClose} />}
      </div>
      <h1 className="roll-title">{title}</h1>
      {reason && <p className="roll-reason">{reason}</p>}
      {adds && <p className="roll-adds">{adds}</p>}
      {!asked && !reason && !adds && <p className="roll-reason">Una tirada tuya, sin que Ciro la pida.</p>}
    </header>
  );
}

/** The die waiting to be shaken. It rocks until shaken; a tap does the same. */
export function ShakeDie({ motion, onRoll, disabled, rolling }: { motion: Motion; onRoll: () => void; disabled?: boolean; rolling?: boolean }) {
  const shake = motion.state === "on";
  return (
    <div className="shake-block">
      <Die className={rolling ? "is-rolling" : undefined} onClick={onRoll} disabled={disabled} label={shake ? "Agitar o tocar para tirar" : "Tirar"}>
        {rolling ? "Rodando…" : shake ? "Agitá el teléfono para tirar" : "Tocá el dado para tirar"}
      </Die>
      {motion.state === "ask" && <Button variant="link" chevron onClick={motion.enable}>Activar agitar para tirar</Button>}
      {motion.state === "insecure" && <p className="roll-hint">Para agitar, abrí la mesa con https://</p>}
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
