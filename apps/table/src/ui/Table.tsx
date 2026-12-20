import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent, ReactNode, TouchEvent } from "react";
import { Aura } from "../design/Aura";
import type { AuraState } from "../design/Aura";
import { Icon } from "../design/Icon";
import type { Handout, Seat, TableEnding } from "../protocol/table";
import { DM_IDENTITY } from "../protocol/table";
import type { ConnectionStatus, TableSource } from "../sources/source";
import { feedId } from "../state/table";
import type { FeedEntry } from "../state/table";
import { useCallVoice } from "../hooks/useCallVoice";
import { useComposerDraft } from "../hooks/useComposerDraft";
import { useMotion } from "../hooks/useMotion";
import { useNarrationAudio } from "../hooks/useNarrationAudio";
import { useShake } from "../hooks/useShake";
import { useTable } from "../hooks/useTable";
import { useViewportHeight } from "../hooks/useViewport";
import { useSeatActivity } from "../hooks/useSeatActivity";
import { useVoice } from "../hooks/useVoice";
import { CallControls } from "./CallControls";
import type { MicMode } from "./CallControls";
import { useCaption } from "./caption";
import type { CaptionSource } from "./caption";
import { Feed } from "./ChatFeed";
import { clock, useElapsed } from "./clock";
import { Composer } from "./Composer";
import { DiceTray } from "./DiceTray";
import type { RollPreset } from "./DiceTray";
import { HandoutViewer, MapFrame, MapsList } from "./Handouts";
import { HostedOfflineNote, HostedPauseNote, HostedRollTray, HostedStatus, clockText, rollCommand, rollTitle, useHostedControls, useTurnClock } from "./HostedControls";
import { Notice } from "./Notice";
import type { NoticeItem } from "./Notice";
import { Disc, NarratorMark } from "./people";
import { PersonajeSheet } from "./Personaje";
import type { CharacterTab } from "./Personaje";
import { ActionRow, Roster, SwitchMark } from "./Roster";
import type { SeatState } from "./Roster";
import { outcomeWord, readRollResult } from "./rolls";
import { InfoSheet, Sheet } from "./Sheet";
import type { Info } from "./Sheet";

export type TableView = "call" | "chat";
type Panel = "personaje" | "mesa" | "mapas";

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "Conectando",
  live: "En vivo",
  reconnecting: "Reconectando",
  replay: "Grabada",
  ended: "Terminada",
  error: "Sin conexión",
};

/** Below this visible height (landscape, or the keyboard is up) the Aura shrinks. */
const SHORT_VIEWPORT_PX = 640;
/** How long the sent tick shows in the caption. */
const SENT_MS = 1200;
/** A held clip longer than this goes out on its own. */
const PTT_CAP_S = 45;
/** A notice covers the header this long, then leaves by itself. */
const NOTICE_MS = 4200;
const SWIPE_PX = 56;

type Props = {
  seat: Seat;
  source: TableSource;
  recorded: boolean;
  draftScope?: string;
  /** Where the seat starts: the live table with Ciro, or the text-only chat. */
  initialView?: TableView;
  onLeave: () => void;
  onRestart: () => void;
  recoveryLink?: () => Promise<string>;
};

