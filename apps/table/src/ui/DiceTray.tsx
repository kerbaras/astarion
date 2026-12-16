import { Minus, Plus, Smartphone, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RollRequest } from "../protocol/table";
import { DIE_SIDES, rollDice, signed } from "../dice/dice";
import type { DieRoll } from "../dice/dice";
import { motionSupported, requestMotion } from "../dice/shake";
import { useShake } from "../hooks/useShake";
import { DieGlyph } from "./Die";

const TUMBLE_MS = 900;
const FLICKER_MS = 70;

type Props = {
  request?: RollRequest;
  onRoll: (roll: DieRoll, requestId?: string) => Promise<void>;
  onClose: () => void;
};

export function DiceTray({ request: pending, onRoll, onClose }: Props) {
  // Keep showing the request after the DM resolves it, so the verdict stays on screen.
  const [request, setRequest] = useState(pending);
  const [sides, setSides] = useState(pending?.sides ?? 20);
  const [modifier, setModifier] = useState(pending?.modifier ?? 0);
  const [face, setFace] = useState<number | null>(null);
  const [result, setResult] = useState<DieRoll | null>(null);
  const [rolling, setRolling] = useState(false);
  const [motion, setMotion] = useState<"unknown" | "on" | "off">(motionSupported() ? "unknown" : "off");
  const landing = useRef<number | undefined>(undefined);
  const flicker = useRef<number | undefined>(undefined);

  useEffect(() => {
    // A roll in flight belongs to the request it was made for; take the next one once it lands.
    if (rolling || !pending || pending.id === request?.id) return;
    setRequest(pending);
    setSides(pending.sides);
    setModifier(pending.modifier);
    setResult(null);
    setFace(null);
  }, [pending, request, rolling]);

  useEffect(() => () => {
    clearTimeout(landing.current);
    clearInterval(flicker.current);
  }, []);

  // A requested roll is answered once; the DM keeps the first result.
  const locked = rolling || Boolean(request && result);

  const roll = () => {
    if (locked) return;
    const final = rollDice(sides, 1, modifier);
    // Publish now: the tumble is cosmetic, and closing the tray must not lose the roll.
    void onRoll(final, request?.id);
    setRolling(true);
    setResult(null);
    navigator.vibrate?.([25, 40, 25]);
    flicker.current = window.setInterval(() => setFace(rollDice(sides).total), FLICKER_MS);
    landing.current = window.setTimeout(() => {
      clearInterval(flicker.current);
      setFace(final.rolls[0]);
      setResult(final);
      setRolling(false);
      navigator.vibrate?.(final.sides === 20 && (final.rolls[0] === 20 || final.rolls[0] === 1) ? [60, 50, 120] : 45);
    }, TUMBLE_MS);
  };

  useShake(motion === "on" && !locked, roll);

  const enableMotion = async () => setMotion((await requestMotion()) ? "on" : "off");
  useEffect(() => {
    // Android and desktop grant motion without a prompt; iOS needs the button.
    const permission = (globalThis.DeviceMotionEvent as unknown as { requestPermission?: unknown } | undefined)?.requestPermission;
    if (motion === "unknown" && typeof permission !== "function") setMotion("on");
  }, [motion]);

  const natural = result?.rolls[0];
  const outcome = result && request?.dc !== undefined ? (result.total >= request.dc ? "success" : "fail") : null;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="dice-tray" role="dialog" aria-modal="true" aria-label="Dados" onClick={(event) => event.stopPropagation()}>
        <span className="grabber" aria-hidden />
        <header className="tray-head">
          <div>
            <span className="eyebrow">{request ? "El DM te pide" : "Tirada libre"}</span>
            <h2>{request ? request.label : "Dados"}</h2>
            {request?.dc !== undefined && <span className="tray-dc">Dificultad {request.dc}</span>}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Cerrar dados"><X size={20} /></button>
        </header>

        {!request && (
          <div className="die-picker" role="radiogroup" aria-label="Tipo de dado">
            {DIE_SIDES.map((option) => (
              <button key={option} type="button" role="radio" aria-checked={option === sides} onClick={() => { setSides(option); setResult(null); setFace(null); }}>
                <DieGlyph sides={option} />
                d{option}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className={`die-stage${rolling ? " rolling" : ""}${natural === sides && sides === 20 ? " crit" : ""}${natural === 1 && sides === 20 && result ? " fumble" : ""}${outcome ? ` ${outcome}` : ""}`}
          onClick={roll}
          disabled={locked}
          aria-label={`Tirar d${sides}`}
        >
          <DieGlyph sides={sides} value={face ?? `d${sides}`} className="big" />
        </button>

        <div className="tray-result" aria-live="assertive">
          {result ? (
            <>
              <strong>{result.total}</strong>
              <span>
                d{result.sides} {result.rolls[0]}{result.modifier !== 0 && ` ${signed(result.modifier)}`}
                {outcome && ` · ${outcome === "success" ? "Éxito" : "Falla"}`}
                {natural === 20 && sides === 20 && " · ¡Crítico!"}
              </span>
            </>
          ) : (
            <span className="tray-hint">
              {motion === "on" ? <><Smartphone size={15} /> Agitá el teléfono o tocá el dado</> : "Tocá el dado para tirar"}
            </span>
          )}
        </div>

        <footer className="tray-foot">
          {request ? (
            <span className="tray-mod">Modificador {signed(modifier)}</span>
          ) : (
            <div className="stepper" aria-label="Modificador">
              <button type="button" onClick={() => setModifier((value) => value - 1)} aria-label="Restar"><Minus size={16} /></button>
              <span>{signed(modifier)}</span>
              <button type="button" onClick={() => setModifier((value) => value + 1)} aria-label="Sumar"><Plus size={16} /></button>
            </div>
          )}
          {motion === "unknown" && (
            <button type="button" className="ghost" onClick={enableMotion}><Smartphone size={16} /> Activar agitar</button>
          )}
        </footer>
      </section>
    </div>
  );
}
