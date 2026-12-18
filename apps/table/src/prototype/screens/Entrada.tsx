import { type CSSProperties, useState } from "react";
import { SEATS } from "../data/party";
import { CAMPAIGN } from "../data/story";
import { Disc } from "../ui/Disc";
import { Wordmark } from "../ui/Wordmark";

const PLAYABLE = new Set(["brenna", "ilse"]);

export function Entrada({ onSit }: { onSit: (seatId: string) => void }) {
  const [chosen, setChosen] = useState("brenna");
  return (
    <main className="entrada">
      <div className="proto-band">
        <span className="caption">Prototipo · voz y mesa simuladas</span>
        <a className="tertiary proto-band-button" href="#/guia">
          Guía
        </a>
      </div>
      <div className="entrada-body">
        <Wordmark />
        <p className="caption entrada-chapter">Capítulo {CAMPAIGN.chapter} · {CAMPAIGN.chapterTitle}</p>
        <h1 className="display">{CAMPAIGN.title}</h1>
        <fieldset className="seat-picker">
          <legend className="heading">Elegí tu personaje</legend>
          {SEATS.map((player) => {
            const available = PLAYABLE.has(player.id) && !player.taken;
            return (
              <label key={player.id} className={`seat-row${chosen === player.id ? " is-checked" : ""}${available ? "" : " is-taken"}`} style={{ "--hue": player.hue } as CSSProperties}>
                <input type="radio" name="seat" value={player.id} checked={chosen === player.id} disabled={!available} onChange={() => setChosen(player.id)} />
                <Disc seatId={player.id} size={48} />
                <span className="seat-text">
                  <span className="heading">{player.name}</span>
                  <span className="caption">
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
        <button type="button" className="primary wide" onClick={() => onSit(chosen)}>
          Sentarme
        </button>
      </div>
    </main>
  );
}
