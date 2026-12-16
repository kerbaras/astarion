import { BookOpen, Backpack, ChevronLeft, Map as MapIcon, ScrollText, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Handout, Seat } from "../protocol/table";
import type { TableSource } from "../sources/source";
import { useTable } from "../hooks/useTable";
import { useVoice } from "../hooks/useVoice";
import { Composer } from "./Composer";
import { DiceTray } from "./DiceTray";
import { DieGlyph } from "./Die";
import { Feed } from "./Feed";
import { HandoutToast, HandoutViewer } from "./Handouts";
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

const STATUS_LABEL = { connecting: "Conectando", live: "En vivo", replay: "Grabada", ended: "Terminada", error: "Sin conexión" };

type Props = { seat: Seat; source: TableSource; onLeave: () => void };

export function Table({ seat, source, onLeave }: Props) {
  const { state, connection, send } = useTable(source);
  const voice = useVoice(source.voice);
  const [tab, setTab] = useState<Tab>("mesa");
  const [draft, setDraft] = useState("");
  const [dice, setDice] = useState(false);
  const [viewing, setViewing] = useState<Handout | null>(null);
  const [toast, setToast] = useState<Handout | null>(null);
  const seenHandouts = useRef<number | null>(null);

  const sheet = state.sheets[seat.id];
  const party = state.seats.flatMap(({ id }) => (state.sheets[id] ? [state.sheets[id]] : []));
  const requests = state.requests.filter(({ playerId }) => playerId === seat.id);
  const unseenMaps = seenHandouts.current === null ? 0 : state.handouts.length - seenHandouts.current;

  useEffect(() => {
    if (connection.status === "connecting") return;
    if (seenHandouts.current === null) {
      seenHandouts.current = state.handouts.length;
      return;
    }
    if (state.handouts.length > seenHandouts.current) setToast(state.handouts.at(-1)!);
  }, [state.handouts, connection.status]);

  useEffect(() => {
    if (tab === "mapas") seenHandouts.current = state.handouts.length;
  }, [tab, state.handouts.length]);

  const dismissToast = useCallback(() => setToast(null), []);

  const open = (handout: Handout) => {
    setToast(null);
    setViewing(handout);
  };

  return (
    <div className="table">
      <header className="topbar">
        <button type="button" className="icon-button" onClick={onLeave} aria-label="Volver a la puerta">
          <ChevronLeft size={22} />
        </button>
        <div className="topbar-scene">
          <span className="eyebrow">{state.turn > 0 ? `Turno ${state.turn}` : source.label}</span>
          <h1>{state.scene?.name ?? "…"}</h1>
        </div>
        <span className={`status ${connection.status}${voice.speakers.includes("dm") ? " speaking" : ""}`} title={connection.detail}>
          <span className="dot" /> {STATUS_LABEL[connection.status]}
        </span>
      </header>

      {sheet && <Vitals sheet={sheet} speaking={voice.speakers.includes(seat.id)} />}
      {connection.status === "error" && (
        <p className="banner" role="alert">No pudimos entrar a la sala: {connection.detail}</p>
      )}

      <main className="panel" key={tab}>
        {tab === "mesa" && <Feed feed={state.feed} seats={state.seats} me={seat.id} onOpen={open} />}
        {tab === "ficha" && sheet && <SheetPanel sheet={sheet} party={party} seats={state.seats} />}
        {tab === "grimorio" && sheet && <GrimoirePanel sheet={sheet} />}
        {tab === "bolso" && sheet && <PackPanel sheet={sheet} />}
        {tab === "mapas" && <MapsPanel handouts={state.handouts} onOpen={open} />}
      </main>

      {tab === "mesa" && (
        <Composer
          name={seat.name}
          text={draft}
          onText={setDraft}
          voice={voice}
          disabled={connection.status === "connecting" || connection.status === "error"}
          onSend={(text) => send({ kind: "action", playerId: seat.id, text })}
        />
      )}

      <button
        type="button"
        className={`dice-fab${requests.length ? " requested" : ""}`}
        onClick={() => setDice(true)}
        aria-label={requests.length ? "El DM te pide una tirada" : "Tirar dados"}
      >
        <DieGlyph sides={20} value={requests.length ? "!" : 20} />
      </button>

      <nav className="tabbar" aria-label="Secciones">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <span className="tab-icon">
              <Icon size={21} strokeWidth={1.7} />
              {id === "mapas" && unseenMaps > 0 && <span className="pip" aria-label={`${unseenMaps} nuevos`} />}
            </span>
            {label}
          </button>
        ))}
      </nav>

      {toast && <HandoutToast handout={toast} onOpen={() => open(toast)} onDismiss={dismissToast} />}
      {viewing && <HandoutViewer handout={viewing} onClose={() => setViewing(null)} />}
      {dice && (
        <DiceTray
          request={requests[0]}
          onClose={() => setDice(false)}
          onRoll={(roll, requestId) =>
            send({ kind: "roll", playerId: seat.id, requestId, sides: roll.sides, rolls: roll.rolls, modifier: roll.modifier })
          }
        />
      )}
    </div>
  );
}
