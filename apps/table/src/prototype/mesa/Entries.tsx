import { useEffect, useState } from "react";
import { actorName, seat } from "../data/party";
import { RECAP } from "../data/story";
import type { Entry } from "../data/types";
import { readingTime } from "../hooks/useSimulation";
import { useTable } from "../state/context";
import { rollOutcome, visibleParagraphs } from "../state/table";
import { Icon } from "../../design/Icon";
import { Plate } from "../ui/Plate";
import { Ribbon } from "../../design/Ribbon";

/** A modifier as the table says it: «+ 2», «− 1». */
export const spaced = (value: number) => `${value < 0 ? "−" : "+"} ${Math.abs(value)}`;

export function Recap() {
  return (
    <section className="recap" aria-label="Antes, en la mesa">
      <h2 className="a-section">Antes, en la mesa</h2>
      <ul>
        {RECAP.map((line) => (
          <li key={line} className="t-body">
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SceneBreak({ entry, ribbon }: { entry: Entry & { kind: "scene" }; ribbon: boolean }) {
  return (
    <section id={`entry-${entry.id}`} className={`a-scene${entry.plate ? "" : " a-scene--plain"}`} aria-label={`Escena ${entry.scene}: ${entry.title}${ribbon ? ", en curso" : ""}`}>
      {entry.plate ? <Plate id={entry.plate} /> : null}
      {ribbon ? <Ribbon size="long" /> : null}
      <p className="a-scene__label">
        Escena {entry.scene} · {entry.ago}
      </p>
      <h2 className="a-scene__title">{entry.title}</h2>
    </section>
  );
}

const sentences = (text: string) => text.match(/[^.!?…]+[.!?…]+[»”"]?\s*|[^.!?…]+$/g) ?? [text];

/** Which sentence Ciro is on, paced like the paragraph itself. Holds still while he is paused. */
function useSpokenSentence(parts: string[], running: boolean, speed: number) {
  const [index, setIndex] = useState(0);
  const total = parts.join("").length;
  const part = parts[index] ?? "";
  useEffect(() => {
    if (!running || index >= parts.length - 1) return;
    const timer = window.setTimeout(() => setIndex(index + 1), (readingTime(parts.join(""), speed) * part.length) / total);
    return () => window.clearTimeout(timer);
  }, [running, index, parts, part, total, speed]);
  return index;
}

function Paragraph({ text, speaker, speaking }: { text: string; speaker?: string; speaking: boolean }) {
  const { state } = useTable();
  const [parts] = useState(() => sentences(text));
  const now = useSpokenSentence(parts, speaking && state.narration === "speaking", state.speed);
  const spoken = speaking ? parts.map((part, index) => (index === now ? <span key={index} className="a-narration__now">{part}</span> : part)) : text;
  return (
    <p className={`a-narration${speaking ? " a-narration--speaking" : ""}`} aria-current={speaking ? "true" : undefined}>
      {speaker ? (
        <>
          <span className="a-narration__spoken">—{spoken}</span> —dice {speaker}.
        </>
      ) : (
        spoken
      )}
    </p>
  );
}

export function Narration({ entry }: { entry: Entry & { kind: "narration" } }) {
  const { state } = useTable();
  const reading = state.speaking?.entryId === entry.id ? state.speaking.paragraph : -1;
  return (
    <>
      {visibleParagraphs(state, entry).map((paragraph, index) => (
        <Paragraph key={index} text={paragraph.text} speaker={paragraph.speaker} speaking={index === reading} />
      ))}
    </>
  );
}

export function PlayerLine({ entry }: { entry: Entry & { kind: "player" } }) {
  const { state } = useTable();
  const sending = state.sending === entry.id;
  return (
    <div className={`a-line a-seat-${seat(entry.seatId)?.seat ?? 1}${sending ? " a-line--sending" : ""}`}>
      <p className="a-line__who">
        {actorName(entry.seatId)}
        {entry.seatId === state.seatId ? " · vos" : ""}
        {entry.callout ? (
          <>
            {" · "}
            <Icon name="hand" size="sm" />
            aviso rápido
          </>
        ) : null}
        {sending ? " · enviando…" : ""}
      </p>
      <p className="a-line__text">{entry.text}</p>
    </div>
  );
}

/** Someone else holding the floor, shown where their line will land. */
export function LiveLine({ seatId }: { seatId: string }) {
  return (
    <div className={`a-line a-line--sending a-seat-${seat(seatId)?.seat ?? 1}`} role="status">
      <p className="a-line__who">{actorName(seatId)} · está hablando…</p>
      <p className="a-line__text" aria-hidden>
        …
      </p>
    </div>
  );
}

export function RollLedger({ entry }: { entry: Entry & { kind: "roll" } }) {
  const total = entry.die + entry.bonus;
  const outcome = rollOutcome(entry.die, entry.bonus, entry.dc, entry.label);
  return (
    <div className={`a-roll${outcome === "Crítico" ? " a-roll--critical" : ""}`} role="group" aria-label={`Tirada de ${actorName(entry.seatId)}`}>
      <Icon name="d20" size="sm" />
      <div className="a-roll__what">
        {actorName(entry.seatId)} · {entry.label}
        <span className="a-roll__maths">
          {entry.physical ? "dado físico" : "d20"} {entry.die} {spaced(entry.bonus)}
          {entry.dc !== undefined ? ` · necesitás ${entry.dc}` : ""}
        </span>
      </div>
      <span className="a-roll__total">{total}</span>
      {outcome ? <span className="a-roll__outcome">{outcome}</span> : null}
    </div>
  );
}

export function RollRequest({ entry }: { entry: Entry & { kind: "request" } }) {
  const { state, open } = useTable();
  if (entry.resolved) return null;
  const mine = entry.seatId === state.seatId;
  return (
    <div className="a-request">
      <p className="a-request__head">
        <Icon name="d20" />
        {mine ? entry.command : `${actorName(entry.seatId)} tira ${entry.label}`}
      </p>
      <p className="a-request__why">
        {entry.why} · necesitás {entry.dc}
      </p>
      {mine ? (
        <div className="a-request__actions">
          <button type="button" className="a-btn a-btn--primary" onClick={(event) => open({ kind: "dados" }, event.currentTarget)}>
            <Icon name="d20" size="sm" />
            Tirar d20 {spaced(entry.bonus)}
          </button>
          <button type="button" className="a-btn a-btn--secondary" onClick={(event) => open({ kind: "dados", physical: true }, event.currentTarget)}>
            Ya tiré
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function TableNote({ entry }: { entry: Entry & { kind: "note" } }) {
  return <p className="a-note">{entry.text}</p>;
}