export function Table({ seat, source, recorded, draftScope, initialView, onLeave, onRestart, recoveryLink }: Props) {
  const { state, connection, send, isMine } = useTable(source);
  const speech = Boolean(state.hosted?.speech);
  const transcribe = useMemo(() => (speech && source.transcribe ? (audio: Blob) => source.transcribe!(audio) : undefined),
    [source, speech]);
  const voice = useVoice(source.voice, transcribe);
  const narrationAudio = useNarrationAudio(source, state.feed);
  const motion = useMotion();
  const short = useViewportHeight() < SHORT_VIEWPORT_PX;
  const viewKey = draftScope ? `astarion.view:${draftScope}:${seat.id}` : undefined;
  const [view, setView] = useState<TableView>(() => savedView(viewKey) ?? initialView ?? "call");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [characterTab, setCharacterTab] = useState<CharacterTab>("ficha");
  const [mapId, setMapId] = useState<string | null>(null);
  const draftKey = draftScope ? `astarion.draft:${draftScope}:${seat.id}` : undefined;
  const actionDraft = useComposerDraft(draftKey && `${draftKey}:action`);
  const actionText = useRef(actionDraft.text);
  actionText.current = actionDraft.text;
  const queryDraft = useComposerDraft(draftKey && `${draftKey}:query`);
  const [offroll, setOffroll] = useState(false);
  const [focusKey, setFocusKey] = useState<number | undefined>(undefined);
  const [composing, setComposing] = useState(false);
  const [diceSelection, setDice] = useState<{ preset?: RollPreset; autoRoll?: boolean; initialAnswer?: string; real?: boolean } | null>(null);
  const rollCommandDraft = useRef<{ rollId: string; text: string; answer: string } | null>(null);
  const [viewing, setViewing] = useState<Handout | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [seenMaps, setSeenMaps] = useState<number | null>(null);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sent, setSent] = useState(false);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const { status } = connection;
  const playing = status === "live" || status === "replay";
  const dice = playing ? diceSelection : null;
  const hosted = state.hosted;
  const hostedInput = useHostedControls(source, state.turn, seat.id, hosted?.roll?.rollId);
  const seconds = useTurnClock(hosted ? state.deadline : null);
  const canAct = playing && hosted?.canAct && (hosted.freeFlow || (seconds !== 0 && !hostedInput.confirmed));
  const hostedRoll = canAct ? hosted.roll : null;
  const sheet = state.sheets[seat.id];
  const myName = sheet?.name ?? seat.name;
  const party = state.seats.flatMap(({ id }) => (state.sheets[id] ? [state.sheets[id]] : []));
  const requests = playing ? state.requests.filter(({ playerId }) => playerId === seat.id) : [];
  const request = requests[0];
  const unseenMaps = seenMaps === null ? 0 : state.handouts.length - seenMaps;
  const draft = offroll ? queryDraft : actionDraft;
  const unsaved = actionDraft.unsaved || queryDraft.unsaved;
  const elapsed = useElapsed(voice.talking);
  const sessionClock = useElapsed(status !== "connecting");
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    if (!viewKey) return;
    try { sessionStorage.setItem(viewKey, view); } catch { /* Storage can be blocked by the browser. */ }
  }, [view, viewKey]);

  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Handouts already on the table when we sit down are not news.
  useEffect(() => {
    if (status === "connecting") return;
    if (seenMaps === null) setSeenMaps(state.handouts.length);
    else if (panel === "mapas") setSeenMaps(state.handouts.length);
  }, [status, panel, state.handouts.length, seenMaps]);

  // The closing recap is a sheet of its own; a game that ends while a seat reads another takes it there.
  useEffect(() => {
    if (state.ending && status === "ended") setPanel(null);
  }, [state.ending, status]);

  const pushNotice = useCallback((notice: NoticeItem) => {
    setNotices((queue) => (queue.some(({ id }) => id === notice.id) ? queue : [...queue, notice].slice(-4)));
  }, []);
  useEffect(() => {
    if (!notices[0]) return;
    const timer = setTimeout(() => setNotices((queue) => queue.slice(1)), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notices]);

  const nameOf = useCallback((id: string) => (id === seat.id ? "Vos" : state.seats.find((other) => other.id === id)?.name ?? "Alguien"),
    [seat.id, state.seats]);

  const showMap = useCallback((handout: Handout) => {
    setMapId(handout.id);
    setView("call");
  }, []);

  // Everything on the table when this seat sat down is history: it neither animates nor raises notices.
  const atStart = useRef<Set<string> | null>(null);
  const known = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (status === "connecting") return;
    if (atStart.current === null) {
      atStart.current = new Set(state.feed.map(feedId));
      known.current = new Set(atStart.current);
      return;
    }
    for (const entry of state.feed) {
      const id = feedId(entry);
      if (known.current.has(id)) continue;
      known.current.add(id);
      // In the chat the same events are lines in the feed, not pills.
      if (viewRef.current !== "call" || ("snapshot" in entry && entry.snapshot)) continue;
      const notice = feedNotice(entry, nameOf, showMap);
      if (notice) pushNotice(notice);
    }
  }, [state.feed, status, nameOf, pushNotice, showMap]);

  const seated = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (status === "connecting" || state.seats.length === 0) return;
    const ids = new Set(state.seats.map(({ id }) => id));
    if (seated.current) {
      for (const other of state.seats) {
        if (!seated.current.has(other.id) && other.id !== seat.id && viewRef.current === "call") {
          pushNotice({ id: `seat-${other.id}`, lead: { letter: initial(other.name) }, title: other.name, dim: "se sentó a la mesa" });
        }
      }
    }
    seated.current = ids;
  }, [state.seats, status, seat.id, pushNotice]);

  useEffect(() => {
    if (state.presentedHandout) showMap(state.presentedHandout);
  }, [state.presentedHandout, showMap]);

  // A roll Ciro asks for rises by itself at the live table; in the chat it waits as a line with «Tirar».
  const rollKey = request?.id ?? hostedRoll?.rollId;
  const announced = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!rollKey || rollKey === announced.current) return;
    announced.current = rollKey;
    navigator.vibrate?.([30, 60, 30]);
    if (viewRef.current === "call" && !panel) setDice({});
  }, [rollKey, panel]);

  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(false), SENT_MS);
    return () => window.clearTimeout(timer);
  }, [sent]);

  useShake(motion.state === "on" && Boolean(request || hostedRoll) && !dice && !hostedInput.sending, () => openDice({ autoRoll: true }));

  const leave = useCallback(() => {
    if (playing || unsaved) setConfirmLeave(true);
    else onLeave();
  }, [playing, unsaved, onLeave]);

  const restart = () => {
    if (!unsaved || window.confirm("Lo que escribiste no se pudo guardar. ¿Querés volver a entrar y perder ese borrador?")) onRestart();
  };

  const ended = status === "ended" || status === "error";
  // The system back gesture closes the layer on top, puts the map away, or asks before leaving.
  const overlay = Boolean(panel || dice || viewing || info || confirmLeave);
  const back = useRef(() => {});
  back.current = () => {
    if (info) setInfo(null);
    else if (dice) setDice(null);
    else if (viewing) setViewing(null);
    else if (confirmLeave) setConfirmLeave(false);
    else if (panel) setPanel(null);
    else if (mapId) setMapId(null);
    else leave();
  };
  useEffect(() => {
    if (!history.state?.table) history.pushState({ table: true }, "");
    const onPop = () => {
      history.pushState({ table: true }, "");
      back.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const closeInfo = useCallback(() => setInfo(null), []);
  const closeConfirm = useCallback(() => setConfirmLeave(false), []);
  const closePanel = useCallback(() => setPanel(null), []);
  const closeDice = useCallback(() => setDice(null), []);

  function openDice(selection: { preset?: RollPreset; autoRoll?: boolean; initialAnswer?: string; real?: boolean }) {
    setPanel(null);
    setDice(selection);
  }

  const openChat = (asOffroll: boolean) => {
    setOffroll(asOffroll);
    setPanel(null);
    setView("chat");
    setFocusKey((key) => (key ?? 0) + 1);
  };

  // «Usar» drafts a line for the table; it never sends on its own.
  const prefill = (text: string) => {
    actionDraft.setText((current) => (current ? `${current} ${text}` : text));
    setInfo(null);
    openChat(false);
  };

  const closed = {
    connecting: "Conectando con la sala…",
    reconnecting: "Reconectando, esperá un momento…",
    ended: recorded || state.ending ? "La partida terminó" : "Ya no estás en la sala",
    error: "Sin conexión con la sala",
    live: null,
    replay: null,
  }[status];

  const actions = { onInfo: setInfo, onRoll: (preset: RollPreset) => openDice({ preset }), onUse: prefill };
  const dmSpeaking = voice.speakers.includes(DM_IDENTITY);
  const hostedClosed = offroll ? null
    : hosted?.paused
      ? (hosted.pause?.cause === "narration" ? "Pausa del narrador · Asiento activo" : "Mesa en pausa · Asiento activo")
      : canAct || hosted?.canAside ? null : "Esperá tu turno para actuar.";
  const writingClosed = closed ?? (hosted ? hostedInput.sending ? "Enviando…" : hostedClosed : null);
  const callAvailable = status === "live" && voice.dictating && Boolean(hosted && hosted.phase !== "lobby" && hosted.phase !== "finished");
  const callAllowed = callAvailable && view === "call" && !hostedClosed && !hostedRoll && !offroll && !overlay;
  const call = useCallVoice({
    transcribe: callAvailable ? transcribe : undefined,
    allowed: callAllowed,
    turnWindow: {
      kind: hosted?.freeFlow ? "free-flow" : hosted?.canAside ? "aside" : "action",
      turn: state.turn,
      deadline: hosted?.freeFlow || hosted?.canAside ? null : state.deadline,
    },
    blocksMic: narrationAudio.blocksMic,
    send: async (text) => {
      if (!(await hostedInput.submit({ kind: "action", text }))) throw new Error("No se pudo enviar tu mensaje de voz.");
      setSent(true);
    },
  });
  useSeatActivity(source, Boolean(canAct && hosted?.freeFlow && !offroll), draft.text,
    voice.talking || voice.transcribing || call.hearing || call.transcribing);
  const receiptText = hostedInput.receipt?.kind === "accepted" ? "La mesa recibió tu acción."
    : hostedInput.receipt?.kind === "rejected" ? hostedInput.receipt.error : null;
  const createLink = async () => {
    if (!recoveryLink || linkBusy) return;
    setLinkBusy(true);
    setLinkError("");
    try { setLink(await recoveryLink()); }
    catch (error) { setLinkError(error instanceof Error ? error.message : "No se pudo crear el enlace."); }
    finally { setLinkBusy(false); }
  };

  // At the live table Ciro speaks aloud; the chat is text unless the seat turns his voice on.
  const narrationWanted = useRef(true);
  const { available: audioAvailable, enabled: audioEnabled, toggle: toggleAudio } = narrationAudio;
  useEffect(() => {
    if (view === "call" && playing && narrationWanted.current && audioAvailable && !audioEnabled) void toggleAudio();
    // `toggleAudio` is a new function every render; starting once per change of these is enough.
  }, [view, playing, audioAvailable, audioEnabled]);
  const toggleNarration = () => {
    narrationWanted.current = !narrationAudio.enabled;
    void narrationAudio.toggle();
  };

  /** Sends a line as typed or spoken: a roll answer, a private question, or an action for the table. */
  const sendText = async (text: string) => {
    const command = !offroll && hostedRoll ? rollCommand(text) : null;
    if (command && hostedRoll) {
      hostedInput.clearReceipt();
      rollCommandDraft.current = { rollId: hostedRoll.rollId, text: draft.text, answer: command.answer };
      openDice({ initialAnswer: command.answer, real: Boolean(command.answer) });
      return;
    }
    if (!hosted) await send({ kind: "action", playerId: seat.id, text });
    else if (!(await hostedInput.submit({ kind: offroll ? "query" : "action", text }))) throw new Error("Submission rejected");
    draft.clearSent(text);
    setSent(!offroll);
  };

  // A transcribed clip joins whatever is typed and goes out exactly like a typed line.
  const releaseMic = async () => {
    if (!voice.talking) return;
    if (cancelling) {
      setCancelling(false);
      await voice.release(true);
      return;
    }
    const heard = await voice.release();
    if (!heard) return;
    const spoken = [actionText.current.trim(), heard].filter(Boolean).join(" ");
    actionDraft.setText(spoken);
    try {
      await sendText(spoken);
    } catch {
      openChat(false);
    }
  };
  const cancelMic = () => {
    setCancelling(false);
    if (voice.talking) void voice.release(true);
  };
  useEffect(() => {
    if (elapsed >= PTT_CAP_S) void releaseMic();
  });

  const rollPending = Boolean(request || hostedRoll) && !dice;
  const myTurn = Boolean(hosted && canAct && !hosted.freeFlow);
  const resolving = hosted ? hosted.phase === "resolving" && !hosted.paused : state.phase === "resolving";

  // The caption: whatever is being said now.
  const lastLine = state.feed.findLast((entry): entry is Extract<FeedEntry, { kind: "narration" | "action" }> =>
    entry.kind === "narration" || entry.kind === "action");
  const captionSource: CaptionSource | null = lastLine
    ? lastLine.kind === "narration"
      ? { id: lastLine.id, text: lastLine.text, animate: atStart.current !== null && !atStart.current.has(lastLine.id) }
      : { id: lastLine.id, text: lastLine.text, label: nameOf(lastLine.playerId), animate: false }
    : null;
  const caption = useCaption(captionSource);
  const revealing = Boolean(caption && caption.pending && lastLine?.kind === "narration");
  const narrating = narrationAudio.speaking || dmSpeaking || revealing;

  const ciro: { word: string; aura: AuraState } = status === "connecting" || status === "reconnecting" ? { word: "Conectando", aura: "connecting" }
    : ended ? { word: status === "ended" ? "Fin" : "Sin conexión", aura: "connecting" }
    : hosted?.paused ? { word: "En pausa", aura: "connecting" }
    : resolving ? { word: "Resolviendo", aura: "thinking" }
    : narrating ? { word: "Narrando", aura: "speaking" }
    : { word: "Escuchando", aura: "listening" };

  const waiting = status === "connecting" ? "Entrando a la mesa"
    : voice.talking ? cancelling ? "Soltá para cancelar" : `Te escucha Ciro · ${clock(elapsed)}`
    : voice.transcribing || call.transcribing ? "Pasando tu voz a texto"
    : call.hearing ? "Te escucha Ciro"
    : sent ? "Enviado"
    : resolving && !revealing ? "Esperá. Ciro resuelve."
    : hosted?.phase === "lobby" ? "Esperando al grupo"
    : !caption && playing ? "Esperá. Ciro prepara la escena."
    : null;
  const waitingLabel = voice.talking || voice.transcribing || call.hearing || call.transcribing || sent ? "Vos" : undefined;

  // The microphone: an open call, hold-to-talk, or none at all.
  const micMode: MicMode = callAvailable ? "call" : voice.available && playing ? "hold" : "none";
  const holdBlocked = Boolean(hostedClosed) || voice.settling || voice.transcribing || hostedInput.sending;
  const micOpen = micMode === "call" ? call.enabled && call.mic !== "muted" : voice.talking;
  const micLabel = !playing ? closed ?? "Sin conexión"
    : micMode === "call" ? (!call.enabled || call.mic === "muted" ? "Abrir micrófono" : "Silenciar micrófono")
    : micMode === "hold" ? (hostedClosed ? (hosted?.paused ? "Mesa en pausa" : "Esperá tu turno") : hosted && !canAct && hosted.canAside ? "Mantené para un aviso rápido" : "Mantené para hablar")
    : "Sin micrófono. Escribir";
  const tapMic = () => {
    if (micMode === "call") {
      if (!call.enabled) call.toggle();
      else void call.toggleMute();
    } else openChat(false);
  };

  // Sitting down at the live table joins the call once; after a hang-up, joining is the seat's choice.
  const autoJoined = useRef(false);
  useEffect(() => {
    if (view !== "call" || !callAvailable || autoJoined.current) return;
    autoJoined.current = true;
    if (!call.enabled) call.toggle();
  }, [view, callAvailable, call]);

  const hangUp = () => {
    if (call.enabled) call.toggle();
    if (narrationAudio.enabled) void narrationAudio.toggle();
    setMapId(null);
    setView("chat");
  };
  const joinCall = () => {
    autoJoined.current = true;
    setOffroll(false);
    setView("call");
    if (callAvailable && !call.enabled) call.toggle();
  };

  const seatState = (id: string): SeatState => {
    const name = state.seats.find((other) => other.id === id)?.name;
    const composer = hosted?.composing?.find((other) => other.name === name);
    const mine = id === seat.id;
    return {
      talking: voice.speakers.includes(id) || composer?.kind === "talking" || (mine && (voice.talking || call.hearing)),
      typing: composer?.kind === "typing" || (mine && composing),
      muted: mine && micMode === "call" && call.enabled && call.mic === "muted",
      open: mine && micOpen,
      turn: hosted?.combat?.actorId === id,
    };
  };

  // What covers the header for a few seconds; trouble stays until it clears.
  const errorText = voice.error ?? call.error ?? (hostedInput.receipt?.kind === "rejected" && !(dice && hostedRoll) ? receiptText : null);
  const sticky: NoticeItem | null = errorText && dismissed !== errorText ? {
    id: `error-${errorText}`, lead: { icon: "alert" }, title: errorText, alert: true, sticky: true,
    sub: hostedInput.receipt?.kind === "rejected" && hostedInput.receipt.pendingRoll && hostedRoll ? "Tocá para abrir la tirada" : "Tocá para cerrar",
    onClick: () => {
      if (hostedInput.receipt?.kind === "rejected" && hostedInput.receipt.pendingRoll && hostedRoll) { hostedInput.clearReceipt(); openDice({}); }
      else if (voice.error) voice.clearError();
      else if (hostedInput.receipt) hostedInput.clearReceipt();
      else setDismissed(errorText);
    },
  } : status === "reconnecting" ? { id: "reconnecting", lead: { icon: "alert" }, title: "Se cortó la conexión", sub: "Reintentamos solos", sticky: true }
    : voice.available && !voice.dictating && playing && !voice.playback
      ? { id: "playback", lead: { icon: "volume" }, title: "Sonido apagado", sub: "Tocá para escuchar a Ciro", sticky: true, onClick: voice.unlockAudio }
    : narrationAudio.unavailable && dismissed !== "narration"
      ? { id: "narration", lead: { icon: "alert" }, title: "No se pudo leer todo en voz alta", sub: "La historia sigue en el chat", sticky: true, onClick: () => setDismissed("narration") }
    : null;
  // A roll or a map passes in front of a standing warning for a moment, then the warning comes back.
  const notice = (view === "call" ? notices[0] : null) ?? sticky ?? null;

  const mapHandout = mapId ? state.handouts.find(({ id }) => id === mapId) ?? null : null;
  const latestMap = state.handouts.at(-1);
  const answer = hostedInput.answer && (
    <section className="m-private" aria-label="Respuesta privada">
      <div className="m-private__head">
        <Icon name="eye-off" />
        <span className="m-label">Solo vos lo ves</span>
        <button type="button" className="m-iconbtn" onClick={hostedInput.closeAnswer} aria-label="Cerrar respuesta"><Icon name="close" /></button>
      </div>
      {hostedInput.answer.asked && <p className="m-private__asked">Preguntaste: {hostedInput.answer.asked}</p>}
      <p className="m-private__answer">{hostedInput.answer.text}</p>
    </section>
  );
  const pauseNote = hosted && (status === "reconnecting"
    ? <HostedOfflineNote state={hosted} />
    : hosted.paused && status === "live" && (
      <HostedPauseNote state={hosted}>
        <button type="button" className="m-btn m-btn--outline" onClick={() => openChat(true)}>Consulta privada</button>
      </HostedPauseNote>
    ));
  const rollLine = rollPending && (
    <section className="roll-line" role="alert">
      <p className="m-label roll-line__label"><NarratorMark small />Ciro pide una tirada</p>
      <p className="roll-line__title">{rollTitle(request?.label ?? hostedRoll?.label ?? "")}{request?.dc !== undefined && <span> · necesitás {request.dc}</span>}</p>
      <div className="roll-line__actions">
        <button type="button" className="m-btn m-btn--primary" onClick={() => openDice({})}>Tirar</button>
        {hostedRoll && hosted?.manualRolls && (
          <button type="button" className="m-btn m-btn--text" onClick={() => openDice({ real: true })}>Ya tiré con un dado<Icon name="chevron-right" /></button>
        )}
      </div>
    </section>
  );

  const tray = answer || pauseNote || (mapHandout ? <MapFrame handout={mapHandout} onExpand={() => setViewing(mapHandout)} /> : null) || rollLine || null;
  const headerMeta = (
    <span className="m-header__meta">
      {status === "live" && <span className="m-live" aria-hidden="true" />}
      <span>{STATUS_LABEL[status]}</span>
      {playing && <span>{myTurn && seconds !== null ? clockText(seconds) : clock(sessionClock)}</span>}
    </span>
  );
  const title = state.scene?.name ?? source.label;
  const count = (
    <button type="button" className="m-count" onClick={() => setPanel("mesa")} aria-label={`La mesa: ${state.seats.length} ${state.seats.length === 1 ? "lugar" : "lugares"}${unseenMaps > 0 ? ", hay mapas nuevos" : ""}`}>
      <Icon name="users" /><span>{state.seats.length}</span>
      {unseenMaps > 0 && <span className="pip" aria-hidden="true" />}
    </button>
  );

  // Swipe up for Personaje, left for the map, right to put the map away. Touch drags are read from
  // touch events: the browser cancels their pointers as soon as it starts panning.
  const swipe = useRef<{ x: number; y: number; scroll: number } | null>(null);
  const swipeStart = (target: EventTarget, x: number, y: number, scroll: number) => {
    swipe.current = (target as HTMLElement).closest("button, a, input, textarea") ? null : { x, y, scroll };
  };
  const swipeEnd = (x: number, y: number, scroll: number) => {
    const start = swipe.current;
    swipe.current = null;
    // A drag that scrolled a short table was a scroll, not a swipe.
    if (!start || scroll !== start.scroll) return;
    const dx = x - start.x, dy = y - start.y;
    if (dy < -SWIPE_PX && Math.abs(dy) > Math.abs(dx)) setPanel("personaje");
    else if (dx < -SWIPE_PX && Math.abs(dx) > Math.abs(dy) && latestMap) showMap(latestMap);
    else if (dx > SWIPE_PX && Math.abs(dx) > Math.abs(dy) && mapHandout) setMapId(null);
  };
  const swipeHandlers = {
    onTouchStart: (event: TouchEvent<HTMLElement>) => {
      const touch = event.touches[0];
      swipeStart(event.target, touch.clientX, touch.clientY, event.currentTarget.scrollTop);
    },
    onTouchEnd: (event: TouchEvent<HTMLElement>) => {
      const touch = event.changedTouches[0];
      swipeEnd(touch.clientX, touch.clientY, event.currentTarget.scrollTop);
    },
    onTouchCancel: () => { swipe.current = null; },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") swipeStart(event.target, event.clientX, event.clientY, event.currentTarget.scrollTop);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") swipeEnd(event.clientX, event.clientY, event.currentTarget.scrollTop);
    },
  };

  const turnWord = !playing || hosted?.paused ? null : myTurn ? "Te toca" : hostedClosed && hosted && !hosted.freeFlow ? "Esperá tu turno" : null;
  const shown = waiting ?? caption;

  const callView = (
    <main className={`m-root table-call${tray ? " has-tray" : ""}${short ? " is-short" : ""}`} inert={overlay}
      {...swipeHandlers}>
      <header className="m-header table-header">
        <div className="m-header__side">
          <button type="button" className="m-iconbtn" onClick={() => setView("chat")} aria-label="Ver el chat de la mesa"><Icon name="text" /></button>
        </div>
        <div className="m-header__mid"><h1 className="m-header__title">{title}</h1>{headerMeta}</div>
        <div className="m-header__side m-header__side--end">{count}</div>
      </header>
      <Aura state={ciro.aura} compact={Boolean(tray) || short} />
      {latestMap && (
        <button type="button" className={`edge-hint${mapHandout ? " is-left" : ""}`} onClick={() => (mapHandout ? setMapId(null) : showMap(latestMap))}
          aria-label={mapHandout ? "Volver a la mesa" : "Ver el mapa"}>
          <span className="m-edge" />
        </button>
      )}
      <div className="ciro">
        <h2 className="ciro-name">Ciro</h2>
        <p className="ciro-state">
          <span className="m-label m-state" role="status">{ciro.word}</span>
          {turnWord && <span className="m-label">· {turnWord}</span>}
        </p>
      </div>
      <div className={`m-caption table-caption${waiting ? " m-caption--waiting" : ""}`} onClick={() => setView("chat")}>
        {(waiting ? waitingLabel : caption?.label) && <span className="m-label">{waiting ? waitingLabel : caption?.label}</span>}
        {shown && (waiting
          ? <p className="m-caption__text" role="status">{waiting}</p>
          : <p className="m-caption__text">
              <span aria-hidden="true">{caption!.spoken}{caption!.spoken && caption!.pending ? " " : ""}<span className="m-caption__pending">{caption!.pending}</span></span>
              <span className="visually-hidden">{[caption!.spoken, caption!.pending].filter(Boolean).join(" ")}</span>
            </p>)}
      </div>
      <div className="table-tray">
        {tray ?? (
          <button type="button" className="seats-button" onClick={() => setPanel("mesa")} aria-label="Ver quién está en la mesa">
            <ul className="m-seats">
              {state.seats.map((other) => {
                const mine = other.id === seat.id;
                const seatNow = seatState(other.id);
                return (
                  <li key={other.id} className={`m-seat${seatNow.talking ? " m-seat--speaking" : ""}`}>
                    <Disc name={other.name} large speaking={seatNow.talking} muted={seatNow.muted} down={state.sheets[other.id]?.down} />
                    <span className="m-seat__name">{mine ? "Vos" : other.name}</span>
                  </li>
                );
              })}
            </ul>
          </button>
        )}
      </div>
      <CallControls
        writeBadge={Boolean(actionDraft.text.trim())}
        onWrite={() => openChat(false)}
        onHangUp={hangUp}
        mic={{
          mode: micMode, open: micOpen, ready: micMode === "hold" && !holdBlocked && playing, label: micLabel,
          disabled: !playing || (micMode === "hold" && holdBlocked && !voice.talking) || (micMode === "call" && call.mic === "opening"),
          held: voice.talking, onTap: tapMic,
          onPress: () => { if (!voice.talking && !voice.settling) { setCancelling(false); voice.press(); } },
          onRelease: () => void releaseMic(),
          onCancel: cancelMic,
          onCancelling: setCancelling,
        }}
      />
      <button type="button" className="m-swipe table-swipe" onClick={() => setPanel("personaje")} aria-label="Ver tu personaje">
        <Icon name="chevron-up" /><span className="m-label">Personaje</span>
      </button>
    </main>
  );

  const composingNote = hosted?.freeFlow ? composingText(hosted.composing ?? []) : null;
  const chatView = (
    <main className="m-root table-chat" inert={overlay}>
      <header className="m-header table-header">
        <div className="m-header__side">
          <button type="button" className="m-iconbtn" onClick={() => setPanel("personaje")} aria-label={`Personaje: ${myName}`}><Icon name="user" /></button>
        </div>
        <div className="m-header__mid"><h1 className="m-header__title">{title}</h1>{headerMeta}</div>
        <div className="m-header__side m-header__side--end">{count}</div>
      </header>
      <div className="chat-ciro">
        <NarratorMark speaking={narrating} />
        <span className="m-row__text">
          <span className="chat-ciro__name">Ciro</span>
          <span className="m-label m-state" role="status">{ciro.word}</span>
        </span>
        {playing && (
          <button type="button" className="m-btn m-btn--text chat-join" onClick={joinCall}>
            <Icon name="phone" size="sm" />Entrar a la llamada
          </button>
        )}
      </div>
      <Feed
        feed={hosted ? state.feed.filter((entry) => entry.kind !== "table_note"
          || !entry.text.startsWith("No se pudo completar el turno.")
          || (!hosted.paused && (entry.turn ?? state.turn) >= state.turn)) : state.feed}
        seats={state.seats}
        isMine={(entry) => hosted && (entry.kind === "action" || entry.kind === "roll") ? entry.playerId === seat.id : isMine(entry)}
        speaking={narrationAudio.speaking && state.feed.findLast((entry) => entry.kind === "narration")
          ? feedId(state.feed.findLast((entry) => entry.kind === "narration")!) : undefined}
        onOpen={setViewing}
        empty={playing || status === "connecting" ? <Waiting live={!recorded} /> : null}
        footer={<>{pauseNote}{answer}{rollLine}</>}
      />
      <div className="chat-foot">
        {composingNote && <p className="m-label chat-composing" role="status">{composingNote}</p>}
        {hosted && (playing || status === "reconnecting") && (
          <div className="chat-status">
            <HostedStatus state={hosted} playerId={seat.id} seconds={seconds} offline={status === "reconnecting"} narrating={narrationAudio.speaking} />
            {status === "live" && !narrationAudio.speaking && !hosted.paused && (hosted.phase === "retryable"
              ? <button type="button" className="m-btn m-btn--text" disabled={hostedInput.sending || Boolean(hosted.pauseReason)} onClick={() => void hostedInput.retry()}>Retomar turno</button>
              : <button type="button" className="m-btn m-btn--text" disabled={!passable(hosted, canAct, hostedRoll, hostedInput.sending, hostedInput.confirmed, seconds)}
                  onClick={() => void hostedInput.submit({ kind: "ready" })}>Pasar turno</button>)}
          </div>
        )}
        {hosted?.pauseReason && <p className="chat-note" role="status">{hosted.pauseReason}</p>}
        <Composer
          key={offroll ? "offroll" : "action"}
          name={myName}
          text={draft.text}
          onText={draft.setText}
          closed={writingClosed}
          onFocus={setComposing}
          offroll={offroll}
          onOffroll={hosted && status === "live" ? setOffroll : undefined}
          prompt={!offroll && hostedRoll ? "Respondé con /tirar" : undefined}
          reportFailure={!hosted}
          focusKey={focusKey}
          onSend={async (text) => {
            try {
              await sendText(text);
            } catch (error) {
              // The host's reason (and any roll shortcut) shows as a notice.
              if (!hosted) throw error;
            }
          }}
        />
      </div>
    </main>
  );

  const ciroState = ciro.word;
  return (
    <div className={`m-root table table--${view}`}>
      {view === "call" ? callView : chatView}
      {notice && <Notice key={notice.id} notice={notice} />}

      {panel === "personaje" && (
        <PersonajeSheet sheet={sheet} name={seat.name} party={party} seats={state.seats} tab={characterTab} onTab={setCharacterTab}
          onClose={closePanel} {...actions} />
      )}

      {panel === "mesa" && (
        <Roster seats={state.seats} sheets={state.sheets} me={seat.id} ciroState={ciroState} ciroSpeaking={narrating} seatState={seatState} onClose={closePanel}>
          <h3 className="m-label sheet-section"><span>En la mesa</span></h3>
          <ul className="rows">
            {narrationAudio.available && (
              <ActionRow icon="volume" title="Narración en voz alta" note={narrationAudio.enabled ? "Ciro lee cada pasaje" : "Solo texto"}
                role="switch" aria-checked={narrationAudio.enabled} end={<SwitchMark on={narrationAudio.enabled} />} onClick={toggleNarration} />
            )}
            {voice.available && !voice.dictating && voice.playback && (
              <ActionRow icon="volume" title="Voz de Ciro" note="En la sala en vivo" role="switch" aria-checked={!voice.dmMuted}
                end={<SwitchMark on={!voice.dmMuted} />} onClick={voice.toggleDm} />
            )}
            <ActionRow icon="map" title="Mapas e imágenes"
              note={unseenMaps > 0 ? `${unseenMaps === 1 ? "Uno nuevo" : `${unseenMaps} nuevos`}` : state.handouts.length === 0 ? "Todavía ninguno" : `${state.handouts.length} ${state.handouts.length === 1 ? "compartido" : "compartidos"}`}
              end={unseenMaps > 0 ? <span className="m-label">Nuevo</span> : undefined} onClick={() => setPanel("mapas")} />
            {hosted && status === "live" && (
              <ActionRow icon="eye-off" title="Consulta privada" note="Preguntá por tu ficha o las reglas" onClick={() => openChat(true)} />
            )}
            <ActionRow icon="d20" title="Tirar dados" note="Una tirada libre" disabled={!playing} onClick={() => openDice({})} />
            <ActionRow icon="hang-up" title="Dejar la mesa" onClick={() => { setPanel(null); leave(); }} />
          </ul>
          {hosted && status === "live" && Boolean(state.scene?.clues?.length) && (
            <>
              <h3 className="m-label sheet-section"><span>Pistas de la escena</span></h3>
              <ul className="rows">
                {state.scene?.clues?.map((clue, index) => <li key={index} className="m-row"><span className="m-row__text"><span className="m-row__note sheet-clue">{clue}</span></span></li>)}
              </ul>
            </>
          )}
        </Roster>
      )}

      {panel === "mapas" && (
        <Sheet label="Mapas e imágenes" onClose={closePanel}>
          <MapsList handouts={state.handouts} onOpen={setViewing} />
        </Sheet>
      )}

      {viewing && !dice && <HandoutViewer handout={viewing} onClose={() => setViewing(null)} />}
      {dice && hostedRoll && !dice.preset && (
        <HostedRollTray key={hostedRoll.rollId} request={hostedRoll} manual={hosted!.manualRolls} motion={motion}
          autoRoll={Boolean(dice.autoRoll)} initialAnswer={dice.initialAnswer} initialReal={dice.real} sending={hostedInput.sending}
          error={hostedInput.receipt?.kind === "rejected" && !hostedInput.receipt.pendingRoll ? receiptText : null}
          onSubmit={async (rolled) => {
            const commandDraft = rollCommandDraft.current;
            const accepted = await hostedInput.submit({ kind: "roll_answer", rollId: hostedRoll.rollId, answer: rolled });
            if (accepted && commandDraft?.rollId === hostedRoll.rollId) {
              if (commandDraft.answer === (rolled ?? "")) actionDraft.clearSent(commandDraft.text);
              rollCommandDraft.current = null;
            }
            return accepted;
          }} onClose={closeDice} />
      )}
      {dice && (!hostedRoll || dice.preset) && (
        <DiceTray
          request={dice.preset ? undefined : request}
          preset={dice.preset}
          sheet={sheet}
          motion={motion}
          autoRoll={dice.autoRoll}
          onClose={closeDice}
          onRoll={(roll, _terms, requestId) =>
            hosted ? Promise.resolve()
              : send({ kind: "roll", playerId: seat.id, requestId, sides: roll.sides, rolls: roll.rolls, modifier: roll.modifier, mode: roll.mode })
          }
        />
      )}
      {info && <InfoSheet info={playing ? info : { ...info, action: undefined }} nested={Boolean(panel)} onClose={closeInfo} />}
      {confirmLeave && (
        <Sheet label="Dejar la mesa" title="¿Dejar la mesa?" kicker={recorded ? "Partida grabada" : "Mesa en vivo"} onClose={closeConfirm}
          footer={
            <div className="button-row">
              <button type="button" className="m-btn m-btn--outline" onClick={closeConfirm}>Quedarme</button>
              <button type="button" className="m-btn m-btn--primary" onClick={onLeave}>Salir</button>
            </div>
          }>
          <p className="sheet-text">{recorded ? "Si volvés, la partida grabada empieza de nuevo." : "Tu grupo sigue jugando. Podés volver a entrar con el mismo personaje."}</p>
          {unsaved && <p className="sheet-text sheet-muted">Lo que escribiste no se pudo guardar. Si salís, vas a perder ese borrador.</p>}
          {recoveryLink && status === "live" && (
            <div className="recovery">
              <button type="button" className="m-btn m-btn--text" disabled={linkBusy} onClick={() => void createLink()}>Crear enlace de recuperación<Icon name="chevron-right" /></button>
              {linkError && <p className="sheet-text sheet-muted" role="alert">{linkError}</p>}
              {link && <p className="sheet-text sheet-muted"><a href={link} target="_blank" rel="noreferrer">Recuperar este asiento</a> · Privado, válido por 5 min y de un solo uso.</p>}
            </div>
          )}
        </Sheet>
      )}
      {ended && !confirmLeave && (
        <Ending recorded={recorded} ending={state.ending} status={status} detail={connection.detail} turns={state.turn}
          onRestart={restart} onLeave={leave} />
      )}
    </div>
  );
}

