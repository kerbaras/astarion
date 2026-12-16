import { ChevronRight, Radio, ScrollText } from "lucide-react";
import { useEffect, useState } from "react";
import type { Seat, Sheet } from "../protocol/table";
import type { Recording } from "../sources/recording";
import { jobIcon } from "./seats";

export type SourceKind = "replay" | "livekit";

const RECORDING_URL = "/recordings/puerta-del-musgo.json";

type Props = { onSit: (seat: Seat, kind: SourceKind, recording: Recording) => Promise<void> };

export function Gate({ onSit }: Props) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [failed, setFailed] = useState(false);
  const [seatId, setSeatId] = useState<string | null>(null);
  const [kind, setKind] = useState<SourceKind>("replay");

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

  return (
    <div className="gate">
      <div className="gate-art" aria-hidden />
      <header className="gate-title">
        <p className="eyebrow">Mesa de juego</p>
        <h1>Astarion</h1>
        <p className="gate-sub">{recording?.title ?? "La Puerta del Musgo"}</p>
        {turns > 0 && <p className="gate-meta">Partida real · {seats.length} jugadores · {turns} turnos</p>}
      </header>

      <section className="gate-seats" aria-label="Elegí tu personaje">
        <h2 className="section-label">Elegí tu personaje</h2>
        {failed && <p className="empty">No se pudo cargar la partida grabada.</p>}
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
                <span>{option.job}{sheet && ` · Nivel ${sheet.level}`}</span>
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

      <section className="gate-source" aria-label="Conexión">
        <h2 className="section-label">Conexión</h2>
        <div className="segmented" role="radiogroup">
          <button type="button" role="radio" aria-checked={kind === "replay"} onClick={() => setKind("replay")}>
            <ScrollText size={16} /> Partida grabada
          </button>
          <button type="button" role="radio" aria-checked={kind === "livekit"} onClick={() => setKind("livekit")}>
            <Radio size={16} /> Sala LiveKit
          </button>
        </div>
        <p className="hint">
          {kind === "replay"
            ? "Revive la partida turno a turno. Lo que escribas o tires aparece en tu mesa."
            : "Entra a la sala local con voz. Requiere el servidor LiveKit y el DM corriendo en esta red."}
        </p>
      </section>

      <button
        type="button"
        className="cta"
        disabled={!seat || !recording}
        onClick={() => seat && recording && void onSit(seat, kind, recording)}
      >
        {seat ? `Sentarse como ${seat.name}` : "Elegí un personaje"} <ChevronRight size={18} />
      </button>
    </div>
  );
}
