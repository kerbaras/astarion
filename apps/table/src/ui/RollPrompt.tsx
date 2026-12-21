import { Button, IconButton, Label, ShakeDie as Die } from "../design/astarion";
import type { Motion } from "../hooks/useMotion";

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
