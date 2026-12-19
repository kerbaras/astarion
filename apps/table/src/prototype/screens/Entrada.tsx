import { useState } from "react";
import { SEATS } from "../data/party";
import { CAMPAIGN } from "../data/story";
import { Disc } from "../ui/Disc";
import { Wordmark } from "../../design/Wordmark";

const PLAYABLE = new Set(["brenna", "ilse"]);

export function Entrada({ onSit }: { onSit: (seatId: string) => void }) {
  const [chosen, setChosen] = useState("brenna");
  return (
    <main className="a-root entrada">
      <div className="entrada-body">
        <Wordmark height={48} />
        <p className="a-label entrada-chapter">
          Capítulo {CAMPAIGN.chapter} · {CAMPAIGN.chapterTitle}
        </p>
        <h1 className="a-display">{CAMPAIGN.title}</h1>
        <p className="a-note">Prototipo: la voz y la mesa están simuladas.</p>
        <fieldset className="seat-picker">
          <legend className="a-section">Elegí tu personaje</legend>
          {SEATS.map((player) => {
            const available = PLAYABLE.has(player.id) && !player.taken;
            return (
              <label key={player.id} className={`a-row seat-row${available ? "" : " is-taken"}`}>
                <input type="radio" name="seat" value={player.id} checked={chosen === player.id} disabled={!available} onChange={() => setChosen(player.id)} />
                <Disc id={player.id} />
                <span className="a-row__text">
                  <span className="a-row__title">{player.name}</span>
                  <span className="a-row__note">
                    {player.job} · nivel {player.level}
                    {player.taken ? " · ya está en la mesa" : ""}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      </div>
      <div className="entrada-foot">
        <button type="button" className="a-btn a-btn--primary a-btn--block" onClick={() => onSit(chosen)}>
          Sentarme
        </button>
        <a className="a-btn a-btn--tertiary a-btn--block" href="#/guia">
          Guía de diseño
        </a>
      </div>
    </main>
  );
}
