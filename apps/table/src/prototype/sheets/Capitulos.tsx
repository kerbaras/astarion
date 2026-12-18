import { Check } from "lucide-react";
import { SEATS } from "../data/party";
import { CAMPAIGN, HANDOUTS, OBJECTIVES, SCENES } from "../data/story";
import { useTable } from "../state/context";
import { Disc } from "../ui/Disc";
import { Plate } from "../ui/Plate";
import { Ribbon } from "../ui/Ribbon";

export function Capitulos({ currentScene, onJump }: { currentScene: number; onJump: (entryId: string) => void }) {
  const { open } = useTable();
  return (
    <div className="capitulos">
      <p className="caption">Capítulo {CAMPAIGN.chapter} · {CAMPAIGN.title}</p>
      <p className="title">{CAMPAIGN.chapterTitle}</p>

      <ol className="timeline">
        {SCENES.map((scene) => {
          const current = scene.number === currentScene;
          return (
            <li key={scene.number} className={`timeline-row${current ? " is-current" : ""}`} aria-current={current ? "step" : undefined}>
              <span className="timeline-mark">{current ? <Ribbon height={24} /> : <span className="timeline-dot" />}</span>
              {scene.entryId ? (
                <button type="button" className="timeline-body" onClick={() => onJump(scene.entryId ?? "")}>
                  <span className="heading">{scene.number}. {scene.title}</span>
                  <span className="body muted">{scene.outcome}</span>
                </button>
              ) : (
                <span className="timeline-body">
                  <span className="heading">{scene.number}. {scene.title}</span>
                  <span className="body muted">{scene.outcome}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>

      <section className="section">
        <h3 className="heading">Lo que buscan</h3>
        <ul className="rows objectives">
          {OBJECTIVES.map((objective) => (
            <li key={objective.text} className={`objective${objective.done ? " is-done" : ""}`}>
              {objective.done ? <Check size={20} strokeLinecap="square" aria-label="Hecho" /> : <span className="objective-box" aria-label="Pendiente" />}
              <span className="body">{objective.text}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h3 className="heading">Mapas e imágenes</h3>
        <ul className="handouts">
          {HANDOUTS.map((handout) => (
            <li key={handout.id}>
              <button type="button" className="handout" onClick={() => open({ kind: "handout", handoutId: handout.id })}>
                <Plate id={handout.plate} />
                <span className="label">{handout.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h3 className="heading">En la mesa</h3>
        <ul className="party">
          {SEATS.map((player) => (
            <li key={player.id} className="party-row">
              <Disc seatId={player.id} size={36} />
              <span className="label">{player.name}</span>
              <span className="caption">{player.job} · nivel {player.level}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function HandoutDetail({ handoutId }: { handoutId: string }) {
  const handout = HANDOUTS.find((candidate) => candidate.id === handoutId);
  if (!handout) return null;
  return (
    <div className="detail">
      <Plate id={handout.plate} className="detail-plate is-large" />
      <p className="body">{handout.caption}</p>
    </div>
  );
}

export const handoutTitle = (handoutId: string) => HANDOUTS.find((handout) => handout.id === handoutId)?.title ?? "Imagen";
