import { useEffect, useState } from "react";
import { CHARACTERS } from "./data/characters";
import { Entrada } from "./screens/Entrada";
import { Guia } from "./screens/Guia";
import { Mesa } from "./screens/Mesa";

type Route = { screen: "entrada" } | { screen: "mesa"; seatId: string } | { screen: "guia" };

function parse(hash: string): Route {
  const [, screen, seatId] = hash.split("/");
  if (screen === "guia") return { screen: "guia" };
  if (screen === "mesa" && seatId && CHARACTERS[seatId]) return { screen: "mesa", seatId };
  return { screen: "entrada" };
}

/** Hash routes keep the prototype a single static page: #/, #/mesa/<seat>, #/guia. */
export function Prototype() {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parse(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => window.scrollTo(0, 0), [route.screen]);

  if (route.screen === "guia") return <Guia />;
  if (route.screen === "mesa") return <Mesa key={route.seatId} seatId={route.seatId} />;
  return <Entrada onSit={(seatId) => (location.hash = `#/mesa/${seatId}`)} />;
}
