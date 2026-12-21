import { useEffect, useMemo, useState } from "react";
import { Pressable, Share, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { RoomsApi, roomStatus } from "@astarion/table/sources/rooms";
import type { Room, RoomOptions } from "@astarion/table/sources/rooms";
import { useAccount } from "../account/account";
import type { Account } from "../account/account";
import { hostOrigin } from "../account/config";
import { SignInEntry } from "../account/SignInEntry";
import { ChoiceGroup, ChoiceRow, Entrada } from "../design/Entrada";
import { Button, Field, Label } from "../design/ui";
import { color, radius, space, type } from "../design/tokens";

const SIZES = [2, 3, 4] as const;
const leave = () => (router.canGoBack() ? router.back() : router.replace("/"));
const enter = (link: string) => router.push({ pathname: "/mesa", params: { link } });

/** Abrir: a signed-in player opens a table on the host, or goes back to one they opened or sit at. */
export default function Abrir() {
  const account = useAccount();
  if (!hostOrigin || !account.configured) {
    return <Entrada code="Mesas" title="Sin servidor" lead="Esta versión de la app no tiene un servidor para abrir mesas."
      foot={<Button large onPress={leave}>Volver</Button>} />;
  }
  if (!account.loaded) return <Entrada code="Mesas" title="Entrando…" />;
  if (!account.signedIn) {
    return <SignInEntry code="Mesas" title="Abrí tu mesa" lead="Iniciá sesión con tu mail para abrir una mesa o volver a las tuyas."
      onBack={leave} />;
  }
  return <Rooms account={account} origin={hostOrigin} />;
}

function Rooms({ account, origin }: { account: Account; origin: string }) {
  const api = useMemo(() => new RoomsApi(account.token, (path, init) => fetch(`${origin}${path}`, init)), [account, origin]);
  const [options, setOptions] = useState<RoomOptions | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [kit, setKit] = useState("");
  const [size, setSize] = useState<number>(4);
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
    }, (cause) => live && setError(cause instanceof Error ? cause.message : "No pudimos llegar al servidor."));
    return () => { live = false; };
  }, [api]);

  const open = async () => {
    setBusy(true);
    setError("");
    try {
      setOpened(await api.open({ size, kit, password }));
      setPassword("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo abrir la mesa.");
    } finally {
      setBusy(false);
    }
  };

  const close = async (room: Room) => {
    setError("");
    try {
      await api.close(room.gameId);
      setRooms((list) => list.filter(({ gameId }) => gameId !== room.gameId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo cerrar la mesa.");
    }
  };

  if (opened) {
    const link = `${origin}${opened.link}`;
    return (
      <Entrada code="Mesa abierta" title={opened.kit.title}
        lead={`Pasale este enlace a tu grupo: entran con su cuenta${opened.password ? " y la contraseña, que mandás aparte" : ""}.`}
        foot={(
          <>
            <Button large onPress={() => enter(link)}>Entrar a la mesa</Button>
            <Button variant="link" onPress={() => { setRooms((list) => [opened, ...list]); setOpened(null); }}>Volver a tus mesas</Button>
          </>
        )}>
        <View style={styles.link}>
          <Text style={[type.meta, { color: color.inkSoft, flex: 1 }]} selectable numberOfLines={2}>{link}</Text>
          <Button variant="outline" onPress={() => void Share.share({ message: link })}>Compartir</Button>
        </View>
        <Label>{roomStatus(opened)}</Label>
      </Entrada>
    );
  }

  const weak = password.length > 0 && password.length < 8;
  return (
    <Entrada code="Mesas" title="Abrí una mesa"
      lead={error || "Elegí la historia y cuántos se sientan. Después pasás el enlace a tu grupo."}
      foot={(
        <>
          <Button large busy={busy} disabled={!options || !kit || weak} onPress={() => void open()}>Abrir la mesa</Button>
          <Button variant="link" onPress={() => void account.signOut()}>Cerrar sesión</Button>
        </>
      )}>
      {rooms.length > 0 && (
        <View style={{ gap: space[2] }}>
          <Label>Tus mesas</Label>
          {rooms.map((room, index) => (
            <View key={room.gameId} style={[styles.room, index < rooms.length - 1 && styles.divider]}>
              <Pressable accessibilityRole="link" onPress={() => enter(`${origin}${room.link}`)}
                style={({ pressed }) => [styles.row, pressed && { opacity: 0.8 }]}>
                <Text style={[type.rowTitleStrong, { color: color.ink }]}>{room.kit.title}</Text>
                <Text style={[type.meta, { color: color.ink2 }]}>{`${roomStatus(room)}${room.owner ? " · La abriste vos" : ""}`}</Text>
              </Pressable>
              {room.owner && room.phase === "lobby" && (
                <Button variant="link" accessibilityLabel={`Cerrar ${room.kit.title}`} onPress={() => void close(room)}>Cerrar</Button>
              )}
            </View>
          ))}
        </View>
      )}
      {options && (
        <>
          <ChoiceGroup label="Historia">
            {options.kits.map(({ id, title }, index) => (
              <ChoiceRow key={id} checked={kit === id} onSelect={() => setKit(id)} letter={title[0]} title={title}
                last={index === options.kits.length - 1} />
            ))}
          </ChoiceGroup>
          <View style={{ gap: space[2] }}>
            <Label>Asientos</Label>
            <View style={styles.sizes} accessibilityRole="radiogroup">
              {SIZES.map((count) => (
                <Pressable key={count} accessibilityRole="radio" accessibilityState={{ checked: size === count }} onPress={() => setSize(count)}
                  style={[styles.size, size === count && styles.sizeOn]}>
                  <Text style={[type.action, { color: size === count ? color.onInk : color.ink }]}>{count}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <Field label="Contraseña (opcional)" value={password} onChangeText={setPassword} placeholder="Sin contraseña"
            secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={128} />
          <Text style={[type.meta, { color: weak ? color.danger : color.ink2 }]}>
            {weak ? "La contraseña necesita al menos 8 caracteres."
              : `Ciro narra con los modelos del servidor: ${options.models.narrator}; dirige ${options.models.director}.`}
          </Text>
        </>
      )}
    </Entrada>
  );
}

const styles = StyleSheet.create({
  link: { flexDirection: "row", alignItems: "center", gap: space[3], padding: space[4], borderRadius: radius.sm, backgroundColor: color.surface },
  room: { flexDirection: "row", alignItems: "center", gap: space[3] },
  row: { flex: 1, minHeight: 58, justifyContent: "center", gap: 2 },
  divider: { borderBottomWidth: 1, borderBottomColor: color.rule },
  sizes: { flexDirection: "row", gap: space[2] },
  size: { minWidth: 56, height: 40, borderRadius: radius.full, borderWidth: 1, borderColor: color.edge, alignItems: "center", justifyContent: "center" },
  sizeOn: { backgroundColor: color.ink, borderColor: color.ink },
});