function savedView(key: string | undefined): TableView | null {
  try {
    const value = key ? sessionStorage.getItem(key) : null;
    return value === "call" || value === "chat" ? value : null;
  } catch {
    return null;
  }
}

const initial = (name: string) => name.charAt(0).toUpperCase();

/** A roll or a shown map, as the notice that covers the header for a few seconds. */
function feedNotice(entry: FeedEntry, nameOf: (id: string) => string, onMap: (handout: Handout) => void): NoticeItem | null {
  switch (entry.kind) {
    case "roll": {
      const who = nameOf(entry.playerId);
      const word = outcomeWord(entry);
      return { id: entry.id, lead: { letter: initial(who) }, title: who, dim: `· ${entry.label}`,
        num: { value: String(entry.total), word }, inverse: word === "Natural" };
    }
    case "roll_result": {
      const roll = readRollResult(entry);
      return { id: entry.id, lead: { letter: initial(roll.who) }, title: roll.who, dim: roll.what && `· ${roll.what}`,
        num: roll.value ? { value: roll.value, word: roll.word } : undefined, inverse: roll.natural === 20 };
    }
    case "handout":
      return { id: `handout-${entry.handout.id}`, lead: { icon: "map" }, title: `Ciro muestra ${entry.handout.kind === "map" ? "un mapa" : "una imagen"}`,
        aside: { icon: "arrow-left", text: "Deslizá" }, onClick: () => onMap(entry.handout) };
    default:
      return null;
  }
}

