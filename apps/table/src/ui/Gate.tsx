import { useEffect, useRef, useState } from "react";
import type { Seat, Sheet } from "../protocol/table";
import type { SavedSeat } from "../App";
import type { Recording } from "../sources/recording";
import type { LiveKitGrant } from "../sources/livekit";
import { Button, Label, SlideAction } from "../design/astarion";
import { ChoiceGroup, ChoiceRow, Entrada, EntradaCiro } from "./Entrada";
import type { TableView } from "./Table";
import { jobBlurb, jobLabel } from "./seats";

export type SourceKind = "replay" | "livekit";

const RECORDING_URL = "/recordings/puerta-del-musgo.json";

const SOURCE_HINT: Record<SourceKind, string> = {
  replay: "Reviví una partida real turno a turno. Si hablás o escribís, te contesta un DM de práctica.",
  livekit: "Con el enlace y el token de personaje que te dio el DM. Para una partida alojada, abrí la invitación.",
};

type Props = {
  saved: SavedSeat | null;
  onSit: (seat: Seat, kind: SourceKind, recording: Recording, grant?: LiveKitGrant, view?: TableView) => Promise<void>;
};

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
  const scene = recording?.events.find(({ event }) => event.kind === "scene")?.event;
  const seat = seats.find(({ id }) => id === seatId);

  const resumed = useRef(false);
  useEffect(() => {
    if (!saved || !recording || resumed.current) return;
    resumed.current = true;
    const seat = recording.events.flatMap(({ event }) => (event.kind === "seats" ? event.seats : [])).find(({ id }) => id === saved.seatId);
    if (seat) void onSit(seat, saved.kind, recording);
  }, [saved, recording, onSit]);

  const sit = async (view: TableView) => {
    if (!seat || !recording) return;
    setJoining(true);
    try {
      await onSit(seat, kind, recording, kind === "livekit" ? { url: url.trim(), token: token.trim() } : undefined, view);
    } finally {
      setJoining(false);
    }
  };
  const blocked = !seat || !recording || joining || (kind === "livekit" && !validGrant);

  return (
    <Entrada code={kind === "replay" ? "Práctica" : "Sala en vivo"} title="Sumate a la mesa" lead="Elegí un personaje y entrá a jugar."
      foot={
        <>
          <Button variant="link" chevron disabled={blocked} onClick={() => void sit("chat")}>Entrar sin llamada, solo texto</Button>
          <SlideAction disabled={blocked} onClick={() => void sit("call")}>{seat ? `Sentarme como ${seat.name}` : "Elegí un personaje"}</SlideAction>
        </>
      }>
      <EntradaCiro state={kind === "replay" ? "Grabado" : "En vivo"} aside={turns > 0 ? <Label>{turns} turnos</Label> : undefined} />
      <h2 className="entrada-title">{recording?.title ?? "La Puerta del Musgo"}</h2>
      <p className="entrada-sub">{turns > 0 ? `Partida real · ${seats.length} jugadores${scene?.kind === "scene" ? ` · ${scene.name}` : ""}` : "Mesa de práctica"}</p>

      <ChoiceGroup label="Personajes" busy={!recording && !failed}>
        {failed && (
          <p className="entrada-note">
            No pudimos cargar la partida. <Button variant="link" onClick={() => location.reload()}>Reintentar</Button>
          </p>
        )}
        {!recording && !failed && [0, 1, 2].map((slot) => <span key={slot} className="as-row as-row--divider skeleton" aria-hidden="true" />)}
        {seats.map((option, index) => {
          const sheet = sheets.get(option.id);
          return (
            <ChoiceRow key={option.id} checked={option.id === seatId} onSelect={() => setSeatId(option.id)} last={index === seats.length - 1}
              letter={option.name.charAt(0).toUpperCase()} title={option.name}
              note={`${jobLabel(option.job, sheet?.gender)}${sheet ? ` · nivel ${sheet.level}` : ""} · ${jobBlurb(option.job)}`} />
          );
        })}
      </ChoiceGroup>

      <ChoiceGroup label="Cómo jugar">
        <ChoiceRow checked={kind === "replay"} onSelect={() => setKind("replay")} title="Partida grabada"
          note={kind === "replay" ? SOURCE_HINT.replay : undefined} />
        <ChoiceRow checked={kind === "livekit"} onSelect={() => setKind("livekit")} title="Sala en vivo" last={kind !== "livekit"}
          note={kind === "livekit" ? SOURCE_HINT.livekit : undefined} />
        {kind === "livekit" && (
          <div className="entrada-fields">
            <Label as="label" htmlFor="livekit-url">Servidor LiveKit</Label>
            <input id="livekit-url" className="field" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="wss://…" />
            <Label as="label" htmlFor="livekit-token">Token de personaje</Label>
            <input id="livekit-token" className="field" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
          </div>
        )}
      </ChoiceGroup>
    </Entrada>
  );
}
