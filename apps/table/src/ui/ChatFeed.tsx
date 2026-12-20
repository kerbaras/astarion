import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import type { Handout, Seat } from "../protocol/table";
import type { FeedEntry } from "../state/table";
import { feedId } from "../state/table";
import { NarratorMark } from "./people";
import { outcomeWord } from "./rolls";

type Props = {
  feed: FeedEntry[];
  seats: Seat[];
  isMine: (entry: FeedEntry) => boolean;
  /** The narration being read aloud right now, if any. */
  speaking?: string;
  onOpen: (handout: Handout) => void;
  empty: ReactNode;
  /** What closes the story: a pause, someone composing, the ending. */
  footer?: ReactNode;
};

const NEAR_BOTTOM_PX = 120;

/** The text-only table: Ciro plain on the ground, players labelled, your own lines the only bubble. Newest at the bottom. */
export function Feed({ feed, seats, isMine, speaking, onOpen, empty, footer }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [missedFrom, setMissedFrom] = useState<number | null>(null);
  const away = useAwayMarker(feed.length);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!pinned.current) {
      setMissedFrom((from) => from ?? feed.length - 1);
      return;
    }
    // Follow the story, but never skip the start of a passage taller than the screen.
    const last = [...element.querySelectorAll<HTMLElement>("[data-entry]")].at(-1);
    const top = last && last.offsetHeight > element.clientHeight - 32 ? last.offsetTop - 12 : element.scrollHeight;
    element.scrollTo({ top, behavior: feed.length > 1 ? "smooth" : "auto" });
  }, [feed.length, footer]);

  const onScroll = () => {
    const element = scroller.current!;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (pinned.current) setMissedFrom(null);
  };
  const catchUp = () => {
    const element = scroller.current;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    element?.scrollTo({ top: element.scrollHeight, behavior: still ? "auto" : "smooth" });
  };

  const name = (id: string) => seats.find((seat) => seat.id === id)?.name ?? "Alguien";
  const missed = missedFrom === null ? 0 : feed.length - missedFrom;
  let turn = 0;

  return (
    <div className="chat-frame">
      <div className="chat-feed" ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label="Historia" tabIndex={0}>
        <div className="chat-measure">
          {feed.length === 0 && empty}
          {feed.map((entry, index) => {
            const previous = feed[index - 1];
            const entryTurn = "turn" in entry && entry.kind !== "scene" ? entry.turn ?? 0 : 0;
            const divider = entryTurn > turn && index > 0 && entry.kind !== "narration" ? entryTurn : 0;
            if (entryTurn > turn) turn = entryTurn;
            return (
              <Fragment key={feedId(entry)}>
                {index === away && <p className="m-label chat-divider">Mientras no estabas</p>}
                {divider > 0 && <p className="m-label chat-divider">Turno {divider}</p>}
                <ChatLine entry={entry} previous={divider ? undefined : previous} mine={isMine(entry)} name={name} onOpen={onOpen}
                  speaking={feedId(entry) === speaking} />
              </Fragment>
            );
          })}
          {footer}
        </div>
      </div>
      {missed > 0 && (
        <button type="button" className="m-btn m-btn--outline chat-catchup" onClick={catchUp}>
          Volver al presente · {missed} {missed === 1 ? "nueva" : "nuevas"}
        </button>
      )}
    </div>
  );
}

/** Index of the first entry that arrived while the tab was in the background. */
function useAwayMarker(length: number) {
  const current = useRef(length);
  const hiddenAt = useRef<number | null>(null);
  const [away, setAway] = useState<number | null>(null);
  current.current = length;

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt.current = current.current;
      } else if (hiddenAt.current !== null) {
        setAway(current.current > hiddenAt.current ? hiddenAt.current : null);
        hiddenAt.current = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  return away;
}

type LineProps = {
  entry: FeedEntry;
  previous?: FeedEntry;
  mine: boolean;
  name: (id: string) => string;
  onOpen: (handout: Handout) => void;
  speaking: boolean;
};

/** A roll is written as a line under whoever caused it: "Persuasión 19 · Logra". */
export function Ledger({ entry }: { entry: Extract<FeedEntry, { kind: "roll" | "roll_result" }> }) {
  if (entry.kind === "roll_result") {
    return <span className="m-label m-ledger"><Icon name="d20" /><span>{entry.text}</span></span>;
  }
  const word = outcomeWord(entry);
  return (
    <span className="m-label m-ledger">
      <Icon name="d20" />
      <span>{entry.label} <b>{entry.total}</b>{word && ` · ${word}`}</span>
    </span>
  );
}

function ChatLine({ entry, previous, mine, name, onOpen, speaking }: LineProps) {
  const ciroLabel = (
    <span className="m-label m-line__label"><NarratorMark small />Ciro</span>
  );
  switch (entry.kind) {
    case "table_note":
      return <p className="chat-note" data-entry>{entry.text}</p>;
    case "scene":
      return <p className="m-label chat-scene" data-entry aria-label={`Escena: ${entry.name}`}>Escena · {entry.name}</p>;
    case "narration":
      return (
        <article className={`m-line m-line--story${speaking ? " is-speaking" : ""}`} aria-label="Ciro" data-entry>
          {previous?.kind !== "narration" && ciroLabel}
          {entry.text.split(/\n{2,}/u).map((paragraph, index) => <p key={index} className="m-line__text">{paragraph}</p>)}
        </article>
      );
    case "action":
      return (
        <div className={`m-line${mine ? " m-line--own" : ""}`} data-entry>
          <span className="m-label">{mine ? `Vos · ${name(entry.playerId)}` : name(entry.playerId)}</span>
          <p className="m-line__text">{entry.text}</p>
        </div>
      );
    case "roll": {
      const attached = previous && "playerId" in previous && previous.playerId === entry.playerId;
      return (
        <div className={`m-line chat-roll${mine ? " is-own" : ""}${attached ? " is-attached" : ""}`} data-entry>
          {!attached && <span className="m-label">{mine ? `Vos · ${name(entry.playerId)}` : name(entry.playerId)}</span>}
          <Ledger entry={entry} />
        </div>
      );
    }
    case "roll_result":
      return <div className="m-line chat-roll" role="group" aria-label="Tirada de la mesa" data-entry><Ledger entry={entry} /></div>;
    case "handout":
      return (
        <div className="m-line m-line--story" data-entry>
          <span className="m-label m-line__label"><NarratorMark small />Ciro muestra {entry.handout.kind === "map" ? "un mapa" : "una imagen"}</span>
          <button type="button" className="chat-handout" onClick={() => onOpen(entry.handout)}>
            <img src={entry.handout.src} alt="" loading="lazy" />
            <span className="m-row__text">
              <span className="m-map__title">{entry.handout.title}</span>
              {entry.handout.caption && <span className="m-row__note">{entry.handout.caption}</span>}
            </span>
            <Icon name="expand" />
          </button>
        </div>
      );
  }
}
