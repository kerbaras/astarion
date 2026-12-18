import { BookOpen, Backpack, ChevronLeft, Map as MapIcon, Mic, MicOff, ScrollText, UserRound, Volume2, VolumeX } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Handout, Seat, TableEnding } from "../protocol/table";
import { DM_IDENTITY } from "../protocol/table";
import type { ConnectionStatus, TableSource } from "../sources/source";
import { useCallVoice } from "../hooks/useCallVoice";
import { useComposerDraft } from "../hooks/useComposerDraft";
import { useMotion } from "../hooks/useMotion";
import { useNarrationAudio } from "../hooks/useNarrationAudio";
import { useShake } from "../hooks/useShake";
import { useTable } from "../hooks/useTable";
import { useViewportHeight } from "../hooks/useViewport";
import { useSeatActivity } from "../hooks/useSeatActivity";
import { useVoice } from "../hooks/useVoice";
import { BottomSheet, InfoSheet } from "./BottomSheet";
import type { Info } from "./BottomSheet";
import { Composer } from "./Composer";
import { DiceTray } from "./DiceTray";
import type { RollPreset } from "./DiceTray";
import { DieGlyph } from "./Die";
import { Feed } from "./Feed";
import { HandoutToast, HandoutViewer } from "./Handouts";
import { HostedOfflineBanner, HostedPauseBanner, HostedRollTray, HostedTurnBar, rollCommand, useHostedControls, useTurnClock } from "./HostedControls";
import { GrimoirePanel, MapsPanel, PackPanel, SheetPanel } from "./Panels";
import { Vitals } from "./Vitals";

type Tab = "mesa" | "ficha" | "grimorio" | "bolso" | "mapas";

