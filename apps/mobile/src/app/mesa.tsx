import { router, useLocalSearchParams } from "expo-router";
import { Entrada } from "../design/Entrada";
import { Button } from "../design/ui";
import { HostedEntry } from "../table/HostedEntry";
import { parseTableLink } from "../table/link";

const leave = () => (router.canGoBack() ? router.back() : router.replace("/"));

/** A hosted table, opened from a pasted link or an `astarion://mesa?link=` deep link. */
export default function Mesa() {
  const { link } = useLocalSearchParams<{ link?: string }>();
  const table = link ? parseTableLink(link) : null;
  if (!table) {
    return (
      <Entrada code="Mesa" title="No encontramos la mesa" lead="Ese enlace no es de una partida de Astarion."
        foot={<Button large onPress={leave}>Volver</Button>} />
    );
  }
  return <HostedEntry key={link} link={table} onLeave={leave} />;
}
