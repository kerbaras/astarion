import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { SignIn } from "@clerk/react";
import { useAccount } from "../account";
import type { Account } from "../account";
import { Button, Icon, Label, ListRow, SlideAction, Tabs } from "../design/astarion";
import { HostedError } from "../sources/hosted";
import { RoomsApi, roomClosing, roomStatus } from "../sources/rooms";
import type { Room, RoomOptions } from "../sources/rooms";
import { ChoiceGroup, ChoiceRow, Entrada } from "./Entrada";

const SIZES = ["2", "3", "4"] as const;

/**
 * Sign-in on the Entrada: Clerk's form with Google, GitHub and email in place. Its pages, the provider's callback
 * included, live in the URL hash, so any page the host serves can sign in and comes back to itself, with the
 * `#seat=` or `#recovery=` fragment it was opened with read before Clerk's pages replace it.
 */
export function SignInEntry({ code, title, lead }: { code: string; title: string; lead: string }) {
  const [here] = useState(() => (location.hash.startsWith("#/") ? location.href.split("#")[0] : location.href));
  return (
    <Entrada code={code} title={title} lead={lead}>
      <SignIn routing="hash" withSignUp forceRedirectUrl={here} signUpForceRedirectUrl={here}
        appearance={{ elements: { rootBox: { marginTop: 26 } } }} />
    </Entrada>
  );
}

/** On a host with accounts nothing opens until the player signs in. */
export function RequireAccount({ children }: { children: ReactNode }) {
  const account = useAccount();
  if (!account.configured) return children;
  if (!account.loaded) return <Entrada code="Astarion" title="Entrando…" busy />;
  if (!account.signedIn) {
    return <SignInEntry code="Cuenta" title="Entrá a la mesa"
      lead="Iniciá sesión con Google, GitHub o tu mail para abrir una mesa o sumarte a la de tu grupo." />;
  }
  return children;
}

/** The home page of a host with accounts: open a table or go back to one. */
export function Home() {
  return <Rooms account={useAccount()} />;
}

function Rooms({ account }: { account: Account }) {
  const api = useMemo(() => new RoomsApi(account.token), [account]);
  const [options, setOptions] = useState<RoomOptions | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [kit, setKit] = useState("");
  const [size, setSize] = useState<(typeof SIZES)[number]>("4");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<Room | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api.options(), api.list()]).then(([offered, mine]) => {
      if (!live) return;
      setOptions(offered);
      setKit((current) => current || offered.kits[0]?.id || "");
      setRooms(mine);
    }, (cause) => live && setError(cause instanceof Error ? cause.message : "No se pudo conectar con el servidor."));
    return () => { live = false; };
  }, [api]);

  const open = async () => {
    if (busy || !kit) return;
    setBusy(true);
    setError("");
    try {
      setOpened(await api.open({ size: Number(size), kit, password }));
      setPassword("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo abrir la mesa.");
    } finally {
      setBusy(false);
    }
  };

  const close = async (room: Room) => {
    const { confirm, failure } = roomClosing(room);
    if (confirm && !window.confirm(`${confirm.title}\n\n${confirm.message}`)) return;
    setError("");
    try {
      await api.close(room);
      setRooms((list) => list.filter(({ gameId }) => gameId !== room.gameId));
    } catch (cause) {
      if (cause instanceof HostedError && cause.code === "table_started") {
        setRooms((list) => list.map((listed) => (listed.gameId === room.gameId ? { ...listed, phase: "waiting" } : listed)));
      }
      setError(cause instanceof Error ? cause.message : failure);
    }
  };

  if (opened) return <Opened room={opened} onBack={() => { setRooms((list) => [opened, ...list]); setOpened(null); }} />;

  return (
    <Entrada code="Mesas" title="Abrí una mesa" busy={!options || busy} onSubmit={() => void open()}
      lead="Elegí la historia y cuántos se sientan. Después pasás el enlace a tu grupo."
      foot={(
        <>
          <SlideAction type="submit" disabled={!options || busy || !kit}>Abrir la mesa</SlideAction>
          <Button variant="link" type="button" onClick={() => void account.signOut()}>Cerrar sesión</Button>
        </>
      )}>
      {rooms.length > 0 && (
        <section className="entrada-group" aria-label="Tus mesas">
          <Label as="h2">Tus mesas</Label>
          <div className="entrada-rows">
            {rooms.map((room, index) => {
              const meta = `${roomStatus(room)}${room.owner ? " · La abriste vos" : ""}`;
              const divider = index < rooms.length - 1;
              return room.owner ? (
                <ListRow key={room.gameId} strong divider={divider} title={room.kit.title} meta={meta}
                  trailing={(
                    <>
                      <Button variant="link" onClick={() => void close(room)}>{roomClosing(room).action}</Button>
                      <Button variant="outline" href={room.link}>Entrar</Button>
                    </>
                  )} />
              ) : (
                <ListRow key={room.gameId} strong divider={divider} href={room.link} title={room.kit.title} meta={meta}
                  trailing={<Icon name="chevron-right" size={16} />} />
              );
            })}
          </div>
        </section>
      )}
      {options && (
        <>
          <ChoiceGroup label="Historia">
            {options.kits.map(({ id, title }, index) => (
              <ChoiceRow key={id} checked={kit === id} onSelect={() => setKit(id)} letter={title.charAt(0)} title={title}
                last={index === options.kits.length - 1} />
            ))}
          </ChoiceGroup>
          <div className="entrada-fields">
            <Label>Asientos</Label>
            <Tabs label="Asientos" items={[...SIZES]} value={size} onChange={setSize} />
            <Label as="label" htmlFor="room-password">Contraseña (opcional)</Label>
            <input id="room-password" className="field" type="password" autoComplete="new-password" minLength={8} maxLength={128}
              placeholder="Sin contraseña" value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          <p className="entrada-note">Ciro narra con los modelos del servidor: {options.models.narrator}; dirige {options.models.director}.</p>
        </>
      )}
      {error && <p className="entrada-note" role="alert">{error}</p>}
    </Entrada>
  );
}

/** The table just opened: the link to send the group, and the way in. */
function Opened({ room, onBack }: { room: Room; onBack: () => void }) {
  const link = new URL(room.link, location.origin).href;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  };
  return (
    <Entrada code="Mesa abierta" title={room.kit.title}
      lead={`Pasale este enlace a tu grupo: entran con su cuenta${room.password ? " y la contraseña, que mandás aparte" : ""}.`}
      foot={(
        <>
          <SlideAction href={room.link}>Entrar a la mesa</SlideAction>
          <Button variant="link" onClick={onBack}>Volver a tus mesas</Button>
        </>
      )}>
      <div className="entrada-fields">
        <Label as="label" htmlFor="room-link">Enlace de la mesa</Label>
        <div className="room-link">
          <input id="room-link" className="field" readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
          <Button variant="outline" onClick={() => void copy()}>{copied ? "Copiado" : "Copiar"}</Button>
        </div>
      </div>
      <p className="entrada-note">{roomStatus(room)}</p>
    </Entrada>
  );
}
