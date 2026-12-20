import { useEffect, useRef, useState } from "react";
import { HostedApi, HostedError, HostedSource } from "../sources/hosted";
import type { HostedSeat } from "../sources/hosted";
import { hostedSeatStore, rejectedHostedInvite, resolveHostedInvite } from "../sources/hosted-seat";
import { Button, Label, SlideAction, Status } from "../design/astarion";
import { ChoiceGroup, ChoiceRow, Entrada, EntradaCiro } from "./Entrada";
import { Table } from "./Table";
import type { TableView } from "./Table";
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
  /** Where a newly seated player starts: the live table, or the chat when they chose text only. */
  const view = useRef<TableView>("call");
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
        initialView={view.current}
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

  const heading = restoring ? "Volviendo a la mesa…" : recovery ? "Recuperá tu asiento" : api ? "Creá tu personaje" : "Sumate a la mesa";
  const lead = restoring ? undefined : recovery ? "Con la contraseña recuperás tu personaje donde lo dejaste."
    : api ? "Elegí un nombre y una clase, y sentate." : "Te pasa la contraseña quien abrió la mesa.";
  return (
    <Entrada code={`Mesa ${gameId.replace(/^game_/, "").slice(0, 4).toUpperCase()}`} title={heading} lead={lead} busy={restoring || busy}
      onSubmit={() => void enter()}
      foot={!restoring && (
        <>
          {api && <Button variant="link" chevron type="submit" disabled={busy} onClick={() => { view.current = "chat"; }}>Entrar sin llamada, solo texto</Button>}
          {!api && recovery && (
            <Button variant="link" chevron disabled={busy} onClick={() => { setRecovery(null); setError(""); }}>Usar la invitación sin recuperar asiento</Button>
          )}
          <SlideAction type="submit" disabled={busy} onClick={() => { view.current = "call"; }}>{api ? `Sentarme como ${name.trim() || "tu personaje"}` : "Entrar"}</SlideAction>
        </>
      )}>
      <EntradaCiro state={restoring ? "Conectando" : "Narrador"} aside={<Status tone="live">En vivo</Status>} />
      {!restoring && (api ? (
        <>
          <div className="entrada-fields">
            <Label as="label" htmlFor="hero-name">Nombre del personaje</Label>
            <input id="hero-name" className="field" required autoComplete="off" maxLength={32} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <ChoiceGroup label="Clase">
            {JOBS.map(({ id, label }, index) => (
              <ChoiceRow key={id} checked={job === id} onSelect={() => setJob(id)} last={index === JOBS.length - 1}
                letter={label.charAt(0)} title={label} note={jobBlurb(label)} />
            ))}
          </ChoiceGroup>
        </>
      ) : (
        <div className="entrada-fields">
          <Label as="label" htmlFor="table-password">Contraseña de la mesa</Label>
          <input id="table-password" className="field" required type="password" autoComplete="off" maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
      ))}
      {error && <p className="entrada-note" role="alert">{error}</p>}
    </Entrada>
  );
}