const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "mesa", label: "Mesa", icon: ScrollText },
  { id: "ficha", label: "Ficha", icon: UserRound },
  { id: "grimorio", label: "Grimorio", icon: BookOpen },
  { id: "bolso", label: "Bolso", icon: Backpack },
  { id: "mapas", label: "Mapas", icon: MapIcon },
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
  const [tab, setTab] = useState<Tab>("mesa");
  const draftKey = draftScope ? `astarion.draft:${draftScope}:${seat.id}` : undefined;
  const actionDraft = useComposerDraft(draftKey && `${draftKey}:action`);
  const queryDraft = useComposerDraft(draftKey && `${draftKey}:query`);
  const [focusDraft, setFocusDraft] = useState(0);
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

  const { status } = connection;
  const playing = status === "live" || status === "replay";
  const dice = playing ? diceSelection : null;
  const hosted = state.hosted;
  const hostedInput = useHostedControls(source, state.turn, seat.id, hosted?.roll?.rollId);
  const seconds = useTurnClock(hosted ? state.deadline : null);
  const canAct = playing && hosted?.canAct && (hosted.freeFlow || (seconds !== 0 && !hostedInput.confirmed));
  const hostedRoll = canAct ? hosted.roll : null;
  const sheet = state.sheets[seat.id];
  const party = state.seats.flatMap(({ id }) => (state.sheets[id] ? [state.sheets[id]] : []));
  const requests = playing ? state.requests.filter(({ playerId }) => playerId === seat.id) : [];
  const request = requests[0];
  const unseenMaps = seenMaps === null ? 0 : state.handouts.length - seenMaps;
  const draft = query ? queryDraft : actionDraft;
  const unsaved = actionDraft.unsaved || queryDraft.unsaved;
  const composingNote = tab === "mesa" && hosted?.freeFlow ? composingText(hosted.composing ?? []) : null;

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
    else if (tab === "mapas") setSeenMaps(state.handouts.length);
  }, [status, tab, state.handouts.length, seenMaps]);

  // The closing recap lives on the Mesa; a game that ends while a seat reads its sheet takes it there.
  useEffect(() => {
    if (state.ending && status === "ended") setTab("mesa");
  }, [state.ending, status]);

  const latestHandout = state.handouts.at(-1);
  useEffect(() => {
    if (state.presentedHandout) {
      setToast(null);
      setViewing(state.presentedHandout);
    }
  }, [state.presentedHandout]);

  useEffect(() => {
    // On the Mesa the feed card already announces it.
    if (seenMaps !== null && latestHandout && state.handouts.length > seenMaps && tab !== "mesa" && tab !== "mapas") setToast(latestHandout);
  }, [latestHandout, seenMaps, state.handouts.length, tab]);

  const announced = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!request || request.id === announced.current) return;
    announced.current = request.id;
    navigator.vibrate?.([30, 60, 30]);
  }, [request]);

  useShake(motion.state === "on" && Boolean(request || hostedRoll) && !dice && !hostedInput.sending, () => setDice({ autoRoll: true }));

  const leave = useCallback(() => {
    if (playing || unsaved) setConfirmLeave(true);
    else onLeave();
  }, [playing, unsaved, onLeave]);

  const restart = () => {
    if (!unsaved || window.confirm("Lo que escribiste no se pudo guardar. ¿Querés volver a entrar y perder ese borrador?")) onRestart();
  };

  // The system back gesture asks before leaving, like the header arrow.
  useEffect(() => {
    if (!history.state?.table) history.pushState({ table: true }, "");
    const onPop = () => {
      history.pushState({ table: true }, "");
      leave();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [leave]);

  const dismissToast = useCallback(() => setToast(null), []);
  const closeInfo = useCallback(() => setInfo(null), []);
  const closeConfirm = useCallback(() => setConfirmLeave(false), []);

  const open = (handout: Handout) => {
    setToast(null);
    setViewing(handout);
  };

  const prefill = (text: string) => {
    setQuery(false);
    actionDraft.setText((current) => (current ? `${current} ${text}` : text));
    setTab("mesa");
    setFocusDraft((count) => count + 1);
  };

  const closed = {
    connecting: "Conectando con la sala…",
    reconnecting: "Reconectando, esperá un momento…",
    ended: recorded || state.ending ? "La partida terminó" : "Ya no estás en la sala",
    error: "Sin conexión con la sala",
    live: null,
    replay: null,
  }[status];

  const actions = { onInfo: setInfo, onRoll: (preset: RollPreset) => setDice({ preset }), onUse: prefill };
  const dmSpeaking = voice.speakers.includes(DM_IDENTITY);
  const hostedClosed = query ? null
    : hosted?.paused
      ? (hosted.pause?.cause === "narration" ? "Pausa del narrador · Asiento activo" : "Mesa en pausa · Asiento activo")
      : canAct || hosted?.canAside ? null : "Esperá tu turno para actuar.";
  const sheetOpen = Boolean(dice || viewing || info || confirmLeave || hostedInput.answer !== null);
  const callAvailable = status === "live" && voice.dictating && Boolean(hosted && hosted.phase !== "lobby" && hosted.phase !== "finished");
  const callAllowed = callAvailable && !hostedClosed && !hostedRoll && !query && !sheetOpen;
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
    },
  });
  useSeatActivity(source, Boolean(canAct && hosted?.freeFlow && !query), draft.text,
    voice.talking || voice.transcribing || call.hearing || call.transcribing);
  const callStatus = call.mic === "muted" ? "Micrófono silenciado"
    : call.mic === "opening" ? "Abriendo micrófono…"
    : narrationAudio.speaking ? "En pausa mientras habla el DM"
    : !callAllowed ? "Micrófono en pausa"
    : call.hearing ? "Te estamos escuchando…"
    : call.transcribing ? "Pasando tu voz a texto…"
    : "Micrófono abierto · Escuchando";
  const receiptText = hostedInput.receipt?.kind === "accepted" ? "Confirmado por la mesa."
    : hostedInput.receipt?.kind === "rejected" ? hostedInput.receipt.error : null;
  const createLink = async () => {
    if (!recoveryLink || linkBusy) return;
    setLinkBusy(true);
    setLinkError("");
    try { setLink(await recoveryLink()); }
    catch (error) { setLinkError(error instanceof Error ? error.message : "No se pudo crear el enlace."); }
    finally { setLinkBusy(false); }
  };

  return (
    <div className={`table${short ? " short" : ""}${composing ? " composing" : ""}${sheetOpen ? " sheet-open" : ""}`}>
      <header className="topbar">
        <button type="button" className="icon-button" onClick={leave} aria-label="Dejar la mesa">
          <ChevronLeft size={22} />
        </button>
        <div className="topbar-scene">
          <span className="eyebrow">{state.turn > 0 ? `Turno ${state.turn}` : source.label}</span>
          <h1>{state.scene?.name ?? source.label}</h1>
        </div>
        {narrationAudio.available && (
          <button
            type="button"
            className={`icon-button dm-voice${narrationAudio.speaking ? " speaking" : ""}`}
            onClick={narrationAudio.toggle}
            aria-label="Narración en voz alta"
            aria-pressed={narrationAudio.enabled}
            title={narrationAudio.enabled ? "Silenciar narración" : "Escuchar narración"}
          >
            {narrationAudio.enabled ? <Volume2 size={19} /> : <VolumeX size={19} />}
          </button>
        )}
        {voice.available && !voice.dictating && playing && (voice.playback ? (
          <button
            type="button"
            className={`icon-button dm-voice${dmSpeaking ? " speaking" : ""}`}
            onClick={voice.toggleDm}
            aria-pressed={voice.dmMuted}
            aria-label={voice.dmMuted ? "Escuchar al DM" : "Silenciar al DM"}
          >
            {voice.dmMuted ? <VolumeX size={19} /> : <Volume2 size={19} />}
          </button>
        ) : (
          <button type="button" className="audio-unlock" onClick={voice.unlockAudio}>
            <Volume2 size={15} /> Activar sonido
          </button>
        ))}
        <span className={`status ${status}`}>
          <span className="dot" /> {STATUS_LABEL[status]}
        </span>
      </header>
      {narrationAudio.unavailable && <p className="table-note" role="status">No se pudo reproducir toda la narración en voz alta. Podés leerla en la mesa.</p>}

      {hosted && <HostedTurnBar state={hosted} playerId={seat.id} seconds={seconds} offline={status === "reconnecting"} />}
      {sheet ? (
        <Vitals sheet={sheet} speaking={voice.talking || call.hearing} onInfo={setInfo} />
      ) : (
        (status === "connecting" || status === "live") && <div className="vitals skeleton" aria-hidden />
      )}

      <main className="panel" key={tab}>
        {tab === "mesa" && (
          <Feed
            feed={hosted ? state.feed.filter((entry) => entry.kind !== "table_note"
              || !entry.text.startsWith("No se pudo completar el turno.")
              || (!hosted.paused && (entry.turn ?? state.turn) >= state.turn)) : state.feed}
            seats={state.seats}
            isMine={(entry) => hosted && entry.kind === "action" ? entry.playerId === seat.id : isMine(entry)}
            onOpen={open}
            empty={playing || status === "connecting" ? <Waiting live={!recorded} /> : null}
            footer={
              status === "ended" || status === "error" ? (
                <Ending recorded={recorded} ending={state.ending} status={status} detail={connection.detail} turns={state.turn}
                  onRestart={restart} onLeave={leave} />
              ) : null
            }
          />
        )}
        {tab === "ficha" && sheet && <SheetPanel sheet={sheet} party={party} seats={state.seats} {...actions} />}
        {tab === "grimorio" && sheet && <GrimoirePanel sheet={sheet} {...actions} />}
        {tab === "bolso" && sheet && <PackPanel sheet={sheet} {...actions} />}
        {tab === "mapas" && <MapsPanel handouts={state.handouts} onOpen={open} />}
      </main>

      {hosted && status === "live" && tab === "mesa" && state.scene &&
        Boolean(state.scene.clues?.length) && (
          <details className="hosted-scene">
            <summary>Pistas</summary>
            {state.scene.clues?.map((clue, index) => <p key={index}>{clue}</p>)}
          </details>
        )}
      {(request || hostedRoll) && !dice && (
        <div className="request-banner" role="alert">
          <DieGlyph sides={request?.sides ?? hostedRoll?.dice.sides ?? 20} />
          <div>
            <span className="eyebrow">El DM te pide una tirada</span>
            <strong>{request?.label ?? hostedRoll?.label}{request?.dc !== undefined && <span> · CD {request.dc}</span>}</strong>
          </div>
          <button type="button" className="cta" onClick={() => setDice({})}>Tirar</button>
        </div>
      )}
      {hosted && tab === "mesa" && (status === "reconnecting"
        ? <HostedOfflineBanner state={hosted} />
        : hosted.paused && status === "live" && <HostedPauseBanner state={hosted} />)}
      {hosted && tab === "mesa" && status === "live" && (
        <div className="hosted-actions">
          <button type="button" className="ghost" aria-pressed={query} disabled={hostedInput.sending || voice.talking || voice.transcribing} onClick={() => setQuery(!query)}>{query ? "Volver a mi acción" : "Consulta privada"}</button>
          {!hosted.paused && (hosted.phase === "retryable"
            ? <button type="button" className="ghost" disabled={hostedInput.sending || Boolean(hosted.pauseReason)} onClick={() => void hostedInput.retry()}>Retomar turno</button>
            : <button type="button" className="ghost" disabled={!canAct || Boolean(hostedRoll) || hostedInput.sending || (hosted.freeFlow && (hosted.phase !== "waiting" || hosted.ready || hostedInput.confirmed || seconds === 0))} onClick={() => void hostedInput.submit({ kind: "ready" })}>Pasar turno</button>)}
        </div>
      )}
      {hosted?.pauseReason && <p className="composer-notice" role="status">{hosted.pauseReason}</p>}
      {receiptText && !(dice && hostedRoll) && (
        <div className="hosted-receipt-row">
          <button type="button" className="composer-notice hosted-receipt" role={hostedInput.receipt?.kind === "rejected" ? "alert" : "status"} onClick={hostedInput.clearReceipt}>
            {receiptText}
          </button>
          {hostedInput.receipt?.kind === "rejected" && hostedInput.receipt.pendingRoll && hostedRoll &&
            <button type="button" className="ghost" onClick={() => { hostedInput.clearReceipt(); setDice({}); }}>Abrir tirada</button>}
        </div>
      )}

      {composingNote && <p className="composing-note" role="status" aria-live="polite">{composingNote}</p>}
      {tab === "mesa" && (
        <Composer
          name={sheet?.name ?? seat.name}
          text={draft.text}
          onText={draft.setText}
          voice={voice}
          callMode={call.enabled}
          closed={closed ?? (hosted ? hostedInput.sending ? "Enviando…" : hostedClosed : null)}
          focusToken={focusDraft}
          onFocus={setComposing}
          query={query}
          prompt={!query && hostedRoll ? "Respondé la tirada o escribí /tirar" : undefined}
          reportFailure={!hosted}
          onSend={async (text) => {
            const command = !query && hostedRoll ? rollCommand(text) : null;
            if (command && hostedRoll) {
              hostedInput.clearReceipt();
              rollCommandDraft.current = { rollId: hostedRoll.rollId, text: draft.text, answer: command.answer };
              setDice({ initialAnswer: command.answer });
              return;
            }
            if (!hosted) await send({ kind: "action", playerId: seat.id, text });
            else if (!(await hostedInput.submit({ kind: query ? "query" : "action", text }))) throw new Error("Submission rejected");
            draft.clearSent(text);
          }}
        />
      )}
      {callAvailable && (tab === "mesa" || call.enabled) && (
        <div className="call-controls">
          <button type="button" className="ghost" aria-pressed={call.enabled}
            disabled={voice.talking || voice.settling || voice.transcribing} onClick={call.toggle}>Modo llamada</button>
          {call.enabled && (
            <>
              <button type="button" className="ghost call-mute" onClick={call.toggleMute}
                aria-label={call.mic === "muted" ? "Activar micrófono" : "Silenciar micrófono"}>
                {call.mic === "muted" ? <MicOff size={17} /> : <Mic size={17} />}
              </button>
              <span className={call.hearing ? "hearing" : undefined} role="status">{callStatus}</span>
            </>
          )}
          {call.error && <p className="composer-notice" role="alert">{call.error}</p>}
        </div>
      )}

      <nav className="tabbar" aria-label="Secciones">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <span className="tab-icon">
              <Icon size={21} strokeWidth={1.7} />
              {id === "mapas" && unseenMaps > 0 && <span className="pip" />}
            </span>
            <span className="tab-label">{label}</span>
            {id === "mapas" && unseenMaps > 0 && <span className="visually-hidden">: hay novedades</span>}
          </button>
        ))}
        <button
          type="button"
          className={`tab-dice${request ? " requested" : ""}`}
          onClick={() => setDice({})}
          disabled={!playing || sheetOpen}
          aria-label={request || hostedRoll ? `Tirar ${request?.label ?? hostedRoll?.label}` : "Tirar dados"}
        >
          <span className="medal"><DieGlyph sides={20} /></span>
          <span className="tab-label">Dados</span>
        </button>
      </nav>

      {toast && !dice && !viewing && <HandoutToast handout={toast} onOpen={() => open(toast)} onDismiss={dismissToast} />}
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
          }} onClose={() => setDice(null)} />
      )}
      {dice && (!hostedRoll || dice.preset) && (
        <DiceTray
          request={dice.preset ? undefined : request}
          preset={dice.preset}
          sheet={sheet}
          motion={motion}
          autoRoll={dice.autoRoll}
          onClose={() => setDice(null)}
          onRoll={(roll, _terms, requestId) =>
            hosted ? Promise.resolve()
              : send({ kind: "roll", playerId: seat.id, requestId, sides: roll.sides, rolls: roll.rolls, modifier: roll.modifier, mode: roll.mode })
          }
        />
      )}
      {info && <InfoSheet info={playing ? info : { ...info, action: undefined }} onClose={closeInfo} />}
      {hostedInput.answer !== null && (
        <BottomSheet label="Respuesta privada" className="info-sheet" onClose={hostedInput.closeAnswer}>
          <h2>Respuesta privada</h2>
          <p className="hosted-answer">{hostedInput.answer}</p>
        </BottomSheet>
      )}
      {confirmLeave && (
        <BottomSheet label="Dejar la mesa" className="info-sheet" onClose={closeConfirm}>
          <span className="eyebrow">{recorded ? "Partida grabada" : "Sala en vivo"}</span>
          <h2>¿Dejar la mesa?</h2>
          <p>{recorded ? "Si volvés, la partida grabada empieza de nuevo." : "Tu grupo sigue jugando. Podés volver a entrar con el mismo personaje."}</p>
          {unsaved && <p>Lo que escribiste no se pudo guardar. Si salís, vas a perder ese borrador.</p>}
          {recoveryLink && status === "live" && (
            <div>
              <button type="button" className="ghost" disabled={linkBusy} onClick={() => void createLink()}>Crear enlace de recuperación</button>
              {linkError && <p role="alert">{linkError}</p>}
              {link && <p><a href={link} target="_blank" rel="noreferrer">Recuperar este asiento</a> · Privado, válido por 5 min y de un solo uso.</p>}
            </div>
          )}
          <div className="sheet-actions">
            <button type="button" className="ghost" onClick={closeConfirm}>Quedarme</button>
            <button type="button" className="cta danger" onClick={onLeave}>Salir</button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}

function Waiting({ live }: { live: boolean }) {
  return (
    <div className="waiting" aria-busy>
      <span className="eyebrow">{live ? "Esperando al DM" : "Preparando la mesa"}</span>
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

function Ending({ recorded, ending, status, detail, turns, onRestart, onLeave }: EndingProps) {
  if (status === "ended" && ending) {
    const { title, body } = ENDINGS[ending.outcome];
    return (
      <section className="ending" data-entry>
        <span className="ending-mark" aria-hidden>✦</span>
        <span className="eyebrow">Fin de la partida</span>
        <h2>{title}</h2>
        <p>{body(turns)}</p>
        {ending.recap.length > 0 && (
          <ul className="ending-recap" aria-label="Lo que logró el grupo">
            {ending.recap.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
        <div className="sheet-actions">
          <button type="button" className="cta" onClick={onLeave}>Salir de la mesa</button>
        </div>
      </section>
    );
  }
  const finished = recorded && status === "ended";
  return (
    <section className={`ending${finished ? "" : " broken"}`} data-entry>
      <span className="ending-mark" aria-hidden>{finished ? "✦" : "⁂"}</span>
      <span className="eyebrow">{finished ? "Fin de la partida" : status === "error" ? "No pudimos entrar" : "Te desconectaste"}</span>
      <h2>{finished ? "Hasta acá llegó el grupo" : status === "error" ? "La sala no responde" : "Saliste de la sala"}</h2>
      <p>{finished ? `La grabada termina en el turno ${turns}. La historia sigue en la próxima sesión.` : detail}</p>
      <div className="sheet-actions">
        <button type="button" className="ghost" onClick={onLeave}>Elegir personaje</button>
        <button type="button" className="cta" onClick={onRestart}>{finished ? "Verla de nuevo" : "Volver a entrar"}</button>
      </div>
    </section>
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
