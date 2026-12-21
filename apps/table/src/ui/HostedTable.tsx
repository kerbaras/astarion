import { useEffect, useRef, useState } from "react";
import { HostedApi, HostedError, HostedSource } from "../sources/hosted";
import type { HostedSeat } from "../sources/hosted";
import { hostedSeatStore, rejectedHostedInvite, resolveHostedInvite } from "../sources/hosted-seat";
import { Button, Label, SlideAction, Status } from "../design/astarion";
import { ChoiceGroup, ChoiceRow, Entrada, EntradaCiro } from "./Entrada";
import { Table } from "./Table";
import type { TableView } from "./Table";
import { jobBlurb } from "./seats";
import { useAccount } from "../account";
import { SignInEntry } from "./Home";

type Job = Parameters<HostedApi["join"]>[1];
const JOBS: { id: Job; label: string }[] = [
  { id: "guerrero", label: "Guerrero" }, { id: "asesino", label: "Asesino" },
  { id: "mago", label: "Mago" }, { id: "sanador", label: "Sanador" },
];

/** A `#recovery=` or `#seat=` link the player opened; the fragment never reaches the host's logs. */
function linkFragment() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const recovery = fragment.get("recovery");
  return { recovery, invite: recovery ? null : fragment.get("seat"), opened: recovery !== null || fragment.has("seat") };
}

