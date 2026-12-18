import type { ReactNode } from "react";
import type { SheetRoute } from "../hooks/useSheets";
import { useTable } from "../state/context";
import { Sheet } from "../ui/Sheet";
import { Capitulos, HandoutDetail, handoutTitle } from "./Capitulos";
import { Dados } from "./Dados";
import { GiftDetail, GiftFooter, giftTitle, ItemDetail, ItemFooter, itemTitle, StatDetail, StatFooter, statTitle } from "./Details";
import { Escribir } from "./Escribir";
import { Mas } from "./Mas";
import { Personaje } from "./Personaje";
import { Prototipo } from "./Prototipo";
import { Voz } from "./Voz";

type View = { label: string; title?: ReactNode; full?: boolean; body: ReactNode; footer?: ReactNode };

function view(route: SheetRoute, seatId: string, currentScene: number, onJump: (entryId: string) => void): View {
  switch (route.kind) {
    case "personaje":
      return { label: "Personaje", full: true, body: <Personaje initialTab={route.tab} /> };
    case "stat":
      return { label: statTitle(route.stat), title: statTitle(route.stat), body: <StatDetail stat={route.stat} />, footer: <StatFooter stat={route.stat} /> };
    case "gift":
      return { label: giftTitle(seatId, route.giftId), title: giftTitle(seatId, route.giftId), body: <GiftDetail giftId={route.giftId} />, footer: <GiftFooter giftId={route.giftId} /> };
    case "item":
      return { label: itemTitle(seatId, route.itemId), title: itemTitle(seatId, route.itemId), body: <ItemDetail itemId={route.itemId} />, footer: <ItemFooter itemId={route.itemId} /> };
    case "capitulos":
      return { label: "Capítulos", full: true, body: <Capitulos currentScene={currentScene} onJump={onJump} /> };
    case "handout":
      return { label: handoutTitle(route.handoutId), title: handoutTitle(route.handoutId), body: <HandoutDetail handoutId={route.handoutId} /> };
    case "dados":
      return { label: "Tirada", title: "Tirada", body: <Dados /> };
    case "voz":
      return { label: "Voz y micrófono", title: "Voz y micrófono", body: <Voz /> };
    case "escribir":
      return { label: "Escribir", title: "Escribir", body: <Escribir /> };
    case "mas":
      return { label: "Llamada", title: "Llamada", body: <Mas /> };
    case "prototipo":
      return { label: "Estados del prototipo", title: "Estados del prototipo", body: <Prototipo /> };
  }
}

export function SheetHost({ stack, currentScene, onJump }: { stack: SheetRoute[]; currentScene: number; onJump: (entryId: string) => void }) {
  const { state, back } = useTable();
  return (
    <>
      {stack.map((route, index) => {
        const sheet = view(route, state.seatId, currentScene, onJump);
        return (
          <Sheet key={index} label={sheet.label} title={sheet.title} full={sheet.full} nested={index > 0} top={index === stack.length - 1} onBack={back} footer={sheet.footer}>
            {sheet.body}
          </Sheet>
        );
      })}
    </>
  );
}
