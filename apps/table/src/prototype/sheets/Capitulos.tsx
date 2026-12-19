import { SEATS } from "../data/party";
import { CAMPAIGN, HANDOUTS, OBJECTIVES, SCENES } from "../data/story";
import { useTable } from "../state/context";
import { Disc } from "../ui/Disc";
import { Engraving } from "../ui/Engraving";
import { Icon } from "../../design/Icon";
import { Ribbon } from "../../design/Ribbon";

export function Capitulos({ currentScene, onJump }: { currentScene: number; onJump: (entryId: string) => void }) {
  const { open } = useTable();
  return (
    <div className="capitulos">
      <p className="a-label">
        Capítulo {CAMPAIGN.chapter} · {CAMPAIGN.title}
      </p>
      <p className="a-title">{CAMPAIGN.chapterTitle}</p>

      <ol className="timeline">
        {SCENES.map((scene) => {
          const current = scene.number === currentScene;
          const text = (
            <span className="a-row__text">
              <span className="a-row__title">
                {scene.number}. {scene.title}
              </span>
              <span className="a-row__note">{current ? "Ahora" : scene.outcome}</span>
            </span>
          );
          return (
            <li key={scene.number} className={`a-row timeline-row${current ? " is-current" : ""}`} aria-current={current ? "step" : undefined}>
              {current ? <Ribbon size="short" className="timeline-ribbon" /> : null}
              {scene.entryId ? (
                <button type="button" className="row-button" onClick={() => onJump(scene.entryId ?? "")}>
                  {text}
                </button>
              ) : (
                text
              )}
            </li>
          );
        })}
      </ol>

      <h3 className="a-section">Lo que buscan</h3>
      <ul>
        {OBJECTIVES.map((objective) => (
          <li key={objective.text} className="a-row a-row--compact">
            {objective.done ? <Icon name="check" /> : <span className="objective-box" />}
            <span className="a-row__text">
              {objective.text}
              <span className="visually-hidden">{objective.done ? ", hecho" : ", pendiente"}</span>
            </span>
          </li>
        ))}
      </ul>

      <h3 className="a-section">Mapas e imágenes</h3>
      <ul className="handouts">
        {HANDOUTS.map((handout) => (
          <li key={handout.id}>
            <button type="button" className="handout" onClick={(event) => open({ kind: "handout", handoutId: handout.id }, event.currentTarget)}>
              <Engraving id={handout.art} />
              <span className="a-label">{handout.title}</span>
            </button>
          </li>
        ))}
      </ul>

      <h3 className="a-section">En la mesa</h3>
      <ul>
        {SEATS.map((player) => (
          <li key={player.id} className="a-row a-row--compact">
            <Disc id={player.id} />
            <span className="a-row__text">
              <span className="a-row__title">{player.name}</span>
              <span className="a-row__note">
                {player.job} · nivel {player.level}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HandoutDetail({ handoutId }: { handoutId: string }) {
  const handout = HANDOUTS.find((candidate) => candidate.id === handoutId);
  if (!handout) return null;
  return (
    <div className="detail">
      <Engraving id={handout.art} />
      <p className="t-body">{handout.caption}</p>
    </div>
  );
}

export const handoutTitle = (handoutId: string) => HANDOUTS.find((handout) => handout.id === handoutId)?.title ?? "Imagen";