export function HostedTable({ gameId }: { gameId: string }) {
  const account = useAccount();
  /** The table belongs to an account: the signed-in account is the seat, on any device. */
  const [signedTable, setSignedTable] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [recovery, setRecovery] = useState(() => linkFragment().recovery);
  const [invite, setInvite] = useState(() => linkFragment().invite);
  const [password, setPassword] = useState("");
  /** The host asked for the table password: this device has not typed it yet. */
  const [locked, setLocked] = useState(false);
  const [api, setApi] = useState<HostedApi | null>(null);
  const [session, setSession] = useState<{ seat: HostedSeat; source: HostedSource; attempt: number } | null>(null);
  const [name, setName] = useState("");
  const [job, setJob] = useState<Job>("guerrero");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Every visit and every opened link first asks the host which seat this device already holds. */
  const [visit, setVisit] = useState(0);
  const [entering, setEntering] = useState(true);
  const entered = useRef(-1);
  const navigation = useRef(0);
  /** The seat the host recognised for this device, kept when an opened seat link turns out to be taken. */
  const deviceSeat = useRef<HostedSeat | null>(null);
  /** Where a newly seated player starts: the live table, or the chat when they chose text only. */
  const view = useRef<TableView>("call");

  useEffect(() => {
    const clearFragment = () => history.replaceState(history.state, "", location.pathname + location.search);
    if (linkFragment().opened) clearFragment();
    const readLink = () => {
      const link = linkFragment();
      if (link.opened) clearFragment();
      navigation.current += 1;
      setRecovery(link.recovery);
      setInvite(link.invite);
      setSession(null);
      setApi(null);
      setBusy(false);
      setError("");
      setEntering(true);
      setVisit((count) => count + 1);
    };
    window.addEventListener("hashchange", readLink);
    return () => window.removeEventListener("hashchange", readLink);
  }, [gameId]);

  const store = hostedSeatStore(gameId);
  const sit = (client: HostedApi, seat: HostedSeat, attempt = 0) => {
    // The host's cookie now holds this seat; an invite or older token kept here would only shadow it.
    const saved = store.read();
    if (saved) store.clear(saved);
    setApi(client);
    setSession({ seat, source: new HostedSource(client, seat), attempt });
    setInvite(null);
  };

  const enter = async (secret = password, signed = signedTable) => {
    if (busy) return;
    let retried = false;
    const revision = navigation.current;
    const saved = store.read();
    const code = invite ?? (saved && "invite" in saved ? saved.invite : null);
    setBusy(true);
    setError("");
    try {
      if (api) {
        const seat = await (code !== null
          ? resolveHostedInvite(api, code, deviceSeat.current, { name: name.trim(), job })
          : api.join(name.trim(), job));
        if (!seat) throw new Error("No se pudo abrir este asiento.");
        if (revision === navigation.current) sit(api, seat);
        return;
      }
      const client = new HostedApi(gameId, secret, undefined, signed ? account.token : undefined);
      if (recovery) {
        const seat = await client.recover(recovery);
        if (revision !== navigation.current) return;
        sit(client, seat);
        setRecovery(null);
      } else {
        const stored = saved && "token" in saved ? saved : null;
        const mine = await client.me(stored?.token).catch((cause) => {
          if (cause instanceof HostedError && cause.code === "invalid_seat") return null;
          throw cause;
        });
        // The host now remembers this device by cookie; a seat an older Mesa kept in storage was handed over once.
        if (stored) store.clear(stored);
        if (revision !== navigation.current) return;
        deviceSeat.current = mine;
        if (code !== null) {
          const seat = await resolveHostedInvite(client, code, mine);
          if (revision !== navigation.current) return;
          if (seat) sit(client, seat);
          else {
            store.remember(code);
            setInvite(code);
            setApi(client);
          }
        } else if (mine) sit(client, mine);
        else {
          const lobby = await client.lobby();
          if (revision !== navigation.current) return;
          if (lobby.phase === "lobby") setApi(client);
          else throw new Error(lobby.phase === "finished" ? "La mesa está cerrada."
            : signed ? "La partida ya empezó y tu cuenta no tiene personaje en esta mesa."
              : "La partida ya empezó. Pedile a tu grupo un enlace para recuperar tu personaje.");
        }
      }
      setLocked(false);
      setPassword("");
    } catch (cause) {
      if (revision !== navigation.current) return;
      if (cause instanceof HostedError && cause.code === "sign_in") {
        if (account.signedIn && !signed) {
          retried = true;
          setSignedTable(true);
          void enter(secret, true);
        } else setNeedsSignIn(true);
        return;
      }
      if (cause instanceof HostedError && cause.code === "invalid_password") {
        setLocked(true);
        if (secret) setError(cause.message);
        return;
      }
      if (code !== null && !recovery && rejectedHostedInvite(cause, !api)) {
        store.clear({ invite: code });
        setInvite(null);
        setApi(null);
      }
      setError(cause instanceof Error ? cause.message : "No se pudo entrar a la mesa.");
    } finally {
      if (revision === navigation.current && !retried) {
        setBusy(false);
        setEntering(false);
      }
    }
  };

  useEffect(() => {
    if (entered.current === visit) return;
    entered.current = visit;
    void enter("");
  }, [visit]);

  useEffect(() => {
    if (!needsSignIn || !account.signedIn) return;
    setNeedsSignIn(false);
    setSignedTable(true);
    setEntering(true);
    setVisit((count) => count + 1);
  }, [needsSignIn, account.signedIn]);

  const code = `Mesa ${gameId.replace(/^game_/, "").slice(0, 4).toUpperCase()}`;
  if (needsSignIn) {
    return <SignInEntry code={code} title="Sumate a la mesa"
      lead="Esta mesa es de quien la abrió y su grupo: iniciá sesión para sentarte. Tu cuenta te sienta desde cualquier dispositivo." />;
  }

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
        recoveryLink={api.account ? undefined : async () => {
          const { code } = await api.recovery(seat.token);
          return new URL(`${location.pathname}#recovery=${code}`, location.origin).href;
        }}
      />
    );
  }

  const heading = entering ? "Entrando a la mesa…" : recovery ? "Recuperá tu asiento" : api ? "Creá tu personaje" : "Sumate a la mesa";
  const lead = entering ? undefined
    : locked ? "La mesa tiene contraseña: te la pasa quien la abrió. Este dispositivo la recuerda después."
      : recovery ? "Recuperá tu personaje donde lo dejaste."
        : api ? "Elegí un nombre y una clase, y sentate. La partida empieza cuando alguien de la mesa lo diga." : undefined;
  return (
    <Entrada code={code} title={heading} lead={lead} busy={entering || busy}
      onSubmit={() => void enter()}
      foot={!entering && (
        <>
          {api && <Button variant="link" chevron type="submit" disabled={busy} onClick={() => { view.current = "chat"; }}>Entrar sin llamada, solo texto</Button>}
          {!api && recovery && (
            <Button variant="link" chevron disabled={busy} onClick={() => { setRecovery(null); setError(""); }}>Usar la invitación sin recuperar asiento</Button>
          )}
          <SlideAction type="submit" disabled={busy} onClick={() => { view.current = "call"; }}>{api ? `Sentarme como ${name.trim() || "tu personaje"}` : locked ? "Entrar" : "Reintentar"}</SlideAction>
        </>
      )}>
      <EntradaCiro state={entering ? "Conectando" : "Narrador"} aside={<Status tone="live">En vivo</Status>} />
      {!entering && (api ? (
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
      ) : locked && (
        <div className="entrada-fields">
          <Label as="label" htmlFor="table-password">Contraseña de la mesa</Label>
          <input id="table-password" className="field" required type="password" autoComplete="off" maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
      ))}
      {error && <p className="entrada-note" role="alert">{error}</p>}
    </Entrada>
  );
}
