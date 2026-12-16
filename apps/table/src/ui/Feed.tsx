import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowDown, Map as MapIcon, Image as ImageIcon } from "lucide-react";
import { keptDie } from "../protocol/table";
import type { Handout, Seat } from "../protocol/table";
import type { FeedEntry } from "../state/table";
import { feedId } from "../state/table";
import { DieGlyph } from "./Die";
import { modeNote, rollLine } from "./rolls";
import { seatHue } from "./seats";

type Props = {
  feed: FeedEntry[];
  seats: Seat[];
  isMine: (entry: FeedEntry) => boolean;
  onOpen: (handout: Handout) => void;
  empty: ReactNode;
  footer?: ReactNode;
};

const NEAR_BOTTOM_PX = 120;

export function Feed({ feed, seats, isMine, onOpen, empty, footer }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [unread, setUnread] = useState(false);
  const away = useAwayMarker(feed.length);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (!pinned.current) {
      setUnread(true);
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
    if (pinned.current) setUnread(false);
  };

  const name = (id: string) => seats.find((seat) => seat.id === id)?.name ?? id;
  let turn = 0;

  return (
    <div className="feed-wrap">
      <div className="feed" ref={scroller} onScroll={onScroll} role="log" aria-live="polite">
        {feed.length === 0 && empty}
        {feed.map((entry, index) => {
          const entryTurn = "turn" in entry && entry.kind !== "scene" ? entry.turn ?? 0 : 0;
          const divider = entryTurn > turn ? (turn = entryTurn) : 0;
          return (
            <Fragment key={feedId(entry)}>
              {index === away && <div className="away-divider"><span>Mientras no estabas</span></div>}
              {divider > 0 && <div className="turn-divider"><span>Turno {divider}</span></div>}
              <FeedItem entry={entry} mine={isMine(entry)} name={name} hue={(id) => seatHue(seats, id)} onOpen={onOpen} />
            </Fragment>
          );
        })}
        {footer}
      </div>
      {unread && (
        <button
          type="button"
          className="unread"
          onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })}
        >
          <ArrowDown size={14} /> Novedades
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

type ItemProps = {
  entry: FeedEntry;
  mine: boolean;
  name: (id: string) => string;
  hue: (id: string) => string;
  onOpen: (handout: Handout) => void;
};

function FeedItem({ entry, mine, name, hue, onOpen }: ItemProps) {
  switch (entry.kind) {
    case "table_note":
      return <p className="table-note" data-entry>{entry.text}</p>;
    case "scene":
      return (
        <header className="scene-mark" data-entry>
          <span className="eyebrow">Escena</span>
          <h2>{entry.name}</h2>
        </header>
      );
    case "narration":
      return (
        <article className="narration" data-entry>
          <span className="speaker">Narrador</span>
          {entry.text.split(/\n{2,}/u).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        </article>
      );
    case "action":
      return (
        <div className={`action${mine ? " mine" : ""}`} style={{ "--hue": hue(entry.playerId) } as React.CSSProperties} data-entry>
          <span className="avatar" aria-hidden>{name(entry.playerId).charAt(0)}</span>
          <div className="bubble">
            <span className="who">{mine ? "Vos" : name(entry.playerId)}</span>
            <p>{entry.text}</p>
          </div>
        </div>
      );
    case "roll": {
      const verdict = entry.success === undefined ? null : entry.success ? "Éxito" : "Falla";
      const natural = entry.sides === 20 ? keptDie(entry.rolls, entry.mode) : null;
      const note = modeNote(entry);
      return (
        <div
          className={`roll-card${verdict ? (entry.success ? " success" : " fail") : ""}${natural === 20 ? " crit" : natural === 1 ? " fumble" : ""}`}
          data-entry
        >
          <DieGlyph sides={entry.sides} value={entry.total} />
          <div className="roll-text">
            <span className="roll-who" style={{ color: hue(entry.playerId) }}>{mine ? "Vos" : name(entry.playerId)}</span>
            <span className="roll-label">{entry.label}</span>
            <span className="roll-math dice-notation">
              {rollLine(entry)}
              {entry.dc !== undefined && ` · CD ${entry.dc}`}
            </span>
            {note && <span className="roll-math">{note}</span>}
          </div>
          {verdict && <span className="verdict">{natural === 20 ? "Crítico" : verdict}</span>}
        </div>
      );
    }
    case "handout": {
      const Icon = entry.handout.kind === "map" ? MapIcon : ImageIcon;
      return (
        <button type="button" className="handout-card" onClick={() => onOpen(entry.handout)} data-entry>
          <img src={entry.handout.src} alt="" loading="lazy" />
          <span className="handout-text">
            <span className="handout-kind"><Icon size={13} /> El DM compartió {entry.handout.kind === "map" ? "un mapa" : "una imagen"}</span>
            <strong>{entry.handout.title}</strong>
            <span>{entry.handout.caption}</span>
          </span>
        </button>
      );
    }
  }
}