function passable(hosted: NonNullable<ReturnType<typeof useTable>["state"]["hosted"]>, canAct: boolean | undefined, roll: unknown, sending: boolean, confirmed: boolean, seconds: number | null) {
  return Boolean(canAct) && !roll && !sending && !(hosted.freeFlow && (hosted.phase !== "waiting" || hosted.ready || confirmed || seconds === 0));
}

function Waiting({ live }: { live: boolean }) {
  return (
    <div className="chat-waiting" aria-busy="true">
      <p className="m-label"><NarratorMark small /> {live ? "Esperando a Ciro" : "Preparando la mesa"}</p>
      <span className="line" /><span className="line" /><span className="line short" />
    </div>
  );
}

type EndingProps = {
  recorded: boolean;
  ending?: TableEnding;
  status: "ended" | "error";
  detail?: string;
  turns: number;
  onRestart: () => void;
  onLeave: () => void;
};

const ENDINGS: Record<TableEnding["outcome"], { title: string; body: (turn: number) => string }> = {
  completed: { title: "La aventura terminó", body: (turn) => `Terminó en el turno ${turn}.` },
  defeated: { title: "El grupo cayó", body: (turn) => `Nadie quedó en pie en el turno ${turn}.` },
  stalled: { title: "La mesa se detuvo", body: (turn) => `El combate quedó sin acciones en el turno ${turn}.` },
  closed: { title: "El anfitrión cerró la mesa", body: () => "La partida terminó antes de empezar." },
};

