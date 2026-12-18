import { Undo2 } from "lucide-react";
import { CHARACTERS } from "../data/characters";
import { actorName, seat } from "../data/party";
import type { Entry } from "../data/types";
import { useTable } from "../state/context";
import { rollSucceeds, visibleParagraphs } from "../state/table";
import { D20 } from "../ui/Glyphs";
import { Plate } from "../ui/Plate";
import { Ribbon } from "../ui/Ribbon";
import type { CSSProperties } from "react";

export function SceneBreak({ entry, current }: { entry: Entry & { kind: "scene" }; current: boolean }) {
  return (
    <section id={`entry-${entry.id}`} className="scene-break" aria-label={`Escena ${entry.scene}: ${entry.title}`}>
      {entry.plate ? <Plate id={entry.plate} className="scene-plate" /> : null}
      <div className="scene-heading">
        {current ? <Ribbon className="scene-ribbon" height={32} /> : null}
        <h2 className="scene-title">{entry.title}</h2>
        <p className="caption">
          Escena {entry.scene} · {entry.ago}
          {current ? " · en curso" : ""}
        </p>
      </div>
    </section>
  );
}

export function Narration({ entry }: { entry: Entry & { kind: "narration" } }) {
  const { state } = useTable();
  const paragraphs = visibleParagraphs(state, entry);
  const reading = state.speaking?.entryId === entry.id ? state.speaking.paragraph : -1;
  return (
    <div className="narration">
      {paragraphs.map((paragraph, index) => (
        <p
          key={index}
          className={`story${paragraph.speaker ? " is-speech" : ""}${index === reading ? " is-reading" : ""}`}
          aria-current={index === reading ? "true" : undefined}
        >
          {paragraph.speaker ? <span className="speaker">{paragraph.speaker}</span> : null}
          {paragraph.speaker ? <q>{paragraph.text}</q> : paragraph.text}
        </p>
      ))}
    </div>
  );
}

export function PlayerLine({ entry }: { entry: Entry & { kind: "player" } }) {
  const { state, dispatch } = useTable();
  const player = seat(entry.seatId);
  const mine = entry.seatId === state.seatId;
  return (
    <figure className="player-line" style={{ "--hue": player?.hue } as CSSProperties}>
      <figcaption className="label player-name">
        {player?.name}
        {mine ? <span className="caption"> · vos</span> : null}
        {entry.callout ? <span className="tag">Aviso rápido</span> : null}
      </figcaption>
      <blockquote className="body">{entry.text}</blockquote>
      {state.undo === entry.id ? (
        <button type="button" className="tertiary undo" onClick={() => dispatch({ type: "undo" })}>
          <Undo2 size={18} strokeLinecap="square" aria-hidden /> Deshacer
        </button>
      ) : null}
    </figure>
  );
}

export function RollLedger({ entry }: { entry: Entry & { kind: "roll" } }) {
  const total = entry.die + entry.bonus;
  const success = entry.dc === undefined ? undefined : rollSucceeds(entry.die, entry.bonus, entry.dc);
  const sign = entry.bonus >= 0 ? "+" : "−";
  return (
    <div className="roll-ledger" role="group" aria-label={`Tirada de ${actorName(entry.seatId)}`}>
      <D20 size={20} className="roll-glyph" />
      <span className="label">
        {actorName(entry.seatId)} · {entry.label}
      </span>
      <span className="numeral ledger-math">
        {entry.physical ? "dado físico " : "d20 "}
        {entry.die} {sign} {Math.abs(entry.bonus)} = {total}
        {entry.dc !== undefined ? ` vs CD ${entry.dc}` : ""}
      </span>
      {success !== undefined ? <span className={`result ${success ? "is-success" : "is-failure"}`}>{success ? "Éxito" : "Falla"}</span> : null}
    </div>
  );
}

export function RequestCard({ entry }: { entry: Entry & { kind: "request" } }) {
  const { state, open } = useTable();
  if (entry.resolved) return null;
  const mine = entry.seatId === state.seatId;
  const name = CHARACTERS[entry.seatId] ? seat(entry.seatId)?.name : entry.seatId;
  return (
    <div className="request-card">
      <D20 size={28} className="request-glyph" />
      <div>
        <p className="heading">{mine ? `Ciro te pide ${entry.label}` : `Ciro le pide ${entry.label} a ${name}`}</p>
        <p className="caption">
          CD {entry.dc} · sumás {entry.bonus >= 0 ? "+" : "−"}
          {Math.abs(entry.bonus)}
        </p>
      </div>
      {mine ? (
        <button type="button" className="secondary small" onClick={() => open({ kind: "dados" })}>
          Tirar
        </button>
      ) : null}
    </div>
  );
}

export function OocNote({ entry }: { entry: Entry & { kind: "ooc" } }) {
  return <p className="ooc">{entry.text}</p>;
}
