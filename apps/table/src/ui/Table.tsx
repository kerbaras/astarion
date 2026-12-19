import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";
import { Ribbon } from "../design/Ribbon";
import type { Handout, Seat, TableEnding } from "../protocol/table";
import { DM_IDENTITY } from "../protocol/table";
import type { ConnectionStatus, TableSource } from "../sources/source";
import { feedId } from "../state/table";
import { useCallVoice } from "../hooks/useCallVoice";
import { useComposerDraft } from "../hooks/useComposerDraft";
import { useMotion } from "../hooks/useMotion";
import { useNarrationAudio } from "../hooks/useNarrationAudio";
import { useShake } from "../hooks/useShake";
import { useTable } from "../hooks/useTable";
import { useViewportHeight } from "../hooks/useViewport";
import { useSeatActivity } from "../hooks/useSeatActivity";
import { useVoice } from "../hooks/useVoice";
import { BottomSheet, InfoSheet, SheetHead } from "./BottomSheet";
import type { Info } from "./BottomSheet";
import { Composer } from "./Composer";
import { DiceTray } from "./DiceTray";
import type { RollPreset } from "./DiceTray";
import { Dock, DockSide, Talk, clock, useElapsed } from "./Dock";
import type { TalkFace } from "./Dock";
import { Feed, LiveLines } from "./Feed";
import { HandoutToast, HandoutViewer, MapsList } from "./Handouts";
import { HostedOfflineNote, HostedPauseNote, HostedRollTray, HostedStrip, rollCommand, useHostedControls, useTurnClock } from "./HostedControls";
import { GrimoirePanel, PackPanel, SheetPanel } from "./Panels";
import { Disc, Vitals, sheetCaption } from "./Vitals";
import { seatClass } from "./seats";

type Panel = "personaje" | "escribir" | "menu" | "mapas";
type CharacterTab = "ficha" | "grimorio" | "bolso";

const CHARACTER_TABS: { id: CharacterTab; label: string }[] = [
  { id: "ficha", label: "Ficha" },
  { id: "grimorio", label: "Grimorio" },
  { id: "bolso", label: "Bolso" },
];

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "Conectando",
  live: "En vivo",
  reconnecting: "Reconectando",
  replay: "Grabada",
  ended: "Terminada",
  error: "Sin conexión",
};

/** Below this visible height (landscape, or the keyboard is up) the chrome condenses. */
const SHORT_VIEWPORT_PX = 560;
/** How long the talk control shows the sent tick. */
const SENT_MS = 1200;
/** A held clip longer than this goes out on its own. */
const PTT_CAP_S = 45;

type Props = {
  seat: Seat;
  source: TableSource;
  recorded: boolean;
  draftScope?: string;
  onLeave: () => void;
  onRestart: () => void;
  recoveryLink?: () => Promise<string>;
};

