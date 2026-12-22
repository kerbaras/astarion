import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { HostedSeat } from "@astarion/table/sources/hosted";
import { HostedApi, HostedError, HostedSource } from "@astarion/table/sources/hosted";
import { rejectedHostedInvite, resolveHostedInvite } from "@astarion/table/sources/hosted-seat";
import { jobBlurb } from "@astarion/table/seats";
import { ChoiceGroup, ChoiceRow, Entrada, EntradaCiro } from "../design/Entrada";
import { Button, Field, Status } from "../design/ui";
import { tableCode } from "./link";
import type { TableLink } from "./link";
import { lastTable } from "./last-table";
import { seatStore } from "./seat-store";
import { TableScreen } from "./TableScreen";
import { useAccount } from "../account/account";
import { SignInEntry } from "../account/SignInEntry";
import { hostOrigin } from "../account/config";

type Job = Parameters<HostedApi["join"]>[1];
const JOBS: { id: Job; label: string }[] = [
  { id: "guerrero", label: "Guerrero" }, { id: "asesino", label: "Asesino" },
  { id: "mago", label: "Mago" }, { id: "sanador", label: "Sanador" },
];

/** At a table an account opened, `account` gives the session token the host takes in place of a seat token. */
const client = (link: TableLink, password: string, account?: () => Promise<string | null>) =>
  new HostedApi(link.gameId, password, (path, init) => fetch(`${link.origin}${path}`, init), account);

