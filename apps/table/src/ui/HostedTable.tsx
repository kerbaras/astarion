import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { HostedApi, HostedSource } from "../sources/hosted";
import type { HostedSeat } from "../sources/hosted";
import { Table } from "./Table";

type Job = Parameters<HostedApi["join"]>[1];
const JOBS: { id: Job; label: string }[] = [
  { id: "guerrero", label: "Guerrero" }, { id: "asesino", label: "Asesino" },
  { id: "mago", label: "Mago" }, { id: "sanador", label: "Sanador" },
];

function savedSeat(path: string): HostedSeat | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(path) ?? "null");
    if (typeof value?.playerId === "string" && typeof value?.token === "string" && typeof value?.name === "string") return value;
  } catch { /* Session storage is optional. */ }
  return null;
}

export function HostedTable({ gameId }: { gameId: string }) {
  const [recovery, setRecovery] = useState<string | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [api, setApi] = useState<HostedApi | null>(null);
  const [session, setSession] = useState<{ seat: HostedSeat; source: HostedSource; attempt: number } | null>(null);
  const [name, setName] = useState("");
  const [job, setJob] = useState<Job>("guerrero");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const navigation = useRef(0);
  const path = `/games/${gameId}`;

  useEffect(() => {
    const readInvite = () => {
      const fragment = new URLSearchParams(location.hash.slice(1));
      const code = fragment.get("recovery");
      setInvite(code ? null : fragment.get("seat"));
      if (code) history.replaceState(history.state, "", location.pathname + location.search);
      navigation.current += 1;
      setRecovery(code);
      setSession(null);
      setApi(null);
      setBusy(false);
      setError("");
    };
    window.addEventListener("hashchange", readInvite);
    readInvite();
    return () => window.removeEventListener("hashchange", readInvite);
  }, []);

  const sit = (client: HostedApi, seat: HostedSeat, attempt = 0) => {
    try { sessionStorage.setItem(path, JSON.stringify(seat)); } catch { /* Keep playing in this tab. */ }
    setApi(client);
    setSession({ seat, source: new HostedSource(client, seat), attempt });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const revision = navigation.current;
    setBusy(true);
    setError("");
    try {
      if (api) {
        const seat = await (invite ? api.invitedSeat(invite, { name: name.trim(), job }) : api.join(name.trim(), job));
        if (!seat) throw new Error("No se pudo abrir este asiento.");
        if (revision === navigation.current) sit(api, seat);
      } else {
        const client = new HostedApi(gameId, password);
        if (recovery) {
          const seat = await client.recover(recovery);
          if (revision !== navigation.current) return;
          sit(client, seat);
          setRecovery(null);
        } else if (invite) {
          const seat = await client.invitedSeat(invite);
          if (revision !== navigation.current) return;
          if (seat) sit(client, seat);
          else setApi(client);
        } else {
          const lobby = await client.lobby();
          if (revision !== navigation.current) return;
          const seat = savedSeat(path);
          if (seat) sit(client, seat);
          else if (lobby.phase === "lobby") setApi(client);
          else throw new Error("La mesa ya empezó. Abrí un enlace para recuperar tu asiento.");
        }
        setPassword("");
      }
    } catch (cause) {
      if (revision === navigation.current) setError(cause instanceof Error ? cause.message : "No se pudo entrar a la mesa.");
    } finally {
      if (revision === navigation.current) setBusy(false);
    }
  };

  if (session && api) {
    const { seat, source, attempt } = session;
    return (
      <Table
        key={`${seat.playerId}-${attempt}`}
        seat={{ id: seat.playerId, name: seat.name, job: "" }}
        source={source}
        recorded={false}
        draftScope={`hosted:${gameId}`}
        onRestart={() => sit(api, seat, attempt + 1)}
        onLeave={() => {
          source.disconnect();
          if (history.state?.table) history.back();
          setSession(null);
          setApi(null);
        }}
        recoveryLink={async () => {
          const { code } = await api.recovery(seat.token);
          return new URL(`${location.pathname}#recovery=${code}`, location.origin).href;
        }}
      />
    );
  }

  return (
    <div className="gate">
      <div className="gate-art" aria-hidden />
      <header className="gate-title">
        <p className="eyebrow">Mesa en vivo</p>
        <h1>Astarion</h1>
        <p className="gate-sub">{recovery ? "Recuperá tu asiento" : api ? "Creá tu personaje" : "Entrá a la mesa"}</p>
      </header>
      <form className="gate-fields" onSubmit={(event) => void submit(event)}>
        {api ? (
          <>
            <label>Nombre del personaje<input required autoComplete="off" maxLength={32} value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label>Clase<select value={job} onChange={(event) => setJob(event.target.value as Job)}>
              {JOBS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select></label>
          </>
        ) : (
          <label>Contraseña de la mesa<input required type="password" autoComplete="off" maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        )}
        {error && <p className="composer-notice" role="alert">{error}</p>}
        <button type="submit" className="cta" disabled={busy}>{api ? "Sentarme a la mesa" : "Entrar"}</button>
        {!api && recovery && <button type="button" className="ghost" disabled={busy} onClick={() => { setRecovery(null); setError(""); }}>Usar la invitación sin recuperar asiento</button>}
      </form>
    </div>
  );
}