export function Table({ seat, source, recorded, draftScope, onLeave, onRestart, recoveryLink }: Props) {
  const { state, connection, send, isMine } = useTable(source);
  const speech = Boolean(state.hosted?.speech);
  const transcribe = useMemo(() => (speech && source.transcribe ? (audio: Blob) => source.transcribe!(audio) : undefined),
    [source, speech]);
  const voice = useVoice(source.voice, transcribe);
  const narrationAudio = useNarrationAudio(source, state.feed);
  const motion = useMotion();
  const short = useViewportHeight() < SHORT_VIEWPORT_PX;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [characterTab, setCharacterTab] = useState<CharacterTab>("ficha");
  const draftKey = draftScope ? `astarion.draft:${draftScope}:${seat.id}` : undefined;
  const actionDraft = useComposerDraft(draftKey && `${draftKey}:action`);
  const actionText = useRef(actionDraft.text);
  actionText.current = actionDraft.text;
  const queryDraft = useComposerDraft(draftKey && `${draftKey}:query`);
  const [composing, setComposing] = useState(false);
  const [diceSelection, setDice] = useState<{ preset?: RollPreset; autoRoll?: boolean; initialAnswer?: string } | null>(null);
  const rollCommandDraft = useRef<{ rollId: string; text: string; answer: string } | null>(null);
  const [viewing, setViewing] = useState<Handout | null>(null);
  const [toast, setToast] = useState<Handout | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [seenMaps, setSeenMaps] = useState<number | null>(null);
  const [query, setQuery] = useState(false);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sent, setSent] = useState(false);

  const { status } = connection;
  const playing = status === "live" || status === "replay";
  const dice = playing ? diceSelection : null;
  const hosted = state.hosted;
  const hostedInput = useHostedControls(source, state.turn, seat.id, hosted?.roll?.rollId);
  const seconds = useTurnClock(hosted ? state.deadline : null);
  const turnLength = useTurnLength(state.deadline, seconds);
  const canAct = playing && hosted?.canAct && (hosted.freeFlow || (seconds !== 0 && !hostedInput.confirmed));
  const hostedRoll = canAct ? hosted.roll : null;
  const sheet = state.sheets[seat.id];
  const party = state.seats.flatMap(({ id }) => (state.sheets[id] ? [state.sheets[id]] : []));
  const requests = playing ? state.requests.filter(({ playerId }) => playerId === seat.id) : [];
  const request = requests[0];
  const unseenMaps = seenMaps === null ? 0 : state.handouts.length - seenMaps;
  const draft = query ? queryDraft : actionDraft;
  const unsaved = actionDraft.unsaved || queryDraft.unsaved;
  const composingNote = hosted?.freeFlow ? composingText(hosted.composing ?? []) : null;
  const elapsed = useElapsed(voice.talking);
  const mySeat = seatClass(state.seats, seat.id);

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

  // The closing recap lives in the story; a game that ends while a seat reads a sheet takes it there.
  useEffect(() => {
    if (state.ending && status === "ended") setPanel(null);
  }, [state.ending, status]);

  const latestHandout = state.handouts.at(-1);
  useEffect(() => {
    if (state.presentedHandout) {
      setToast(null);
      setViewing(state.presentedHandout);
    }
  }, [state.presentedHandout]);

  useEffect(() => {
    // In the story the feed card already announces it.
    if (seenMaps !== null && latestHandout && state.handouts.length > seenMaps && panel !== null && panel !== "mapas") setToast(latestHandout);
  }, [latestHandout, seenMaps, state.handouts.length, panel]);

  const announced = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!request || request.id === announced.current) return;
    announced.current = request.id;
    navigator.vibrate?.([30, 60, 30]);
  }, [request]);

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

  // The system back gesture closes the sheet on top, or asks before leaving.
  const overlay = Boolean(panel || dice || viewing || info || confirmLeave || hostedInput.answer !== null);
  const back = useRef(() => {});
  back.current = () => {
    if (info) setInfo(null);
    else if (dice) setDice(null);
    else if (viewing) setViewing(null);
    else if (hostedInput.answer !== null) hostedInput.closeAnswer();
    else if (confirmLeave) setConfirmLeave(false);
    else if (panel) setPanel(null);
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

  const dismissToast = useCallback(() => setToast(null), []);
  const closeInfo = useCallback(() => setInfo(null), []);
  const closeConfirm = useCallback(() => setConfirmLeave(false), []);
  const closePanel = useCallback(() => {
    setPanel(null);
    setQuery(false);
  }, []);
  const closeDice = useCallback(() => setDice(null), []);

  const open = (handout: Handout) => {
    setToast(null);
    setViewing(handout);
  };

  function openDice(selection: { preset?: RollPreset; autoRoll?: boolean; initialAnswer?: string }) {
    setPanel(null);
    setDice(selection);
  }

  const write = (asQuery: boolean) => {
    setQuery(asQuery);
    setPanel("escribir");
  };

  // «Usar» drafts a line for the table; it never sends on its own.
  const prefill = (text: string) => {
    setQuery(false);
    actionDraft.setText((current) => (current ? `${current} ${text}` : text));
    setInfo(null);
    setPanel("escribir");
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
  const hostedClosed = query ? null
    : hosted?.paused
      ? (hosted.pause?.cause === "narration" ? "Pausa del narrador · Asiento activo" : "Mesa en pausa · Asiento activo")
      : canAct || hosted?.canAside ? null : "Esperá tu turno para actuar.";
  const writingClosed = closed ?? (hosted ? hostedInput.sending ? "Enviando…" : hostedClosed : null);
  const callAvailable = status === "live" && voice.dictating && Boolean(hosted && hosted.phase !== "lobby" && hosted.phase !== "finished");
  const callAllowed = callAvailable && !hostedClosed && !hostedRoll && !query && !overlay;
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
  useSeatActivity(source, Boolean(canAct && hosted?.freeFlow && !query), draft.text,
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

  /** Sends a line as typed or spoken: a roll answer, a private question, or an action for the table. */
  const sendText = async (text: string) => {
    const command = !query && hostedRoll ? rollCommand(text) : null;
    if (command && hostedRoll) {
      hostedInput.clearReceipt();
      rollCommandDraft.current = { rollId: hostedRoll.rollId, text: draft.text, answer: command.answer };
      openDice({ initialAnswer: command.answer });
      return;
    }
    if (!hosted) await send({ kind: "action", playerId: seat.id, text });
    else if (!(await hostedInput.submit({ kind: query ? "query" : "action", text }))) throw new Error("Submission rejected");
    draft.clearSent(text);
    setSent(!query);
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
      setPanel("escribir");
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
  const face: TalkFace = !playing
    ? { variant: "blocked", icon: "mic-off", label: closed ?? "Sin conexión", disabled: true }
    : rollPending
      ? { icon: "d20", label: `Tirá: ${request?.label ?? hostedRoll?.label}`, tone: "now" }
      : call.enabled
        ? call.mic === "muted" ? { variant: "muted", icon: "mic-off", label: "Silenciado" }
          : call.mic === "opening" ? { variant: "busy", icon: "mic", label: "Abriendo micrófono…" }
          : narrationAudio.speaking ? { variant: "ciro", icon: "voice", label: "El narrador tiene la palabra", tone: "narrator" }
          : call.transcribing ? { variant: "busy", icon: "mic", label: "Pasando tu voz a texto…" }
          : call.hearing ? { variant: "live", icon: "mic", label: "Te escucha el narrador", tone: "now" }
          : sent ? { variant: "sent", icon: "check", label: "Enviado" }
          : !callAllowed ? { variant: "muted", icon: "mic", label: "Micrófono en pausa" }
          : { variant: "live", icon: "mic", label: "Llamada abierta" }
        : !voice.available
          ? hostedClosed ? { variant: "blocked", icon: "keyboard", label: hosted?.paused ? "Mesa en pausa" : "Esperá tu turno", disabled: true }
            : hosted && !canAct && hosted.canAside ? { variant: "aside", icon: "hand", label: "Escribí un aviso" }
            : myTurn ? { icon: "keyboard", label: seconds === null ? "Te toca · escribí" : `Te toca · ${clock(seconds)}`, tone: "now" }
            : { icon: "keyboard", label: "Escribí tu acción" }
          : voice.transcribing ? { variant: "busy", icon: "mic", label: "Pasando tu voz a texto…", disabled: true }
          : voice.talking ? cancelling ? { variant: "busy", icon: "close", label: "Soltá para cancelar" }
            : { variant: "recording", icon: "mic", label: `Te escucha el narrador · ${clock(elapsed)}`, tone: "now" }
          : hostedInput.sending ? { variant: "busy", icon: "mic", label: "Enviando…", disabled: true }
          : sent ? { variant: "sent", icon: "check", label: "Enviado" }
          : hostedClosed ? { variant: "blocked", icon: "mic", label: hosted?.paused ? "Mesa en pausa" : "Esperá tu turno", disabled: true }
          : voice.settling ? { variant: "busy", icon: "mic", label: "Un momento…", disabled: true }
          : hosted && !canAct && hosted.canAside ? { variant: "aside", icon: "hand", label: "Aviso rápido" }
          : myTurn ? { icon: "mic", label: seconds === null ? "Te toca" : `Te toca · ${clock(seconds)}`, tone: "now" }
          : { icon: "mic", label: "Mantené para hablar" };
  const holdToTalk = playing && !rollPending && !call.enabled && voice.available;
  const tapTalk = () => {
    if (rollPending) openDice({});
    else if (call.enabled) call.toggleMute();
    else write(false);
  };

  const strip = hosted ? (
    <HostedStrip state={hosted} playerId={seat.id} seconds={seconds} offline={status === "reconnecting"} narrating={narrationAudio.speaking}>
      {status === "live" && narrationAudio.speaking && (
        <button type="button" className="a-iconbtn a-iconbtn--sm" onClick={narrationAudio.toggle} aria-label="Callar la narración">
          <Icon name="pause" size="sm" />
        </button>
      )}
      {status === "live" && !narrationAudio.speaking && !hosted.paused && (hosted.phase === "retryable"
        ? <button type="button" className="a-btn a-btn--tertiary a-btn--sm" disabled={hostedInput.sending || Boolean(hosted.pauseReason)} onClick={() => void hostedInput.retry()}>Retomar turno</button>
        : <button type="button" className="a-btn a-btn--tertiary a-btn--sm" disabled={!canAct || Boolean(hostedRoll) || hostedInput.sending || (hosted.freeFlow && (hosted.phase !== "waiting" || hosted.ready || hostedInput.confirmed || seconds === 0))} onClick={() => void hostedInput.submit({ kind: "ready" })}>Pasar turno</button>)}
    </HostedStrip>
  ) : narrationAudio.speaking || dmSpeaking ? (
    <div className="a-strip a-strip--narrating">
      <span className="a-strip__state" role="status"><span className="a-strip__dot" />El narrador está hablando</span>
      {narrationAudio.speaking && (
        <button type="button" className="a-iconbtn a-iconbtn--sm" onClick={narrationAudio.toggle} aria-label="Callar la narración">
          <Icon name="pause" size="sm" />
        </button>
      )}
    </div>
  ) : voice.available && !voice.dictating && playing && !voice.playback ? (
    <div className="a-strip">
      <span className="a-strip__state" role="status"><Icon name="voice" size="sm" />Sonido apagado</span>
      <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={voice.unlockAudio}>Activar sonido</button>
    </div>
  ) : null;

  const lastNarration = state.feed.findLast((entry) => entry.kind === "narration");
  const notice = voice.error ?? call.error ?? (hostedInput.receipt?.kind === "rejected" && !(dice && hostedRoll) ? receiptText : null);
  const float = (
    <>
      {notice && (
        <div className="a-toast" role="alert">
          <Icon name="alert" size="sm" />
          <span className="toast-text">{notice}</span>
          {hostedInput.receipt?.kind === "rejected" && hostedInput.receipt.pendingRoll && hostedRoll ? (
            <button type="button" className="toast-action" onClick={() => { hostedInput.clearReceipt(); openDice({}); }}>Abrir tirada</button>
          ) : (voice.error || !call.error) && (
            <button type="button" className="toast-action" onClick={() => (voice.error ? voice.clearError() : hostedInput.clearReceipt())} aria-label="Cerrar aviso">
              <Icon name="close" size="sm" />
            </button>
          )}
        </div>
      )}
      {toast && !dice && !viewing && !overlay && <HandoutToast handout={toast} onOpen={() => open(toast)} onDismiss={dismissToast} />}
    </>
  );

  const footer = (
    <>
      {composingNote && <LiveLines text={composingNote} />}
      {hosted && (status === "reconnecting"
        ? <HostedOfflineNote state={hosted} />
        : hosted.paused && status === "live" && (
          <HostedPauseNote state={hosted}>
            <button type="button" className="a-btn a-btn--secondary a-btn--sm" onClick={() => write(true)}>Consulta privada</button>
          </HostedPauseNote>
        ))}
      {hosted?.pauseReason && <p className="a-note" role="status">{hosted.pauseReason}</p>}
      {narrationAudio.unavailable && <p className="a-note" role="status">No se pudo reproducir toda la narración en voz alta. Podés leerla acá.</p>}
      {rollPending && (
        <div className="a-request" role="alert">
          <p className="a-request__head"><Icon name="d20" />{request?.label ?? hostedRoll?.label}</p>
          <p className="a-request__why">
            El narrador te pide una tirada{request ? ` · d${request.sides}` : hostedRoll ? ` · ${hostedRoll.roll}` : ""}
            {request?.dc !== undefined && ` · necesitás ${request.dc}`}
          </p>
          <div className="a-request__actions">
            <button type="button" className="a-btn a-btn--primary" onClick={() => openDice({})}>
              <Icon name="d20" size="sm" /> Tirar
            </button>
          </div>
        </div>
      )}
      {(status === "ended" || status === "error") && (
        <Ending recorded={recorded} ending={state.ending} status={status} detail={connection.detail} turns={state.turn}
          onRestart={restart} onLeave={leave} />
      )}
    </>
  );

  const goal = [STATUS_LABEL[status], state.turn > 0 ? `turno ${state.turn}` : null].filter(Boolean).join(" · ");
  const clockShare = myTurn && seconds !== null && turnLength ? Math.min(1, seconds / turnLength) : null;

  return (
    <div className={`a-root mesa live-mesa${short ? " is-short" : ""}${composing ? " is-composing" : ""}`}>
      <div className="mesa-main" inert={overlay}>
        <div className="mesa-head">
          <header className="a-topbar">
            <button type="button" className="a-topbar__text" onClick={() => setPanel("menu")} aria-label={`${state.scene?.name ?? source.label}. Abrir menú`}>
              <span className="a-topbar__title">{state.scene?.name ?? source.label}</span>
              <span className="a-topbar__goal">
                <span className={`status-dot ${status}`} aria-hidden />
                {goal}
              </span>
            </button>
            <button type="button" className="a-iconbtn" onClick={() => setPanel("menu")} aria-label={unseenMaps > 0 ? "Menú: hay mapas nuevos" : "Menú"}>
              <Icon name="more" />
              {unseenMaps > 0 && <span className="pip" aria-hidden />}
            </button>
          </header>
          {strip}
        </div>
        <Feed
          feed={hosted ? state.feed.filter((entry) => entry.kind !== "table_note"
            || !entry.text.startsWith("No se pudo completar el turno.")
            || (!hosted.paused && (entry.turn ?? state.turn) >= state.turn)) : state.feed}
          seats={state.seats}
          isMine={(entry) => hosted && entry.kind === "action" ? entry.playerId === seat.id : isMine(entry)}
          speaking={narrationAudio.speaking && lastNarration ? feedId(lastNarration) : undefined}
          onOpen={open}
          empty={playing || status === "connecting" ? <Waiting live={!recorded} /> : null}
          footer={footer}
          float={float}
        />
        <Dock clock={clockShare}>
          <DockSide icon="character" label="Personaje" ariaLabel={`Personaje: ${sheet?.name ?? seat.name}`} onClick={() => setPanel("personaje")} />
          <Talk face={face} hold={holdToTalk} held={voice.talking}
            onTap={tapTalk}
            onPress={() => { if (!face.disabled && !voice.talking && !voice.settling) { setCancelling(false); voice.press(); } }}
            onRelease={() => void releaseMic()}
            onCancel={cancelMic}
            onCancelling={setCancelling}
            ariaLabel={call.enabled && !rollPending ? (call.mic === "muted" ? "Activar micrófono" : "Silenciar micrófono") : undefined}
            pressed={call.enabled && !rollPending ? call.mic === "muted" : undefined} />
          {call.enabled ? (
            <DockSide icon="phone" label="Colgar" ariaLabel="Colgar la llamada" onClick={call.toggle} />
          ) : (
            <DockSide icon="keyboard" label={actionDraft.text.trim() ? "Borrador" : "Escribir"}
              ariaLabel={actionDraft.text.trim() ? "Escribir · tenés un borrador" : "Escribir"} badge={Boolean(actionDraft.text.trim())}
              onClick={() => write(false)} disabled={!playing && !actionDraft.text.trim()} />
          )}
        </Dock>
      </div>

      {panel === "personaje" && (
        <BottomSheet label="Personaje" full onClose={closePanel}
          lead={sheet && <Disc name={sheet.name} seat={mySeat} large down={sheet.down} />}
          head={<><h2 className="a-title">{sheet?.name ?? seat.name}</h2>{sheet && <p className="a-caption">{sheetCaption(sheet)}</p>}</>}>
          {sheet ? (
            <div className="personaje">
              <Vitals sheet={sheet} onInfo={setInfo} />
              <div className="a-tabs" role="tablist" aria-label="Secciones del personaje">
                {CHARACTER_TABS.map((option) => (
                  <button key={option.id} type="button" role="tab" id={`tab-${option.id}`} className="a-tab" aria-selected={characterTab === option.id}
                    aria-controls={`panel-${option.id}`} onClick={() => setCharacterTab(option.id)}>
                    {option.label}
                  </button>
                ))}
              </div>
              <div role="tabpanel" id={`panel-${characterTab}`} aria-labelledby={`tab-${characterTab}`} className="tab-panel">
                {characterTab === "ficha" && <SheetPanel sheet={sheet} party={party} seats={state.seats} {...actions} />}
                {characterTab === "grimorio" && <GrimoirePanel sheet={sheet} {...actions} />}
                {characterTab === "bolso" && <PackPanel sheet={sheet} {...actions} />}
              </div>
            </div>
          ) : (
            <p className="t-body t-muted">Tu ficha llega con la primera escena.</p>
          )}
        </BottomSheet>
      )}

      {panel === "escribir" && (
        <BottomSheet label={query ? "Consulta privada" : "Escribir"} onClose={closePanel}
          head={<SheetHead kicker={query ? "Solo vos ves la respuesta" : undefined} title={query ? "Consulta privada" : "Escribir"} />}>
          {hosted && (
            <div className="a-tabs escribir-tabs" role="tablist" aria-label="Qué querés enviar">
              <button type="button" role="tab" className="a-tab" aria-selected={!query} onClick={() => setQuery(false)}>A la mesa</button>
              <button type="button" role="tab" className="a-tab" aria-selected={query} onClick={() => setQuery(true)}>Consulta privada</button>
            </div>
          )}
          <Composer
            key={query ? "query" : "action"}
            name={sheet?.name ?? seat.name}
            text={draft.text}
            onText={draft.setText}
            closed={writingClosed}
            onFocus={setComposing}
            query={query}
            prompt={!query && hostedRoll ? "Respondé la tirada o escribí /tirar" : undefined}
            reportFailure={!hosted}
            onSend={async (text) => {
              try {
                await sendText(text);
              } catch (error) {
                // The host's reason (and any roll shortcut) shows in the story, so close the sheet over it.
                if (!hosted) throw error;
                closePanel();
                return;
              }
              if (!query) setPanel(null);
            }}
          />
        </BottomSheet>
      )}

      {panel === "menu" && (
        <BottomSheet label="Menú" onClose={closePanel}
          head={<SheetHead kicker={goal} title={state.scene?.name ?? source.label} />}>
          <ul className="menu">
            {narrationAudio.available && (
              <ToggleRow icon="voice" title="Narración en voz alta" note={narrationAudio.enabled ? "El narrador lee cada pasaje" : "Solo texto"}
                checked={narrationAudio.enabled} onChange={narrationAudio.toggle} />
            )}
            {voice.available && !voice.dictating && voice.playback && (
              <ToggleRow icon="voice" title="Voz del narrador" note="En la sala en vivo" checked={!voice.dmMuted} onChange={voice.toggleDm} />
            )}
            {callAvailable && (
              <ToggleRow icon="phone" title="Modo llamada" note={call.enabled ? callNote(call, callAllowed, narrationAudio.speaking) : "Hablás sin mantener apretado"}
                checked={call.enabled} disabled={voice.talking || voice.settling || voice.transcribing} onChange={call.toggle} />
            )}
            <MenuRow icon="map" title="Mapas e imágenes" note={unseenMaps > 0 ? `${unseenMaps === 1 ? "Uno nuevo" : `${unseenMaps} nuevos`}` : state.handouts.length === 0 ? "Todavía ninguno" : `${state.handouts.length} ${state.handouts.length === 1 ? "compartido" : "compartidos"}`}
              badge={unseenMaps > 0} onClick={() => setPanel("mapas")} />
            {hosted && status === "live" && (
              <MenuRow icon="keyboard" title="Consulta privada" note="Preguntá por tu ficha o las reglas" onClick={() => write(true)} />
            )}
            <MenuRow icon="d20" title="Tirar dados" note="Una tirada libre" disabled={!playing} onClick={() => openDice({})} />
            <MenuRow icon="close" title="Dejar la mesa" onClick={() => { setPanel(null); leave(); }} />
          </ul>
          {hosted && status === "live" && Boolean(state.scene?.clues?.length) && (
            <>
              <h3 className="a-section">Pistas de la escena</h3>
              <ul className="clues">
                {state.scene?.clues?.map((clue, index) => <li key={index} className="t-body">{clue}</li>)}
              </ul>
            </>
          )}
        </BottomSheet>
      )}

      {panel === "mapas" && (
        <BottomSheet label="Mapas e imágenes" full onClose={closePanel}>
          <MapsList handouts={state.handouts} onOpen={open} />
        </BottomSheet>
      )}

      {viewing && !dice && <HandoutViewer handout={viewing} onClose={() => setViewing(null)} />}
      {dice && hostedRoll && !dice.preset && (
        <HostedRollTray key={hostedRoll.rollId} request={hostedRoll} manual={hosted!.manualRolls} motion={motion}
          autoRoll={Boolean(dice.autoRoll)} initialAnswer={dice.initialAnswer} sending={hostedInput.sending}
          error={hostedInput.receipt?.kind === "rejected" && !hostedInput.receipt.pendingRoll ? receiptText : null}
          onSubmit={async (answer) => {
            const commandDraft = rollCommandDraft.current;
            const accepted = await hostedInput.submit({ kind: "roll_answer", rollId: hostedRoll.rollId, answer });
            if (accepted && commandDraft?.rollId === hostedRoll.rollId) {
              if (commandDraft.answer === (answer ?? "")) actionDraft.clearSent(commandDraft.text);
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
      {hostedInput.answer !== null && (
        <BottomSheet label="Respuesta privada" head={<SheetHead kicker="Solo para vos" title="Respuesta privada" />} onClose={hostedInput.closeAnswer}>
          <p className="t-story hosted-answer">{hostedInput.answer}</p>
        </BottomSheet>
      )}
      {confirmLeave && (
        <BottomSheet label="Dejar la mesa" head={<SheetHead kicker={recorded ? "Partida grabada" : "Sala en vivo"} title="¿Dejar la mesa?" />}
          onClose={closeConfirm}
          footer={
            <div className="button-row">
              <button type="button" className="a-btn a-btn--secondary" onClick={closeConfirm}>Quedarme</button>
              <button type="button" className="a-btn a-btn--primary" onClick={onLeave}>Salir</button>
            </div>
          }>
          <p className="t-body">{recorded ? "Si volvés, la partida grabada empieza de nuevo." : "Tu grupo sigue jugando. Podés volver a entrar con el mismo personaje."}</p>
          {unsaved && <p className="a-note">Lo que escribiste no se pudo guardar. Si salís, vas a perder ese borrador.</p>}
          {recoveryLink && status === "live" && (
            <div className="recovery">
              <button type="button" className="a-btn a-btn--tertiary a-btn--sm" disabled={linkBusy} onClick={() => void createLink()}>Crear enlace de recuperación</button>
              {linkError && <p className="a-note" role="alert">{linkError}</p>}
              {link && <p className="a-caption"><a href={link} target="_blank" rel="noreferrer">Recuperar este asiento</a> · Privado, válido por 5 min y de un solo uso.</p>}
            </div>
          )}
        </BottomSheet>
      )}
    </div>
  );
}

/** The length of the turn being timed, read from the first tick of each deadline. */
function useTurnLength(deadline: number | null, seconds: number | null) {
  const [length, setLength] = useState<{ deadline: number; seconds: number } | null>(null);
  useEffect(() => {
    if (deadline !== null && seconds !== null && length?.deadline !== deadline) setLength({ deadline, seconds });
  }, [deadline, seconds, length]);
  return length?.deadline === deadline ? length.seconds : null;
}

function callNote(call: ReturnType<typeof useCallVoice>, allowed: boolean, narrating: boolean) {
  return call.mic === "muted" ? "Micrófono silenciado"
    : call.mic === "opening" ? "Abriendo micrófono…"
    : narrating ? "En pausa mientras habla el narrador"
    : !allowed ? "Micrófono en pausa"
    : "Micrófono abierto";
}

function MenuRow({ icon, title, note, disabled, badge, onClick }: { icon: IconName; title: string; note?: string; disabled?: boolean; badge?: boolean; onClick: () => void }) {
  return (
    <li>
      <button type="button" className="a-row row-button" disabled={disabled} onClick={onClick}>
        <Icon name={icon} />
        <span className="a-row__text">
          <span className="a-row__title">{title}</span>
          {note && <span className="a-row__note">{note}</span>}
        </span>
        {badge && <span className="a-chip a-chip--now">Nuevo</span>}
      </button>
    </li>
  );
}

function ToggleRow({ icon, title, note, checked, disabled, onChange }: { icon: IconName; title: string; note?: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <li>
      <button type="button" role="switch" aria-checked={checked} className="a-row row-button toggle-row" disabled={disabled} onClick={onChange}>
        <Icon name={icon} />
        <span className="a-row__text">
          <span className="a-row__title">{title}</span>
          {note && <span className="a-row__note">{note}</span>}
        </span>
        <span className="switch" aria-hidden />
      </button>
    </li>
  );
}

function Waiting({ live }: { live: boolean }) {
  return (
    <div className="waiting" aria-busy>
      <p className="a-label">{live ? "Esperando al narrador" : "Preparando la mesa"}</p>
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

function EndingCard({ label, title, body, children, ribbon }: { label: string; title: string; body?: ReactNode; children: ReactNode; ribbon: boolean }) {
  return (
    <section className="table-end" data-entry>
      {ribbon && <Ribbon size="long" />}
      <p className="a-label">{label}</p>
      <h2 className="a-title">{title}</h2>
      {body}
      <div className="button-row">{children}</div>
    </section>
  );
}

function Ending({ recorded, ending, status, detail, turns, onRestart, onLeave }: EndingProps) {
  if (status === "ended" && ending) {
    const { title, body } = ENDINGS[ending.outcome];
    return (
      <EndingCard ribbon label="Fin de la partida" title={title} body={
        <>
          <p className="t-body t-muted">{body(turns)}</p>
          {ending.recap.length > 0 && (
            <ol className="ending-list" aria-label="Lo que logró el grupo">
              {ending.recap.map((line) => <li key={line} className="t-body">{line}</li>)}
            </ol>
          )}
        </>
      }>
        <button type="button" className="a-btn a-btn--primary a-btn--block" onClick={onLeave}>Salir de la mesa</button>
      </EndingCard>
    );
  }
  const finished = recorded && status === "ended";
  return (
    <EndingCard ribbon={finished}
      label={finished ? "Fin de la partida" : status === "error" ? "No pudimos entrar" : "Te desconectaste"}
      title={finished ? "Hasta acá llegó el grupo" : status === "error" ? "La sala no responde" : "Saliste de la sala"}
      body={<p className="t-body t-muted">{finished ? `La grabada termina en el turno ${turns}. La historia sigue en la próxima sesión.` : detail}</p>}>
      <button type="button" className="a-btn a-btn--primary" onClick={onRestart}>{finished ? "Verla de nuevo" : "Volver a entrar"}</button>
      <button type="button" className="a-btn a-btn--secondary" onClick={onLeave}>Elegir personaje</button>
    </EndingCard>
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
