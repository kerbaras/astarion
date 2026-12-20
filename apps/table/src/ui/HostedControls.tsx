import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button, D20Grid, Label } from "../design/astarion";
import { cryptoRandom } from "../dice/dice";
import type { Random } from "../dice/dice";
import type { Motion } from "../hooks/useMotion";
import { useShake } from "../hooks/useShake";
import type { HostedIntent, HostedRoll, HostedTurn, PlayerIntent, Receipt } from "../protocol/table";
import type { TableSource } from "../sources/source";
import { RollHead, ShakeDie, addsSentence, pickerReadout } from "./RollPrompt";
import { Sheet } from "./Sheet";

type Intent = PlayerIntent | HostedIntent;
type Submission<T = Intent> = T extends Intent ? Omit<T, "inputId" | "turn" | "playerId"> : never;

export function useHostedControls(source: TableSource, turn: number, playerId: string, rollId?: string) {
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const [receipt, setReceipt] = useState<{ turn: number; result: Exclude<Receipt, { kind: "query" }> } | null>(null);
  const [answer, setAnswer] = useState<{ asked: string; text: string } | null>(null);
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
      if (result.kind === "query") setAnswer({ asked: submission.kind === "query" ? submission.text : "", text: result.answer });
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
  resolving: "Ciro resuelve",
  retryable: "Turno en pausa",
  finished: "Partida terminada",
};

function pauseName(state: HostedTurn) {
  return state.pause?.cause === "narration" ? "Pausa del narrador" : "Mesa en pausa";
}

/** What the hosted table is doing now, in a few words. */
export function hostedStatus(state: HostedTurn, playerId: string, { offline = false, narrating = false } = {}) {
  const combat = state.combat;
  const mine = combat?.actorId === playerId;
  return offline
    ? state.paused ? `${pauseName(state)} · Sin conexión` : "Sin conexión con el anfitrión"
    : state.paused ? `${pauseName(state)} · Tu asiento sigue activo`
      : narrating ? "Ciro está narrando"
        : combat ? (mine ? "Combate · Tu turno" : `Combate · ${combat.actorName ?? "Ciro"} · Acción bloqueada`)
          : state.freeFlow ? "Recibiendo mensajes" : PHASES[state.phase];
}

type StatusProps = { state: HostedTurn; playerId: string; seconds: number | null; offline?: boolean; narrating?: boolean };

/** One mono line over the composer: what the table is doing, the turn clock, and the initiative order while waiting. */
export function HostedStatus({ state, playerId, seconds, offline = false, narrating = false }: StatusProps) {
  const combat = state.combat;
  const mine = combat?.actorId === playerId;
  const collecting = !offline && !state.paused && state.phase === "waiting";
  return (
    <div className="table-status">
      <Label as="p" className="table-status__line" role="status">
        <span>{hostedStatus(state, playerId, { offline, narrating })}{collecting && !state.freeFlow && state.ready && " · Confirmaste"}</span>
        {collecting && seconds !== null && !narrating && <span className="table-status__clock">{clockText(seconds)}</span>}
      </Label>
      {combat?.initiative && !mine && !offline && <Label as="p" className="table-status__line">Iniciativa: {combat.initiative}</Label>}
    </div>
  );
}

export const clockText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** A note in the tray for something the table is waiting on: a pause or a lost host. */
export function TableNote({ label, title, children, actions }: { label: string; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="table-note" role="status" aria-live="polite" tabIndex={0}>
      <Label icon="alert">{label}</Label>
      <h2 className="table-note__title">{title}</h2>
      <p className="table-note__text">{children}</p>
      {actions && <div className="table-note__actions">{actions}</div>}
    </section>
  );
}

/** The open lobby: who has sat down so far, and the button any of them presses to start the game for everyone. */
export function HostedLobbyNote({ names, onStart }: { names: string[]; onStart?: () => Promise<void> }) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    if (!onStart || starting) return;
    setStarting(true);
    setError("");
    try { await onStart(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo empezar la partida."); }
    finally { setStarting(false); }
  };
  return (
    <TableNote label="Sala abierta" title={`En la mesa: ${names.join(", ")}`}
      actions={onStart && <Button disabled={starting} onClick={() => void start()}>{starting ? "Empezando…" : "Empezar la partida"}</Button>}>
      {error || "Compartí el enlace con quien falte. Cuando estén todos, cualquiera empieza la partida; después ya no se suman personajes."}
    </TableNote>
  );
}

