import { useEffect, useRef, useState } from "react";
import type { Seat, Sheet } from "../protocol/table";
import type { SavedSeat } from "../App";
import type { Recording } from "../sources/recording";
import type { LiveKitGrant } from "../sources/livekit";
import { Wordmark } from "../design/Wordmark";
import { Disc } from "./Vitals";
import { jobBlurb, jobLabel, seatClass } from "./seats";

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
    <main className="a-root entrada">
      <div className="entrada-body">
        <Wordmark height={48} />
        <p className="a-label entrada-chapter">{turns > 0 ? `Partida real · ${seats.length} jugadores · ${turns} turnos` : "Mesa de práctica"}</p>
        <h1 className="a-display">{recording?.title ?? "La Puerta del Musgo"}</h1>

        <fieldset className="seat-picker" aria-busy={!recording && !failed}>
          <legend className="a-section">Elegí tu personaje</legend>
          {failed && (
            <p className="a-note">
              No pudimos cargar la partida. <button type="button" className="a-btn a-btn--tertiary a-btn--sm" onClick={() => location.reload()}>Reintentar</button>
            </p>
          )}
          {!recording && !failed && [0, 1, 2].map((slot) => <span key={slot} className="a-row seat-row skeleton" aria-hidden />)}
          {seats.map((option) => {
            const sheet = sheets.get(option.id);
            return (
              <label key={option.id} className="a-row seat-row">
                <input type="radio" name="seat" value={option.id} checked={option.id === seatId} onChange={() => setSeatId(option.id)} />
                <Disc name={option.name} seat={seatClass(seats, option.id)} />
                <span className="a-row__text">
                  <span className="a-row__title">{option.name}</span>
                  <span className="a-row__note">
                    {jobLabel(option.job, sheet?.gender)}{sheet && ` · nivel ${sheet.level}`} · {jobBlurb(option.job)}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>

        <section className="gate-source" aria-labelledby="gate-source">
          <h2 id="gate-source" className="a-section">Cómo jugar</h2>
          <div className="a-tabs" role="radiogroup" aria-label="Cómo jugar">
            <button type="button" className="a-tab" role="radio" aria-checked={kind === "replay"} aria-selected={kind === "replay"} onClick={() => setKind("replay")}>Partida grabada</button>
            <button type="button" className="a-tab" role="radio" aria-checked={kind === "livekit"} aria-selected={kind === "livekit"} onClick={() => setKind("livekit")}>Sala en vivo</button>
          </div>
          <p className="a-caption">{SOURCE_HINT[kind]}</p>
          {kind === "livekit" && (
            <>
              <div className="a-field-group">
                <label className="a-label" htmlFor="livekit-url">Servidor LiveKit</label>
                <input id="livekit-url" className="a-field" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="wss://…" />
              </div>
              <div className="a-field-group">
                <label className="a-label" htmlFor="livekit-token">Token de personaje</label>
                <input id="livekit-token" className="a-field" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
              </div>
            </>
          )}
        </section>
      </div>

      <div className="entrada-foot">
        <button type="button" className="a-btn a-btn--primary a-btn--block" disabled={!seat || !recording || joining || (kind === "livekit" && !validGrant)} onClick={() => void sit()}>
          {seat ? `Sentarte como ${seat.name}` : "Elegí un personaje"}
        </button>
      </div>
    </main>
  );
}
