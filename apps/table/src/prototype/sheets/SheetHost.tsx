import type { ReactNode } from "react";
import type { OpenSheet, SheetRoute } from "../hooks/useSheets";
import { useTable } from "../state/context";
import { Sheet } from "../ui/Sheet";
import { Capitulos, HandoutDetail, handoutTitle } from "./Capitulos";
import { Dados } from "./Dados";
import { GiftDetail, GiftFooter, giftTitle, ItemDetail, ItemFooter, itemTitle } from "./Details";
import { Escribir } from "./Escribir";
import { Menu } from "./Menu";
import { Personaje, PersonajeHead } from "./Personaje";
import { Prototipo } from "./Prototipo";
import { Voz } from "./Voz";

type View = { label: string; head?: ReactNode; lead?: ReactNode; full?: boolean; body: ReactNode; footer?: ReactNode };

function view(route: SheetRoute, seatId: string, currentScene: number, onJump: (entryId: string) => void): View {
  switch (route.kind) {
    case "personaje": {
      const head = PersonajeHead({ seatId });
      return { label: "Personaje", ...head, full: true, body: <Personaje /> };
    }
    case "gift":
      return { label: giftTitle(seatId, route.giftId), body: <GiftDetail giftId={route.giftId} />, footer: <GiftFooter giftId={route.giftId} /> };
    case "item":
      return { label: itemTitle(seatId, route.itemId), body: <ItemDetail itemId={route.itemId} />, footer: <ItemFooter itemId={route.itemId} /> };
    case "capitulos":
      return { label: "Capítulos", full: true, body: <Capitulos currentScene={currentScene} onJump={onJump} /> };
    case "handout":
      return { label: handoutTitle(route.handoutId), body: <HandoutDetail handoutId={route.handoutId} /> };
    case "dados":
      return { label: "Tirada", body: <Dados physical={route.physical} /> };
    case "voz":
      return { label: "Voz y micrófono", body: <Voz /> };
    case "escribir":
      return { label: "Escribir", body: <Escribir /> };
    case "menu":
      return { label: "Menú", body: <Menu /> };
    case "prototipo":
      return { label: "Estados del prototipo", body: <Prototipo /> };
  }
}

export function SheetHost({ stack, currentScene, onJump }: { stack: OpenSheet[]; currentScene: number; onJump: (entryId: string) => void }) {
  const { state, back } = useTable();
  return (
    <>
      {stack.map(({ route, trigger }, index) => {
        const sheet = view(route, state.seatId, currentScene, onJump);
        return (
          <Sheet
            key={index}
            label={sheet.label}
            head={sheet.head}
            lead={sheet.lead}
            full={sheet.full}
            nested={index > 0}
            top={index === stack.length - 1}
            trigger={trigger}
            onBack={back}
            footer={sheet.footer}
          >
            {sheet.body}
          </Sheet>
        );
      })}
    </>
  );
}
