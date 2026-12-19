import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { HostedApi, HostedError, HostedSource } from "../sources/hosted";
import type { HostedSeat } from "../sources/hosted";
import { hostedSeatStore, rejectedHostedInvite, resolveHostedInvite } from "../sources/hosted-seat";
import { Wordmark } from "../design/Wordmark";
import { Table } from "./Table";
import { jobBlurb } from "./seats";

type Job = Parameters<HostedApi["join"]>[1];
const JOBS: { id: Job; label: string }[] = [
  { id: "guerrero", label: "Guerrero" }, { id: "asesino", label: "Asesino" },
  { id: "mago", label: "Mago" }, { id: "sanador", label: "Sanador" },
];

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
  const [restoring, setRestoring] = useState(() => !location.hash && hostedSeatStore(gameId).password() !== null);
  const navigation = useRef(0);
  const restored = useRef(false);

  useEffect(() => {
    const readInvite = () => {
      const fragment = new URLSearchParams(location.hash.slice(1));
      const code = fragment.get("recovery");
      const seat = fragment.get("seat");
      setInvite(code ? null : seat);
      if (code || seat !== null) history.replaceState(history.state, "", location.pathname + location.search);
      navigation.current += 1;
      setRecovery(code);
      setSession(null);
      setApi(null);
      setBusy(false);
      setRestoring(false);
      setError("");
    };
    window.addEventListener("hashchange", readInvite);
    if (location.hash) readInvite();
    return () => window.removeEventListener("hashchange", readInvite);
  }, [gameId]);

  const store = hostedSeatStore(gameId);
  const sit = (client: HostedApi, seat: HostedSeat, attempt = 0) => {
    if (attempt === 0) store.write(seat, client.password);
    setApi(client);
    setSession({ seat, source: new HostedSource(client, seat, () => store.clear(seat)), attempt });
    setInvite(null);
  };

  const enter = async (secret = password) => {
    if (busy) return;
    const revision = navigation.current;
    const saved = store.read();
    const code = invite ?? (saved && "invite" in saved ? saved.invite : null);
    setBusy(true);
    setError("");
    try {
      if (api) {
        const seat = await (invite !== null
          ? resolveHostedInvite(api, invite, saved, { name: name.trim(), job })
          : api.join(name.trim(), job));
        if (!seat) throw new Error("No se pudo abrir este asiento.");
        if (revision === navigation.current) sit(api, seat);
      } else {
        const client = new HostedApi(gameId, secret);
        if (recovery) {
          const seat = await client.recover(recovery);
          if (revision !== navigation.current) return;
          sit(client, seat);
          setRecovery(null);
        } else if (code !== null) {
          const seat = await resolveHostedInvite(client, code, saved);
          if (revision !== navigation.current) return;
          if (seat) sit(client, seat);
          else {
            if (!saved || "invite" in saved) store.write({ invite: code }, secret);
            setInvite(code);
            setApi(client);
          }
        } else {
          const lobby = await client.lobby();
          if (revision !== navigation.current) return;
          if (saved && "token" in saved) sit(client, saved);
          else if (lobby.phase === "lobby") setApi(client);
          else throw new Error(lobby.phase === "finished"
            ? "La mesa está cerrada. Abrí un enlace para recuperar tu asiento."
            : "La mesa está completa. Abrí un enlace para recuperar tu asiento.");
        }
        setPassword("");
      }
    } catch (cause) {
      if (revision === navigation.current) {
        if (cause instanceof HostedError && cause.code === "invalid_password" && secret === store.password()) store.forgetPassword();
        if (code !== null && !recovery && rejectedHostedInvite(cause, !api)) {
          store.clear({ invite: code });
          setInvite(null);
          setApi(null);
        }
        setError(cause instanceof Error ? cause.message : "No se pudo entrar a la mesa.");
      }
    } finally {
      if (revision === navigation.current) {
        setBusy(false);
        setRestoring(false);
      }
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void enter();
  };

  useEffect(() => {
    const secret = store.password();
    if (!restoring || restored.current || secret === null) return;
    restored.current = true;
    void enter(secret);
  }, []);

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

  const heading = restoring ? "Volviendo a la mesa…" : recovery ? "Recuperá tu asiento" : api ? "Creá tu personaje" : "Entrá a la mesa";
  return (
    <main className="a-root entrada hosted-entrada">
      <form className="entrada-form" onSubmit={submit} aria-busy={restoring || busy}>
        <div className="entrada-body">
          <Wordmark height={48} />
          <p className="a-label entrada-chapter">Mesa en vivo</p>
          <h1 className="a-display">{heading}</h1>
          {!restoring && (api ? (
            <>
              <div className="a-field-group">
                <label className="a-label" htmlFor="hero-name">Nombre del personaje</label>
                <input id="hero-name" className="a-field" required autoComplete="off" maxLength={32} value={name} onChange={(event) => setName(event.target.value)} />
              </div>
              <fieldset className="seat-picker">
                <legend className="a-section">Elegí tu clase</legend>
                {JOBS.map(({ id, label }) => (
                  <label key={id} className="a-row seat-row">
                    <input type="radio" name="job" value={id} checked={job === id} onChange={() => setJob(id)} />
                    <span className="a-row__text">
                      <span className="a-row__title">{label}</span>
                      <span className="a-row__note">{jobBlurb(label)}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <div className="a-field-group">
              <label className="a-label" htmlFor="table-password">Contraseña de la mesa</label>
              <input id="table-password" className="a-field" required type="password" autoComplete="off" maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
              <p className="a-caption">{recovery ? "Con la contraseña recuperás tu personaje donde lo dejaste." : "Te la pasa quien abrió la mesa."}</p>
            </div>
          ))}
          {error && <p className="a-note" role="alert">{error}</p>}
        </div>
        {!restoring && (
          <div className="entrada-foot">
            <button type="submit" className="a-btn a-btn--primary a-btn--block" disabled={busy}>{api ? "Sentarme a la mesa" : "Entrar"}</button>
            {!api && recovery && (
              <button type="button" className="a-btn a-btn--tertiary a-btn--block" disabled={busy} onClick={() => { setRecovery(null); setError(""); }}>
                Usar la invitación sin recuperar asiento
              </button>
            )}
          </div>
        )}
      </form>
    </main>
  );
}
