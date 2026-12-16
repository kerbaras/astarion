import { Minus, Plus, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { STAT_IDS, keptDie } from "../protocol/table";
import type { RollMode, RollRequest, RollTerm, Sheet, StatId } from "../protocol/table";
import { DIE_SIDES, rollCheck, rollDice, signed } from "../dice/dice";
import type { DieRoll } from "../dice/dice";
import type { Motion } from "../hooks/useMotion";
import { useShake } from "../hooks/useShake";
import { BottomSheet } from "./BottomSheet";
import { DieGlyph } from "./Die";
import { MODE_INFO } from "./glossary";
import { modeNote, rollFormula, rollMath } from "./rolls";

const TUMBLE_MS = 900;
const FLICKER_MS = 70;
const MODES: { id: RollMode; label: string }[] = [
  { id: "normal", label: "Normal" },
  { id: "ventaja", label: "Ventaja" },
  { id: "desventaja", label: "Desventaja" },
];

/** A free roll the player starts from the sheet, e.g. tapping a stat. */
export type RollPreset = { label: string; sides?: number; stat?: StatId; rank?: boolean };

type Props = {
  request?: RollRequest;
  preset?: RollPreset;
  sheet?: Sheet;
  motion: Motion;
  /** Roll as soon as the tray opens: the player shook the phone to open it. */
  autoRoll?: boolean;
  onRoll: (roll: DieRoll, terms: RollTerm[], requestId?: string) => Promise<void>;
  onClose: () => void;
};

export function DiceTray({ request: pending, preset, sheet, motion, autoRoll, onRoll, onClose }: Props) {
  // Keep showing the request after the DM resolves it, so the verdict stays on screen.
  const [request, setRequest] = useState(pending);
  const [sides, setSides] = useState(pending?.sides ?? preset?.sides ?? 20);
  const [mode, setMode] = useState<RollMode>(pending?.mode ?? "normal");
  const [stat, setStat] = useState<StatId | null>(preset?.stat ?? null);
  const [rank, setRank] = useState(preset?.rank ?? false);
  const [extra, setExtra] = useState(0);
  const [faces, setFaces] = useState<number[] | null>(null);
  const [result, setResult] = useState<DieRoll | null>(null);
  const [rolling, setRolling] = useState(false);
  const landing = useRef<number | undefined>(undefined);
  const flicker = useRef<number | undefined>(undefined);

  useEffect(() => {
    // A roll in flight belongs to the request it was made for; take the next one once it lands.
    if (rolling || !pending || pending.id === request?.id) return;
    setRequest(pending);
    setSides(pending.sides);
    setMode(pending.mode ?? "normal");
    setResult(null);
    setFaces(null);
  }, [pending, request, rolling]);

  useEffect(() => () => {
    clearTimeout(landing.current);
    clearInterval(flicker.current);
  }, []);

  const terms: RollTerm[] = request
    ? (request.terms ?? (request.modifier ? [{ label: "Bono", value: request.modifier }] : []))
    : [
        ...(stat && sheet ? [{ label: stat, value: sheet.stats[stat] }] : []),
        ...(rank && sheet?.rank ? [{ label: "Rango", value: sheet.rank }] : []),
        ...(extra ? [{ label: "Otro", value: extra }] : []),
      ];
  const modifier = request ? request.modifier : terms.reduce((sum, term) => sum + term.value, 0);
  const twoDice = sides === 20 && mode !== "normal";

  // A requested roll is answered once; the DM keeps the first result.
  const locked = rolling || Boolean(request && result);

  const roll = () => {
    if (locked) return;
    const final = rollCheck(sides, mode, modifier);
    // Publish now: the tumble is cosmetic, and closing the tray must not lose the roll.
    void onRoll(final, terms, request?.id);
    setRolling(true);
    setResult(null);
    navigator.vibrate?.([25, 40, 25]);
    flicker.current = window.setInterval(() => setFaces(final.rolls.map(() => rollDice(sides).total)), FLICKER_MS);
    landing.current = window.setTimeout(() => {
      clearInterval(flicker.current);
      setFaces(final.rolls);
      setResult(final);
      setRolling(false);
      const kept = keptDie(final.rolls, final.mode);
      navigator.vibrate?.(sides === 20 && (kept === 20 || kept === 1) ? [60, 50, 120] : 45);
    }, TUMBLE_MS);
  };

  useShake(motion.state === "on" && !locked, roll);

  const rolledOnOpen = useRef(false);
  useEffect(() => {
    if (!autoRoll || rolledOnOpen.current) return;
    rolledOnOpen.current = true;
    roll();
  });

  const natural = result ? keptDie(result.rolls, result.mode) : null;
  const crit = sides === 20 && natural === 20;
  const fumble = sides === 20 && natural === 1;
  const outcome = result && request?.dc !== undefined
    ? (crit || (!fumble && result.total >= request.dc) ? "success" : "fail")
    : null;
  const verdict = outcome === "success" ? (crit ? "¡Crítico!" : "Éxito") : outcome === "fail" ? (fumble ? "Pifia" : "Falla") : null;
  const dropped = result?.mode && result.mode !== "normal" && !rolling
    ? (result.rolls[0] === natural ? 1 : 0)
    : null;
  const math = result ? rollMath({ ...result, terms }) : null;
  const reset = () => { setResult(null); setFaces(null); };

  return (
    <BottomSheet label="Dados" className="dice-tray" onClose={onClose}>
      <header className="tray-head">
        <span className="eyebrow">{request ? "El DM te pide una tirada" : "Tirada libre"}</span>
        <h2>{request ? request.label : (preset?.label ?? "Dados")}</h2>
        <p className="tray-formula">
          <span className="dice-notation">{rollFormula(sides, terms, modifier)}</span>
          {request?.dc !== undefined && <span className="tray-dc">CD {request.dc}</span>}
          {request?.mode && request.mode !== "normal" && <span className="tray-dc">Con {request.mode === "ventaja" ? "Ventaja" : "Desventaja"}</span>}
        </p>
      </header>

      {!request && (
        <fieldset className="tray-options" disabled={rolling}>
          <div className="die-picker" role="radiogroup" aria-label="Tipo de dado">
            {DIE_SIDES.map((option) => (
              <button key={option} type="button" role="radio" aria-checked={option === sides} onClick={() => { setSides(option); reset(); }}>
                <DieGlyph sides={option} />
                <span className="dice-notation">d{option}</span>
              </button>
            ))}
          </div>
          {sides === 20 && (
            <div className="segmented" role="radiogroup" aria-label="Ventaja o Desventaja">
              {MODES.map((option) => (
                <button key={option.id} type="button" role="radio" aria-checked={mode === option.id} onClick={() => { setMode(option.id); reset(); }}>
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {sheet && (
            <div className="bonus-row" aria-label="Qué sumás">
              {STAT_IDS.map((id) => (
                <button key={id} type="button" aria-pressed={stat === id} onClick={() => { setStat(stat === id ? null : id); reset(); }}>
                  <span>{id}</span><b>{signed(sheet.stats[id])}</b>
                </button>
              ))}
              {sheet.rank !== undefined && (
                <button type="button" aria-pressed={rank} onClick={() => { setRank(!rank); reset(); }}>
                  <span>Rango</span><b>{signed(sheet.rank)}</b>
                </button>
              )}
            </div>
          )}
        </fieldset>
      )}

      <button
        type="button"
        className={`die-stage${twoDice ? " pair" : ""}${rolling ? " rolling" : ""}${crit ? " crit" : ""}${fumble ? " fumble" : ""}${outcome ? ` ${outcome}` : ""}`}
        onClick={roll}
        disabled={locked}
        aria-label={`Tirar ${twoDice ? "dos d20" : `d${sides}`}`}
      >
        {(twoDice ? [0, 1] : [0]).map((slot) => (
          <DieGlyph key={slot} sides={sides} value={faces?.[slot]} className={`big${slot === dropped ? " dropped" : ""}`} />
        ))}
      </button>

      <div className="tray-result" aria-live="assertive">
        {result && (verdict || math?.includes("=")) ? (
          <>
            {verdict ? <strong className={`verdict-word ${outcome}`}>{verdict}</strong> : <strong className="total">{result.total}</strong>}
            <span className="dice-notation">
              {math}
              {request?.dc !== undefined && ` · CD ${request.dc}`}
            </span>
          </>
        ) : result ? (
          <>
            <span className="visually-hidden">Sacaste {natural}.</span>
            <span className="tray-hint">{modeNote(result) ?? "Tocá el dado para tirar de nuevo"}</span>
          </>
        ) : twoDice ? (
          <span className="tray-hint">{MODE_INFO[mode as "ventaja" | "desventaja"]}</span>
        ) : (
          <MotionHint motion={motion} />
        )}
      </div>

      <footer className="tray-foot">
        {request ? (
          result && !rolling && <button type="button" className="cta" onClick={onClose}>Volver a la mesa</button>
        ) : (
          <div className="stepper" aria-label="Otro modificador">
            <button type="button" disabled={rolling} onClick={() => { setExtra((value) => value - 1); reset(); }} aria-label="Restar uno"><Minus size={16} /></button>
            <span>{extra === 0 ? "Otro" : signed(extra)}</span>
            <button type="button" disabled={rolling} onClick={() => { setExtra((value) => value + 1); reset(); }} aria-label="Sumar uno"><Plus size={16} /></button>
          </div>
        )}
      </footer>
    </BottomSheet>
  );
}

function MotionHint({ motion }: { motion: Motion }) {
  switch (motion.state) {
    case "on":
      return <span className="tray-hint"><Smartphone size={15} /> Agitá el teléfono o tocá el dado</span>;
    case "ask":
      return (
        <button type="button" className="motion-ask" onClick={motion.enable}>
          <Smartphone size={16} /> Activar agitar para tirar
        </button>
      );
    case "insecure":
      return <span className="tray-hint">Tocá el dado para tirar. Para agitar, abrí la mesa con https://</span>;
    default:
      return <span className="tray-hint">Tocá el dado para tirar</span>;
  }
}
