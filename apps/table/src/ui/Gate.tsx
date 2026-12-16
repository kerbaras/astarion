import { ChevronRight, Radio, ScrollText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Seat, Sheet } from "../protocol/table";
import type { SavedSeat } from "../App";
import type { Recording } from "../sources/recording";
import type { LiveKitGrant } from "../sources/livekit";
import { jobBlurb, jobIcon, jobLabel } from "./seats";

export type SourceKind = "replay" | "livekit";

const RECORDING_URL = "/recordings/puerta-del-musgo.json";

const SOURCE_HINT: Record<SourceKind, string> = {
  replay: "Reviví una partida real turno a turno. Si escribís o tirás, te contesta un DM de práctica.",
  livekit: "Entrá a una sala de práctica con el enlace y el token de personaje que te dio el DM. Para una partida alojada, abrí la invitación en su lugar.",
};

type Props = { saved: SavedSeat | null; onSit: (seat: Seat, kind: SourceKind, recording: Recording, grant?: LiveKitGrant) => Promise<void> };

export function Gate({ saved, onSit }: Props) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [failed, setFailed] = useState(false);
  const [seatId, setSeatId] = useState<string | null>(saved?.seatId ?? null);
  const [kind, setKind] = useState<SourceKind>(saved?.kind ?? "replay");
  const [joining, setJoining] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const validGrant = /^wss?:\/\//.test(url.trim()) && Boolean(token.trim());

  useEffect(() => {
    fetch(RECORDING_URL)
      .then((response) => (response.ok ? (response.json() as Promise<Recording>) : Promise.reject()))
      .then(setRecording, () => setFailed(true));
  }, []);

  const seats = recording?.events.flatMap(({ event }) => (event.kind === "seats" ? event.seats : [])) ?? [];
  const sheets = new Map<string, Sheet>();
  for (const { event } of recording?.events ?? []) if (event.kind === "sheet" && !sheets.has(event.sheet.id)) sheets.set(event.sheet.id, event.sheet);
  const turns = recording?.events.reduce((max, { event }) => (event.kind === "turn" ? Math.max(max, event.turn) : max), 0) ?? 0;
  const seat = seats.find(({ id }) => id === seatId);

  const resumed = useRef(false);
  useEffect(() => {
    if (!saved || !recording || resumed.current) return;
    resumed.current = true;
    const seat = recording.events.flatMap(({ event }) => (event.kind === "seats" ? event.seats : [])).find(({ id }) => id === saved.seatId);
    if (seat) void onSit(seat, saved.kind, recording);
  }, [saved, recording, onSit]);

  const sit = async () => {
    if (!seat || !recording) return;
    setJoining(true);
    try {
      await onSit(seat, kind, recording, kind === "livekit" ? { url: url.trim(), token: token.trim() } : undefined);
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="gate">
      <div className="gate-art" aria-hidden />
      <header className="gate-title">
        <p className="eyebrow">Mesa de juego</p>
        <h1>Astarion</h1>
        <p className="gate-sub">{recording?.title ?? "La Puerta del Musgo"}</p>
        <p className="gate-meta">{turns > 0 ? `Partida real · ${seats.length} jugadores · ${turns} turnos` : " "}</p>
      </header>

      <section className="gate-seats" aria-label="Elegí tu personaje" aria-busy={!recording && !failed}>
        <h2 className="section-label">Elegí tu personaje</h2>
        {failed && (
          <p className="empty">
            No pudimos cargar la partida. <button type="button" className="link" onClick={() => location.reload()}>Reintentar</button>
          </p>
        )}
        {!recording && !failed && [0, 1, 2].map((slot) => <span key={slot} className="seat-card skeleton" aria-hidden />)}
        {seats.map((option) => {
          const sheet = sheets.get(option.id);
          const Icon = jobIcon(option.job);
          return (
            <button
              key={option.id}
              type="button"
              className="seat-card"
              aria-pressed={option.id === seatId}
              onClick={() => setSeatId(option.id)}
            >
              <span className="seat-sigil"><Icon size={22} strokeWidth={1.6} /></span>
              <span className="seat-text">
                <strong>{option.name}</strong>
                <span>{jobLabel(option.job, sheet?.gender)}{sheet && ` · Nivel ${sheet.level}`}</span>
                <span className="seat-blurb">{jobBlurb(option.job)}</span>
              </span>
              {sheet && (
                <span className="seat-vitals">
                  <span className="hp">{sheet.maxHp} PV</span>
                  <span className="mp">{sheet.maxMp} PM</span>
                </span>
              )}
            </button>
          );
        })}
      </section>

      <section className="gate-source" aria-label="Cómo jugar">
        <h2 className="section-label">Cómo jugar</h2>
        <div className="segmented" role="radiogroup">
          <button type="button" role="radio" aria-checked={kind === "replay"} onClick={() => setKind("replay")}>
            <ScrollText size={16} /> Partida grabada
          </button>
          <button type="button" role="radio" aria-checked={kind === "livekit"} onClick={() => setKind("livekit")}>
            <Radio size={16} /> Sala en vivo
          </button>
        </div>
        <p className="hint">{SOURCE_HINT[kind]}</p>
        {kind === "livekit" && (
          <div className="gate-fields">
            <label>Servidor LiveKit<input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="wss://…" /></label>
            <label>Token de personaje<input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} /></label>
          </div>
        )}
      </section>

      <div className="gate-cta">
        <button type="button" className="cta" disabled={!seat || !recording || joining || (kind === "livekit" && !validGrant)} onClick={() => void sit()}>
          {seat ? `Sentarte como ${seat.name}` : "Elegí un personaje"} <ChevronRight size={18} />
        </button>
      </div>
    </div>
  );
}