/** A pause, told where the next narration would land. */
export function HostedPauseNote({ state, children }: { state: HostedTurn; children?: ReactNode }) {
  if (!state.paused) return null;
  const narration = state.pause?.cause === "narration";
  const retryNote = state.pause?.narrationOnly
    ? "El anfitrión puede reintentar solo la narración desde el estado guardado, sin repetir acciones ni tiradas."
    : "El anfitrión puede reintentar el turno desde el estado guardado, sin repetir acciones.";
  return (
    <TableNote label={`${pauseName(state)} · Tu asiento sigue activo`}
      title={narration ? "Tu asiento y tus acciones están a salvo" : "Tu asiento sigue activo"} actions={children}>
      {narration
        ? `Ciro no pudo validar el relato de este turno y la mesa se pausó para no inventar nada. No te desconectaste ni tenés que volver a entrar. ${retryNote}`
        : "El anfitrión pausó la mesa por un momento. Tus acciones están a salvo; no hace falta volver a entrar ni reenviar nada."}
    </TableNote>
  );
}

/** Shown while polls fail: the last known pause stays on screen instead of the table looking resumed. */
export function HostedOfflineNote({ state }: { state: HostedTurn }) {
  const title = !state.paused ? "La mesa no responde"
    : state.pause?.cause === "narration" ? "La mesa sigue en pausa del narrador" : "La mesa sigue en pausa";
  return (
    <TableNote label="Sin conexión con el anfitrión · Reintentamos solos" title={title}>
      Perdimos contacto con la mesa y seguimos intentando solos. Lo que ya enviaste quedó guardado; no hace falta volver a entrar.
      {state.paused && " La pausa sigue hasta que el anfitrión la retome."}
    </TableNote>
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

/** The command for a roll: "Tirá Percibir", also when the host labels it "prueba de Percibir". */
export const rollTitle = (label: string) => `Tirá ${label.replace(/^prueba de\s+/i, "")}`;

/** A roll the host asks for: shake to roll, or say what a real die showed. It has no close icon; the scrim puts it away. */
export function HostedRollTray({ request, manual, motion, autoRoll, initialAnswer, initialReal, sending, error, onSubmit, onClose }: {
  request: HostedRoll; manual: boolean; motion: Motion; autoRoll: boolean; sending: boolean;
  initialAnswer?: string;
  /** Opens on the real-die answer instead of the shake. */
  initialReal?: boolean;
  error: string | null;
  onSubmit: (answer?: string) => Promise<boolean>; onClose: () => void;
}) {
  const { dice } = request;
  const modifier = dice.terms.reduce((sum, term) => sum + term.value, 0);
  const single = dice.count === 1 && !dice.keep;
  const typed = initialAnswer?.trim() ?? "";
  const typedFace = single && /^-?\d+$/.test(typed) ? Number(typed) - modifier : null;
  const [real, setReal] = useState((Boolean(typed) || Boolean(initialReal)) && manual);
  const [face, setFace] = useState<number | null>(typedFace !== null && typedFace >= 1 && typedFace <= dice.sides ? typedFace : null);
  const [answer, setAnswer] = useState(single ? "" : typed);
  const didAutoRoll = useRef(false);
  const roll = async (value?: string) => {
    if (sending) return;
    if (await onSubmit(value)) onClose();
  };
  const fromPhone = () => void roll(manual ? makeRollAnswer(request) : undefined);
  useShake(motion.state === "on" && !sending && !real, fromPhone);
  useEffect(() => {
    if (autoRoll && !didAutoRoll.current) {
      didAutoRoll.current = true;
      fromPhone();
    }
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (single) { if (face !== null) void roll(String(face + modifier)); }
    else void roll(answer.trim() || undefined);
  };
  const ready = single ? face !== null : Boolean(answer.trim());
  return (
    <Sheet label={rollTitle(request.label)} closable={false} className="roll-sheet" onClose={onClose}
      header={<RollHead asked title={rollTitle(request.label)} reason={request.roll} adds={addsSentence(dice.terms)} />}>
      {error && <p className="composer-note" role="alert">{error}</p>}
      {!real ? (
        <>
          <ShakeDie motion={motion} onRoll={fromPhone} disabled={sending} rolling={sending} />
          {manual && <Button variant="link" chevron className="roll-real" onClick={() => setReal(true)}>Ya tiré con un dado</Button>}
        </>
      ) : (
        <form className="roll-real-form" onSubmit={submit}>
          {single ? (
            <D20Grid sides={dice.sides} value={face} onPick={setFace} label={`Lo que salió en el d${dice.sides}`}
              readout={face === null ? rollAnswerHint(dice) : pickerReadout(face, dice.sides, dice.terms)} />
          ) : (
            <>
              <Label as="label" htmlFor="roll-answer">Lo que salió</Label>
              <input id="roll-answer" className="field" inputMode={dice.keep ? "text" : "numeric"} autoComplete="off" value={answer} maxLength={1000}
                onChange={(event) => setAnswer(event.target.value)} />
              <p className="roll-hint">{rollAnswerHint(dice)}</p>
            </>
          )}
          <Button size="lg" type="submit" disabled={sending || !ready}>Enviar tirada</Button>
          <Button variant="link" chevron className="roll-real" onClick={() => setReal(false)}>Tirar con el teléfono</Button>
        </form>
      )}
    </Sheet>
  );
}