function EndingSheet({ label, title, children, footer, onLeave }: { label: string; title: string; children: ReactNode; footer: ReactNode; onLeave: () => void }) {
  return (
    <Sheet label={title} title={title} kicker={label} closable={false} className="ending" onClose={onLeave} footer={footer}>
      {children}
    </Sheet>
  );
}

function Ending({ recorded, ending, status, detail, turns, onRestart, onLeave }: EndingProps) {
  if (status === "ended" && ending) {
    const { title, body } = ENDINGS[ending.outcome];
    return (
      <EndingSheet label="Fin de la partida" title={title} onLeave={onLeave}
        footer={<button type="button" className="m-btn m-btn--primary m-btn--block" onClick={onLeave}>Salir de la mesa</button>}>
        <p className="sheet-text sheet-muted">{body(turns)}</p>
        {ending.recap.length > 0 && (
          <ol className="rows ending-list" aria-label="Lo que logró el grupo">
            {ending.recap.map((line) => <li key={line} className="m-row"><span className="m-row__text"><span className="m-row__title">{line}</span></span></li>)}
          </ol>
        )}
      </EndingSheet>
    );
  }
  const finished = recorded && status === "ended";
  return (
    <EndingSheet onLeave={onLeave}
      label={finished ? "Fin de la partida" : status === "error" ? "No pudimos entrar" : "Te desconectaste"}
      title={finished ? "Hasta acá llegó el grupo" : status === "error" ? "La sala no responde" : "Saliste de la sala"}
      footer={
        <div className="button-row">
          <button type="button" className="m-btn m-btn--outline" onClick={onLeave}>Elegir personaje</button>
          <button type="button" className="m-btn m-btn--primary" onClick={onRestart}>{finished ? "Verla de nuevo" : "Volver a entrar"}</button>
        </div>
      }>
      <p className="sheet-text sheet-muted">{finished ? `La grabada termina en el turno ${turns}. La historia sigue en la próxima sesión.` : detail}</p>
    </EndingSheet>
  );
}

function composingText(seats: readonly { name: string; kind: "typing" | "talking" }[]) {
  if (!seats.length) return null;
  const clause = (kind: "typing" | "talking") => {
    const names = seats.filter((seat) => seat.kind === kind).map(({ name }) => name);
    if (!names.length) return null;
    const verb = kind === "talking" ? "hablando" : "escribiendo";
    return names.length === 1 ? `${names[0]} está ${verb}`
      : `${names.slice(0, -1).join(", ")} y ${names.at(-1)} están ${verb}`;
  };
  return `${[clause("talking"), clause("typing")].filter(Boolean).join(" · ")}…`;
}