/** Sits this phone at a hosted table: the seat it already holds, an invite or recovery link, or a new hero in the lobby. */
export function HostedEntry({ link, onLeave }: { link: TableLink; onLeave: () => void }) {
  const account = useAccount();
  /** The table belongs to an account: the signed-in account is the seat, on any device. */
  const [signed, setSigned] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  /** The Clerk session only ever goes to the host this build signs in for, never to whatever server a pasted link names. */
  const accountHost = account.configured && link.origin === hostOrigin;
  const [password, setPassword] = useState("");
  const [locked, setLocked] = useState(false);
  const [recovery, setRecovery] = useState(link.recovery);
  const [invite, setInvite] = useState(link.invite);
  const [api, setApi] = useState<HostedApi | null>(null);
  const [session, setSession] = useState<{ seat: HostedSeat; source: HostedSource } | null>(null);
  const [name, setName] = useState("");
  const [job, setJob] = useState<Job>("guerrero");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const mine = useRef<HostedSeat | null>(null);

  const sit = (api: HostedApi, seat: HostedSeat) => {
    void seatStore.save(link.gameId, { ...seat, password: api.password, origin: link.origin });
    void lastTable.save(link);
    setApi(api);
    setInvite(null);
    setSession({ seat, source: new HostedSource(api, seat, () => {
      void seatStore.forget(link.gameId);
      void lastTable.forget(link.gameId);
    }) });
  };

  const enter = async (secret: string, signedTable = signed): Promise<void> => {
    try {
      if (api) {
        const seat = await (invite !== null
          ? resolveHostedInvite(api, invite, mine.current, { name: name.trim(), job })
          : api.join(name.trim(), job));
        if (!seat) throw new Error("No se pudo abrir este asiento.");
        sit(api, seat);
        return;
      }
      const stored = await seatStore.read(link.gameId, link.origin);
      const next = client(link, secret || stored?.password || "", signedTable ? account.token : undefined);
      if (recovery) {
        const seat = await next.recover(recovery).catch(async (cause) => {
          // A used recovery code is gone; this phone may already hold the seat it recovered.
          if (!(cause instanceof HostedError && cause.status === 401 && stored)) throw cause;
          return next.me(stored.token).catch(() => { throw cause; });
        });
        sit(next, seat);
        setRecovery(null);
        return;
      }
      mine.current = await next.me(stored?.token).catch((cause) => {
        if (cause instanceof HostedError && cause.code === "invalid_seat") return null;
        throw cause;
      });
      if (invite !== null) {
        const seat = await resolveHostedInvite(next, invite, mine.current);
        if (seat) sit(next, seat);
        else setApi(next);
      } else if (mine.current) sit(next, mine.current);
      else {
        const { phase } = await next.lobby();
        if (phase !== "lobby") {
          throw new Error(phase === "finished" ? "La mesa está cerrada."
            : signedTable ? "La partida ya empezó y tu cuenta no tiene personaje en esta mesa."
              : "La partida ya empezó. Pedile a tu grupo un enlace para recuperar tu personaje.");
        }
        setApi(next);
      }
      setLocked(false);
    } catch (cause) {
      if (cause instanceof HostedError && cause.code === "sign_in") {
        if (!accountHost) {
          setError("Esta mesa pide una cuenta de otro servidor. Abrí el enlace en el navegador.");
          return;
        }
        if (account.signedIn && !signedTable) {
          setSigned(true);
          return await enter(secret, true);
        }
        setNeedsSignIn(true);
        return;
      }
      if (cause instanceof HostedError && cause.code === "invalid_password") {
        setLocked(true);
        if (secret) setError(cause.message);
        return;
      }
      if (invite !== null && !recovery && rejectedHostedInvite(cause, !api)) {
        setInvite(null);
        setApi(null);
      }
      setError(cause instanceof Error && cause.message !== "Network request failed" ? cause.message
        : "No pudimos llegar a la mesa. Revisá el enlace y tu conexión.");
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    setBusy(true);
    setError("");
    void enter(password);
  };

  // Leaving the table, by Salir or Android Back, means the next launch opens home rather than this table.
  useEffect(() => {
    lastTable.entered();
    return () => void lastTable.forget(link.gameId);
  }, [link.gameId]);

  const enterOnOpen = useEffectEvent(() => void enter(""));
  // Wait for Clerk to restore a saved session, so a returning player is not asked to sign in again.
  useEffect(() => {
    if (account.loaded) enterOnOpen();
  }, [account.loaded]);

  const enterSignedIn = () => {
    setNeedsSignIn(false);
    setSigned(true);
    setBusy(true);
    void enter("", true);
  };

  if (needsSignIn) {
    return <SignInEntry code={tableCode(link.gameId)} title="Sumate a la mesa" onBack={onLeave} onSignedIn={enterSignedIn}
      lead="Esta mesa es de quien la abrió y su grupo: iniciá sesión con tu mail para sentarte." />;
  }

  if (session && api) {
    const { seat, source } = session;
    return (
      <TableScreen source={source} seat={{ id: seat.playerId, name: seat.name }} onLeave={() => {
        source.disconnect();
        onLeave();
      }}
        asset={(src) => (/^https?:\/\//.test(src) ? { uri: src } : src.startsWith("/") ? { uri: `${link.origin}${src}` } : null)} />
    );
  }

  const entering = busy && !api && !locked;
  const title = entering ? "Entrando a la mesa…" : recovery ? "Recuperá tu asiento" : api ? "Creá tu personaje" : "Sumate a la mesa";
  const lead = entering ? undefined
    : locked ? "La mesa tiene contraseña: te la pasa quien la abrió. Este teléfono la recuerda después."
      : api ? "Elegí un nombre y una clase, y sentate. La partida empieza cuando alguien de la mesa lo diga." : undefined;
  const ready = !api || name.trim().length > 0;
  return (
    <Entrada code={tableCode(link.gameId)} title={title} lead={error || lead}
      foot={!entering && (
        <>
          <Button large busy={busy} disabled={!ready} onPress={submit}>
            {api ? `Sentarme como ${name.trim() || "tu personaje"}` : locked ? "Entrar" : "Reintentar"}
          </Button>
          <Button variant="link" onPress={onLeave}>Volver</Button>
        </>
      )}>
      <EntradaCiro state={entering ? "Conectando" : "Narrador"} aside={<Status tone="live">En vivo</Status>} />
      {!entering && locked && !api && (
        <Field label="Contraseña de la mesa" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none"
          autoCorrect={false} returnKeyType="go" onSubmitEditing={submit} />
      )}
      {api && (
        <>
          <Field label="Tu personaje" value={name} onChangeText={setName} placeholder="Nombre" maxLength={40}
            autoCapitalize="words" autoCorrect={false} returnKeyType="done" />
          <ChoiceGroup label="Clase">
            {JOBS.map(({ id, label }, index) => (
              <ChoiceRow key={id} checked={job === id} onSelect={() => setJob(id)} letter={label[0]} title={label}
                note={jobBlurb(label)} last={index === JOBS.length - 1} />
            ))}
          </ChoiceGroup>
        </>
      )}
    </Entrada>
  );
}
