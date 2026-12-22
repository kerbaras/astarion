import { useCallback, useEffect, useState } from "react";
import { router, useFocusEffect } from "expo-router";
import { RoomsApi } from "@astarion/table/sources/rooms";
import type { Room } from "@astarion/table/sources/rooms";
import { Entrada, EntradaCiro } from "../design/Entrada";
import { Button, Field } from "../design/ui";
import { parseTableLink } from "../table/link";
import { lastTable } from "../table/last-table";
import { enterTable, RoomList } from "../table/RoomList";
import { useAccount } from "../account/account";
import { hostOrigin } from "../account/config";

/** Reopening the app goes back to the table it was at, once per launch: leaving the table lands here. */
let resumed = false;

/** Inicio: the account's tables, the link the host shared, or a recorded game. */
export default function Inicio() {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [rooms, setRooms] = useState<Room[]>([]);
  const { configured, signedIn, token, signOut } = useAccount();

  useEffect(() => {
    if (resumed) return;
    resumed = true;
    void lastTable.read().then((link) => link && enterTable(link));
  }, []);

  useFocusEffect(useCallback(() => {
    if (!signedIn || !hostOrigin) return;
    const origin = hostOrigin;
    let live = true;
    new RoomsApi(token, (path, init) => fetch(`${origin}${path}`, init)).list()
      .then((mine) => live && setRooms(mine), () => undefined);
    return () => { live = false; };
  }, [signedIn, token]));

  const open = () => {
    if (!parseTableLink(text)) {
      setError("Ese enlace no es de una mesa. Pegá el que te pasó quien abrió la partida.");
      return;
    }
    setError("");
    enterTable(text.trim());
  };
  return (
    <Entrada code="Mesa" title="Sumate a la mesa"
      lead={error || "Pegá el enlace que te pasó quien abrió la partida. Ciro narra; vos decidís qué hace tu personaje."}
      foot={
        <>
          <Button large disabled={!text.trim()} onPress={open}>Entrar a la mesa</Button>
          {configured && hostOrigin && (
            <Button variant="outline" onPress={() => router.push("/abrir")}>Abrir una mesa</Button>
          )}
          <Button variant="link" onPress={() => router.push("/grabada")}>Probar una partida grabada ›</Button>
          {signedIn && <Button variant="link" onPress={() => void signOut()}>Cerrar sesión</Button>}
        </>
      }>
      <EntradaCiro state="Narrador" />
      {hostOrigin && <RoomList rooms={rooms} origin={hostOrigin} />}
      <Field label="Enlace de la mesa" value={text} onChangeText={setText} placeholder="https://…/p/…" autoCapitalize="none"
        autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={open} />
    </Entrada>
  );
}
