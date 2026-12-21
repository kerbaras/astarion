import { useMemo, useState } from "react";
import { router } from "expo-router";
import recording from "@astarion/table/recordings/puerta-del-musgo.json";
import type { TableEvent } from "@astarion/table/protocol";
import type { Recording } from "@astarion/table/sources/recording";
import { ReplaySource } from "@astarion/table/sources/replay";
import { jobBlurb } from "@astarion/table/seats";
import { ChoiceGroup, ChoiceRow, Entrada, EntradaCiro } from "../design/Entrada";
import { Button, Status } from "../design/ui";
import { TableScreen } from "../table/TableScreen";

const game = recording as Recording;
/** The recording's handouts, bundled with the app since there is no host to serve them. */
const HANDOUTS: Record<string, number> = {
  "/handouts/mapa-encrucijada.webp": require("@astarion/table/handouts/mapa-encrucijada.webp"),
  "/handouts/puerta-del-musgo.webp": require("@astarion/table/handouts/puerta-del-musgo.webp"),
  "/handouts/reina-druida.webp": require("@astarion/table/handouts/reina-druida.webp"),
};
const seats = game.events.map(({ event }) => event).find((event): event is Extract<TableEvent, { kind: "seats" }> => event.kind === "seats")?.seats ?? [];

/** A real recorded game replayed on the phone: pick a hero and play along with a practice Ciro. */
export default function Grabada() {
  const [hero, setHero] = useState(seats[0]?.id ?? "");
  const [playing, setPlaying] = useState(false);
  const source = useMemo(() => (playing ? new ReplaySource(game) : null), [playing]);
  const seat = seats.find((entry) => entry.id === hero);
  if (source && seat) {
    return <TableScreen source={source} seat={seat} asset={(src) => HANDOUTS[src] ?? null} onLeave={() => setPlaying(false)} />;
  }
  return (
    <Entrada code="Partida grabada" title={game.title} lead="Una partida real, repetida en tu teléfono. Elegí a quién jugar; Ciro te pide tiradas de práctica."
      foot={
        <>
          <Button large disabled={!seat} onPress={() => setPlaying(true)}>{`Jugar como ${seat?.name ?? "…"}`}</Button>
          <Button variant="link" onPress={() => router.back()}>Volver</Button>
        </>
      }>
      <EntradaCiro state="Narrador" aside={<Status tone="narrator">Grabada</Status>} />
      <ChoiceGroup label="Personaje">
        {seats.map((entry, index) => (
          <ChoiceRow key={entry.id} checked={hero === entry.id} onSelect={() => setHero(entry.id)} letter={entry.name[0]}
            title={entry.name} note={`${entry.job} · ${jobBlurb(entry.job)}`} last={index === seats.length - 1} />
        ))}
      </ChoiceGroup>
    </Entrada>
  );
}
