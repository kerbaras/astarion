import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { cryptoRandom } from "../dice/dice";
import type { Random } from "../dice/dice";
import type { Motion } from "../hooks/useMotion";
import { useShake } from "../hooks/useShake";
import type { HostedIntent, HostedRoll, HostedTurn, PlayerIntent, Receipt } from "../protocol/table";
import type { TableSource } from "../sources/source";
import { BottomSheet } from "./BottomSheet";
import { DieGlyph } from "./Die";

type Intent = PlayerIntent | HostedIntent;
type Submission<T = Intent> = T extends Intent ? Omit<T, "inputId" | "turn" | "playerId"> : never;

export function useHostedControls(source: TableSource, turn: number, playerId: string, rollId?: string) {
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const [receipt, setReceipt] = useState<{ turn: number; result: Exclude<Receipt, { kind: "query" }> } | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const key = `${turn}:${rollId ?? ""}`;

  const submit = async (submission: Submission) => {
    if (pending.current || !source.submit) return false;
    pending.current = true;
    setSending(true);
    setReceipt(null);
    try {
      const inputId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const result = await source.submit({ ...submission, inputId, turn, playerId });
      if (result.kind === "query") setAnswer(result.answer);
      else setReceipt({ turn, result });
      if (result.kind === "accepted") setAcknowledged(key);
      return result.kind !== "rejected";
    } finally {
      pending.current = false;
      setSending(false);
    }
  };

  const retry = async () => {
    if (!source.retry || pending.current) return;
    pending.current = true;
    setSending(true);
    setReceipt(null);
    try { await source.retry(turn); }
    catch (error) { setReceipt({ turn, result: { kind: "rejected", error: error instanceof Error ? error.message : "No se pudo retomar el turno." } }); }
    finally { pending.current = false; setSending(false); }
  };
  return { submit, retry, sending, receipt: receipt?.turn === turn ? receipt.result : null,
    clearReceipt: () => setReceipt(null), answer, closeAnswer: () => setAnswer(null), confirmed: key === acknowledged };
}

export function useTurnClock(deadline: number | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => setNow(Date.now());
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [deadline]);
  return deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1_000));
}

const PHASES: Record<HostedTurn["phase"], string> = {
  lobby: "Esperando al grupo",
  waiting: "Recibiendo acciones",
  resolving: "El DM está resolviendo",
  retryable: "Turno en pausa",
  finished: "Partida terminada",
};

function pauseName(state: HostedTurn) {
  return state.pause?.cause === "narration" ? "Pausa del narrador" : "Mesa en pausa";
}

type TurnBarProps = { state: HostedTurn; playerId: string; seconds: number | null; offline?: boolean };

export function HostedTurnBar({ state, playerId, seconds, offline = false }: TurnBarProps) {
  const phaseLabel = offline
    ? state.paused ? `${pauseName(state)} · Sin conexión` : "Sin conexión con el anfitrión"
    : state.paused ? `${pauseName(state)} · Tu asiento sigue activo`
      : state.freeFlow ? "Recibiendo mensajes" : PHASES[state.phase];
  const collecting = !offline && !state.paused && state.phase === "waiting";
  return (
    <div className="hosted-turn">
      <span>{phaseLabel}{collecting && !state.freeFlow && state.ready && " · Confirmaste"}</span>
      {state.combat && <strong>{state.combat.actorId === playerId ? "Combate · Tu turno" : `Combate · ${state.combat.actorName ?? "DM"} · Acción bloqueada`}</strong>}
      {state.combat?.initiative && state.combat.actorId !== playerId && <span>Iniciativa: {state.combat.initiative}</span>}
      {collecting && <span className="hosted-clock">{seconds === null ? "Sin plazo activo" : `${seconds} s`}</span>}
    </div>
  );
}

export function HostedPauseBanner({ state }: { state: HostedTurn }) {
  if (!state.paused) return null;
  const narration = state.pause?.cause === "narration";
  const retryNote = state.pause?.narrationOnly
    ? "El anfitrión puede reintentar solo la narración desde el estado guardado, sin repetir acciones ni tiradas."
    : "El anfitrión puede reintentar el turno desde el estado guardado, sin repetir acciones.";
  return (
    <section className={`pause-banner${narration ? " narration" : ""}`} role="status" aria-live="polite" tabIndex={0}>
      <span className="eyebrow">{narration ? "Pausa del narrador · Asiento conectado" : "Mesa en pausa · Asiento conectado"}</span>
      <strong>{narration ? "Tu asiento y tus acciones están a salvo" : "Tu asiento sigue activo"}</strong>
      <p>
        {narration
          ? `El narrador no pudo validar el relato de este turno y la mesa se pausó para no inventar nada. No te desconectaste ni tenés que volver a entrar. ${retryNote}`
          : "El anfitrión pausó la mesa por un momento. Tus acciones están a salvo; no hace falta volver a entrar ni reenviar nada."}
      </p>
    </section>
  );
}

