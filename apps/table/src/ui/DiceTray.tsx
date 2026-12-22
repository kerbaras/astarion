import { useEffect, useRef, useState } from "react";
import { Button, Tabs } from "../design/astarion";
import { STAT_IDS, keptDie } from "../protocol/table";
import type { RollMode, RollRequest, RollTerm, Sheet as CharacterSheet, StatId } from "../protocol/table";
import { DIE_SIDES, rollCheck, signed } from "../dice/dice";
import type { DieRoll } from "../dice/dice";
import { keptIndex } from "../dice/throw";
import type { Motion } from "../hooks/useMotion";
import { useShake } from "../hooks/useShake";
import { MODE_INFO } from "./glossary";
import { RollHead, ShakeDie } from "./RollPrompt";
import type { DiceToss } from "./DiceThrow";
import { addsSentence, rollMath } from "./rolls";
import { Sheet } from "./Sheet";
import { STAT_NAMES } from "./seats";

const TUMBLE_MS = 900;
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
  sheet?: CharacterSheet;
  motion: Motion;
  toss: DiceToss;
  /** Roll as soon as the tray opens: the player shook the phone to open it. */
  autoRoll?: boolean;
  onRoll: (roll: DieRoll, terms: RollTerm[], requestId?: string) => Promise<void>;
  onClose: () => void;
};

/** A roll on the phone: one Ciro asked for, or a free one. The outcome is a number and a word. */
export function DiceTray({ request: pending, preset, sheet, motion, toss, autoRoll, onRoll, onClose }: Props) {
  // Keep showing the request after the DM resolves it, so the verdict stays on screen.
  const [request, setRequest] = useState(pending);
  const [sides, setSides] = useState(pending?.sides ?? preset?.sides ?? 20);
  const [mode, setMode] = useState<RollMode>(pending?.mode ?? "normal");
  const [stat, setStat] = useState<StatId | null>(preset?.stat ?? null);
  const [rank, setRank] = useState(preset?.rank ?? false);
  const [result, setResult] = useState<DieRoll | null>(null);
  const [rolling, setRolling] = useState(false);
  const landing = useRef<number | undefined>(undefined);

  useEffect(() => {
    // A roll in flight belongs to the request it was made for; take the next one once it lands.
    if (rolling || !pending || pending.id === request?.id) return;
    setRequest(pending);
    setSides(pending.sides);
    setMode(pending.mode ?? "normal");
    setResult(null);
  }, [pending, request, rolling]);

  useEffect(() => () => {
    clearTimeout(landing.current);
  }, []);

  const terms: RollTerm[] = request
    ? (request.terms ?? (request.modifier ? [{ label: "Bono", value: request.modifier }] : []))
    : [
        ...(stat && sheet ? [{ label: stat, value: sheet.stats[stat] }] : []),
        ...(rank && sheet?.rank ? [{ label: "Rango", value: sheet.rank }] : []),
      ];
  const modifier = request ? request.modifier : terms.reduce((sum, term) => sum + term.value, 0);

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
    const land = () => {
      clearTimeout(landing.current);
      const kept = keptDie(final.rolls, final.mode);
      setResult(final);
      setRolling(false);
      navigator.vibrate?.(sides === 20 && (kept === 20 || kept === 1) ? [60, 50, 120] : 45);
    };
    const thrown = toss.start({ groups: [{ sides, count: final.rolls.length }],
      landing: [{ sides, faces: final.rolls, kept: keptIndex(final.rolls, final.mode) }], onSettled: land });
    if (!thrown) landing.current = window.setTimeout(land, TUMBLE_MS);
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
  const word = result && request?.dc !== undefined
    ? (crit ? "Natural" : !fumble && result.total >= request.dc ? "Logra" : "Falla")
    : crit ? "Natural" : fumble ? "Pifia" : null;
  const reset = () => setResult(null);
  const title = request ? `Tirá ${request.label}` : (preset?.label ?? "Tirada libre");
  const reason = request ? [request.dc !== undefined && `necesitás ${request.dc}`, request.mode && request.mode !== "normal" && `con ${request.mode === "ventaja" ? "Ventaja" : "Desventaja"}`]
    .filter(Boolean).join(" · ") : null;

  return (
    <Sheet label={title} closable={!request} className="roll-sheet" onClose={onClose}
      header={<RollHead asked={Boolean(request)} title={title} onClose={request ? undefined : onClose} reason={reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : null}
        adds={addsSentence(terms.map(({ label, value }) => ({ label: STAT_NAMES[label as StatId] ?? label, value })))} />}
      footer={result && !rolling ? (
        <Button size="lg" onClick={request ? onClose : reset}>{request ? "Volver a la mesa" : "Tirar de nuevo"}</Button>
      ) : null}>
      {!request && !result && (
        <fieldset className="roll-options" disabled={rolling}>
          <legend className="visually-hidden">Qué tirás</legend>
          <div className="choice-buttons die-sides" role="group" aria-label="Tipo de dado">
            {DIE_SIDES.map((option) => (
              <Button key={option} variant="outline" pressed={option === sides} onClick={() => { setSides(option); reset(); }}>d{option}</Button>
            ))}
          </div>
          {sides === 20 && (
            <Tabs label="Ventaja o Desventaja" items={MODES} value={mode} onChange={(id) => { setMode(id); reset(); }} />
          )}
          {sheet && (
            <div className="choice-buttons" role="group" aria-label="Qué sumás">
              {STAT_IDS.map((id) => (
                <Button key={id} variant="outline" pressed={stat === id} onClick={() => { setStat(stat === id ? null : id); reset(); }}>
                  {STAT_NAMES[id]} {signed(sheet.stats[id])}
                </Button>
              ))}
              {sheet.rank !== undefined && (
                <Button variant="outline" pressed={rank} onClick={() => { setRank(!rank); reset(); }}>Rango {signed(sheet.rank)}</Button>
              )}
            </div>
          )}
        </fieldset>
      )}

      {result && !rolling ? (
        <div className="roll-result" aria-live="assertive">
          <p className="roll-total"><span className="roll-total__value">{result.total}</span>{word && <span className="roll-total__word">{word}</span>}</p>
          <p className="roll-readout">{rollMath({ ...result, terms })}{result.mode && result.mode !== "normal" && ` · ${result.rolls.join(" y ")}`}</p>
        </div>
      ) : (
        <>
          <ShakeDie motion={motion} onRoll={roll} disabled={locked} rolling={rolling} />
          {sides === 20 && mode !== "normal" && <p className="roll-hint">{MODE_INFO[mode]}</p>}
        </>
      )}
    </Sheet>
  );
}
