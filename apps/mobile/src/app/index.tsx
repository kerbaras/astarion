import { useState } from "react";
import { router } from "expo-router";
import { Entrada, EntradaCiro } from "../design/Entrada";
import { Button, Field } from "../design/ui";
import { parseTableLink } from "../table/link";
import { useAccount } from "../account/account";
import { hostOrigin } from "../account/config";

/** Inicio: paste the link the host shared, or try a recorded game. */
export default function Inicio() {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const account = useAccount();
  const open = () => {
    if (!parseTableLink(text)) {
      setError("Ese enlace no es de una mesa. Pegá el que te pasó quien abrió la partida.");
      return;
    }
    setError("");
    router.push({ pathname: "/mesa", params: { link: text.trim() } });
  };
  return (
    <Entrada code="Mesa" title="Sumate a la mesa"
      lead={error || "Pegá el enlace que te pasó quien abrió la partida. Ciro narra; vos decidís qué hace tu personaje."}
      foot={
        <>
          <Button large disabled={!text.trim()} onPress={open}>Entrar a la mesa</Button>
          {account.configured && hostOrigin && (
            <Button variant="outline" onPress={() => router.push("/abrir")}>Abrir una mesa</Button>
          )}
          <Button variant="link" onPress={() => router.push("/grabada")}>Probar una partida grabada ›</Button>
        </>
      }>
      <EntradaCiro state="Narrador" />
      <Field label="Enlace de la mesa" value={text} onChangeText={setText} placeholder="https://…/p/…" autoCapitalize="none"
        autoCorrect={false} keyboardType="url" returnKeyType="go" onSubmitEditing={open} />
    </Entrada>
  );
}
