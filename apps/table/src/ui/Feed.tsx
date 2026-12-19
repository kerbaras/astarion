import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "../design/Icon";
import { Ribbon } from "../design/Ribbon";
import type { Handout, Seat } from "../protocol/table";
import type { FeedEntry } from "../state/table";
import { feedId } from "../state/table";
import { RollCard } from "./RollCard";
import { seatClass } from "./seats";

type Props = {
  feed: FeedEntry[];
  seats: Seat[];
  isMine: (entry: FeedEntry) => boolean;
  /** The narration being read aloud right now, if any. */
  speaking?: string;
  onOpen: (handout: Handout) => void;
  empty: ReactNode;
  /** What closes the story: someone composing, a pending roll, a pause, the ending. */
  footer?: ReactNode;
  /** Floats over the bottom of the story (a toast), above the catch-up button. */
  float?: ReactNode;
};

const NEAR_BOTTOM_PX = 120;

/** The story feed: follows the table while you are at the bottom, never moves while you reread. */
export function Feed({ feed, seats, isMine, speaking, onOpen, empty, footer, float }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const floating = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const seen = useRef(new Set(feed.map(feedId)));
  useLayoutEffect(() => {
    seen.current = new Set(feed.map(feedId));
  }, [feed]);
  const [missedFrom, setMissedFrom] = useState<number | null>(null);
  const away = useAwayMarker(feed.length);
  const scenes = feed.filter((entry) => entry.kind === "scene");
  const currentScene = scenes.at(-1);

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

  // The story clears whatever floats over it, so a toast never covers the newest line.
  useEffect(() => {
    const host = frame.current;
    const over = floating.current;
    if (!host || !over) return;
    const observer = new ResizeObserver(([entry]) => host.style.setProperty("--float-height", `${entry.borderBoxSize[0].blockSize}px`));
    observer.observe(over, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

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
  const seat = (id: string) => seatClass(seats, id);
  const missed = missedFrom === null ? 0 : feed.length - missedFrom;
  let turn = 0;

  return (
    <div className="reader-frame" ref={frame}>
      <div className="a-feed reader" ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label="Historia" tabIndex={0}>
        <div className="reader-measure">
          {feed.length === 0 && empty}
          {feed.map((entry, index) => {
            const entryTurn = "turn" in entry && entry.kind !== "scene" ? entry.turn ?? 0 : 0;
            const divider = entryTurn > turn && index > 0 && entry.kind !== "narration" ? entryTurn : 0;
            if (entryTurn > turn) turn = entryTurn;
            return (
              <Fragment key={feedId(entry)}>
                {index === away && <p className="reader-divider away">Mientras no estabas</p>}
                {divider > 0 && <p className="reader-divider">Turno {divider}</p>}
                <FeedItem entry={entry} mine={isMine(entry)} name={name} seat={seat} onOpen={onOpen}
                  current={entry === currentScene} speaking={feedId(entry) === speaking} fresh={!seen.current.has(feedId(entry))} />
              </Fragment>
            );
          })}
          {footer}
        </div>
      </div>
      <div className="reader-float" ref={floating}>
        {float}
        {missed > 0 && (
          <button type="button" className="a-catchup" onClick={catchUp}>
            <Icon name="down" size="sm" />
            Volver al presente · {missed} {missed === 1 ? "nueva" : "nuevas"}
          </button>
        )}
      </div>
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

type ItemProps = {
  entry: FeedEntry;
  mine: boolean;
  name: (id: string) => string;
  seat: (id: string) => string;
  onOpen: (handout: Handout) => void;
  current: boolean;
  speaking: boolean;
  fresh: boolean;
};

function FeedItem({ entry, mine, name, seat, onOpen, current, speaking, fresh }: ItemProps) {
  switch (entry.kind) {
    case "table_note":
      return <p className="a-note" data-entry>{entry.text}</p>;
    case "scene":
      return (
        <section className="a-scene a-scene--plain" aria-label={`Escena: ${entry.name}${current ? ", en curso" : ""}`} data-entry>
          {current && <Ribbon size="long" />}
          <p className="a-scene__label">{entry.turn > 0 ? `Escena · turno ${entry.turn}` : "Escena"}</p>
          <h2 className="a-scene__title">{entry.name}</h2>
        </section>
      );
    case "narration":
      return (
        <article className={`narration${speaking ? " is-speaking" : ""}`} aria-label="Narrador" data-entry>
          {entry.text.split(/\n{2,}/u).map((paragraph, index) => (
            <p key={index} className={`a-narration${speaking ? " a-narration--speaking" : ""}`}>{paragraph}</p>
          ))}
        </article>
      );
    case "action":
      return (
        <div className={`a-line ${seat(entry.playerId)}`} data-entry>
          <p className="a-line__who">{name(entry.playerId)}{mine && " · vos"}</p>
          <p className="a-line__text">{entry.text}</p>
        </div>
      );
    case "roll":
      return <RollCard entry={entry} fresh={fresh} actor={name(entry.playerId)} />;
    case "roll_result":
      return <RollCard entry={entry} fresh={fresh} />;
    case "handout":
      return (
        <button type="button" className="handout-card" onClick={() => onOpen(entry.handout)} data-entry>
          <img src={entry.handout.src} alt="" loading="lazy" />
          <span className="handout-text">
            <span className="a-label handout-kind">
              <Icon name="map" size="sm" /> El narrador compartió {entry.handout.kind === "map" ? "un mapa" : "una imagen"}
            </span>
            <span className="a-row__title">{entry.handout.title}</span>
            {entry.handout.caption && <span className="a-row__note">{entry.handout.caption}</span>}
          </span>
        </button>
      );
  }
}

/** Someone else holding the floor, shown where their line will land. */
export function LiveLines({ text }: { text: string }) {
  return (
    <div className="a-line a-line--sending live-line" role="status" aria-live="polite">
      <p className="a-line__who">{text}</p>
    </div>
  );
}