/** Shown while polls fail: the last known pause stays on screen instead of the table looking resumed. */
export function HostedOfflineBanner({ state }: { state: HostedTurn }) {
  const title = !state.paused ? "La mesa no responde"
    : state.pause?.cause === "narration" ? "La mesa sigue en pausa del narrador" : "La mesa sigue en pausa";
  return (
    <section className="pause-banner offline" role="status" aria-live="polite" tabIndex={0}>
      <span className="eyebrow">Sin conexión con el anfitrión · Reconectando</span>
      <strong>{title}</strong>
      <p>
        Perdimos contacto con la mesa y seguimos intentando solo. Lo que ya enviaste quedó guardado; no hace falta volver a entrar.
        {state.paused && " La pausa sigue hasta que el anfitrión la retome."}
      </p>
    </section>
  );
}

export function makeRollAnswer({ dice }: HostedRoll, random: Random = cryptoRandom) {
  const faces = Array.from({ length: dice.count }, () => random(dice.sides) + 1);
  const total = faces.reduce((sum, face) => sum + face, dice.terms.reduce((sum, term) => sum + term.value, 0));
  return dice.keep ? faces.join(" ") : String(total);
}

export function rollCommand(text: string) {
  const match = /^\/tirar(?:\s+([\s\S]+))?$/i.exec(text.trim());
  return match ? { answer: match[1] ?? "" } : null;
}

export function rollAnswerHint({ count, sides, keep, terms }: HostedRoll["dice"]) {
  if (keep) return `Ingresá los ${count} dados por separado (de 1 a ${sides}).`;
  const modifier = terms.reduce((sum, term) => sum + term.value, 0);
  return `Total entre ${count + modifier} y ${count * sides + modifier}${modifier ? ", con el modificador" : ""}.`;
}

export function HostedRollTray({ request, manual, motion, autoRoll, initialAnswer, sending, error, onSubmit, onClose }: {
  request: HostedRoll; manual: boolean; motion: Motion; autoRoll: boolean; sending: boolean;
  initialAnswer?: string;
  error: string | null;
  onSubmit: (answer?: string) => Promise<boolean>; onClose: () => void;
}) {
  const [answer, setAnswer] = useState(initialAnswer ?? "");
  const didAutoRoll = useRef(false);
  const roll = async (value?: string) => {
    if (sending) return;
    if (value) setAnswer(value);
    if (await onSubmit(value)) onClose();
  };
  const fromPhone = () => void roll(manual ? makeRollAnswer(request) : undefined);
  useShake(motion.state === "on" && !sending, fromPhone);
  useEffect(() => {
    if (autoRoll && !didAutoRoll.current) {
      didAutoRoll.current = true;
      fromPhone();
    }
  });
  const submit = (event: FormEvent) => { event.preventDefault(); void roll(answer.trim() || undefined); };
  return (
    <BottomSheet label="Tirada pendiente" className="info-sheet hosted-roll-sheet" onClose={onClose}>
      <span className="eyebrow">El DM te pide una tirada</span>
      <h2>{request.label}</h2>
      <p className="dice-notation">{request.roll}</p>
      {error && <p className="composer-notice" role="alert">{error}</p>}
      {manual && (
        <form className="gate-fields hosted-roll-form" onSubmit={submit}>
          <label>Respuesta de los dados<input autoComplete="off" value={answer} maxLength={1000} onChange={(event) => setAnswer(event.target.value)} /></label>
          <p>{rollAnswerHint(request.dice)}</p>
          <button type="submit" className="cta" disabled={sending || !answer.trim()}>Enviar resultado</button>
        </form>
      )}
      <div className="sheet-actions">
        {manual && <button type="button" className="ghost" disabled={sending} onClick={fromPhone}><DieGlyph sides={request.dice.sides} /> Tirar con el teléfono</button>}
        <button type="button" className={manual ? "ghost" : "cta"} disabled={sending} onClick={() => void roll()}>Tirar en la mesa</button>
      </div>
      {motion.state === "ask" && <button type="button" className="ghost" onClick={motion.enable}>Activar agitar para tirar</button>}
    </BottomSheet>
  );
}
