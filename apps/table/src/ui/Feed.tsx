import { Fragment, useEffect, useRef, useState } from "react";
import { ArrowDown, Map as MapIcon, Image as ImageIcon } from "lucide-react";
import type { Handout, Seat } from "../protocol/table";
import type { FeedEntry } from "../state/table";
import { DieGlyph } from "./Die";
import { seatHue } from "./seats";

type Props = { feed: FeedEntry[]; seats: Seat[]; me: string; onOpen: (handout: Handout) => void };

const NEAR_BOTTOM_PX = 120;

export function Feed({ feed, seats, me, onOpen }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (pinned.current) element.scrollTo({ top: element.scrollHeight, behavior: feed.length > 1 ? "smooth" : "auto" });
    else setUnread(true);
  }, [feed.length]);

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
        {feed.length === 0 && <p className="empty">La mesa está en silencio…</p>}
        {feed.map((entry) => {
          const divider = entry.kind !== "handout" && entry.turn > turn ? (turn = entry.turn) : 0;
          const key = entry.kind === "handout" ? entry.handout.id : entry.id;
          return (
            <Fragment key={key}>
              {divider > 0 && <div className="turn-divider"><span>Turno {divider}</span></div>}
              <FeedItem entry={entry} me={me} name={name} hue={(id) => seatHue(seats, id)} onOpen={onOpen} />
            </Fragment>
          );
        })}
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

type ItemProps = {
  entry: FeedEntry;
  me: string;
  name: (id: string) => string;
  hue: (id: string) => string;
  onOpen: (handout: Handout) => void;
};

function FeedItem({ entry, me, name, hue, onOpen }: ItemProps) {
  switch (entry.kind) {
    case "narration":
      return (
        <article className="narration">
          <span className="speaker">Narrador</span>
          {entry.text.split(/\n{2,}/u).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        </article>
      );
    case "action":
      return (
        <div className={`action${entry.playerId === me ? " mine" : ""}`} style={{ "--hue": hue(entry.playerId) } as React.CSSProperties}>
          <span className="avatar" aria-hidden>{name(entry.playerId).charAt(0)}</span>
          <div className="bubble">
            <span className="who">{entry.playerId === me ? "Vos" : name(entry.playerId)}</span>
            <p>{entry.text}</p>
          </div>
        </div>
      );
    case "roll": {
      const verdict = entry.success === undefined ? null : entry.success ? "Éxito" : "Falla";
      const natural = entry.sides === 20 && entry.rolls.length === 1 ? entry.rolls[0] : null;
      return (
        <div className={`roll-card${verdict ? (entry.success ? " success" : " fail") : ""}${natural === 20 ? " crit" : natural === 1 ? " fumble" : ""}`}>
          <DieGlyph sides={entry.sides} value={entry.total} />
          <div className="roll-text">
            <span className="roll-who" style={{ color: hue(entry.playerId) }}>{name(entry.playerId)}</span>
            <span className="roll-label">{entry.label}</span>
            <span className="roll-math">
              {entry.rolls.join(" + ")}
              {entry.modifier !== 0 && ` ${entry.modifier > 0 ? "+" : "−"} ${Math.abs(entry.modifier)}`} = {entry.total}
              {entry.dc !== undefined && ` · CD ${entry.dc}`}
            </span>
          </div>
          {verdict && <span className="verdict">{verdict}</span>}
        </div>
      );
    }
    case "handout": {
      const Icon = entry.handout.kind === "map" ? MapIcon : ImageIcon;
      return (
        <button type="button" className="handout-card" onClick={() => onOpen(entry.handout)}>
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
