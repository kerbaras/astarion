import { actorName } from "../data/party";
import { OBJECTIVES } from "../data/story";
import { useTable } from "../state/context";
import { currentActor, isMyTurn } from "../state/table";
import { Icon } from "../../design/Icon";

/** Scene and goal (or round in a fight), opening Capítulos; the menu at the far right. Nothing else. */
export function TopBar({ sceneTitle }: { sceneTitle: string }) {
  const { state, open } = useTable();
  const goal =
    state.mode === "combate"
      ? `Ronda ${state.round} · ${isMyTurn(state) ? "te toca" : `le toca a ${actorName(currentActor(state))}`}`
      : (OBJECTIVES.find((objective) => !objective.done)?.text ?? "");
  return (
    <header className="a-topbar">
      <button type="button" className="a-topbar__text" onClick={(event) => open({ kind: "capitulos" }, event.currentTarget)} aria-label={`Capítulos. Ahora: ${sceneTitle}. ${goal}`}>
        <span className="a-topbar__title">{sceneTitle}</span>
        <span className="a-topbar__goal">{goal}</span>
      </button>
      <button type="button" className="a-iconbtn" onClick={(event) => open({ kind: "menu" }, event.currentTarget)} aria-label="Menú">
        <Icon name="more" />
      </button>
    </header>
  );
}
