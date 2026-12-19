import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Entry } from "../data/types";
import { useTable } from "../state/context";
import { type TableState, visibleParagraphs } from "../state/table";
import { Icon } from "../../design/Icon";
import { LiveLine, Narration, PlayerLine, Recap, RollLedger, RollRequest, SceneBreak, TableNote } from "./Entries";

const NEAR_BOTTOM = 48;

function renderEntry(entry: Entry, ribbonScene: string | undefined): ReactNode {
  switch (entry.kind) {
    case "scene":
      return <SceneBreak key={entry.id} entry={entry} ribbon={entry.id === ribbonScene} />;
    case "narration":
      return <Narration key={entry.id} entry={entry} />;
    case "player":
      return <PlayerLine key={entry.id} entry={entry} />;
    case "roll":
      return <RollLedger key={entry.id} entry={entry} />;
    case "note":
      return <TableNote key={entry.id} entry={entry} />;
    case "request":
      return <RollRequest key={entry.id} entry={entry} />;
  }
}

/** Everything a reader could have missed: each paragraph, line, roll and note. */
const itemCount = (state: TableState) =>
  state.entries.reduce((count, entry) => count + (entry.kind === "narration" ? visibleParagraphs(state, entry).length : 1), 0);

/** The story feed: follows Ciro while you are at the bottom, never moves while you reread. */
export function Reader({ currentScene }: { currentScene?: string }) {
  const { state } = useTable();
  const frameRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const floatRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(following);
  followingRef.current = following;
  const count = itemCount(state);
  const [seenAt, setSeenAt] = useState<number | null>(null);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    setFollowing(atBottom);
    setSeenAt((seen) => (atBottom ? null : (seen ?? count)));
  };

  const jump = (animate: boolean) => {
    const el = ref.current;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: animate && !still ? "smooth" : "auto" });
  };

  useLayoutEffect(() => jump(false), []);

  // While following, stay pinned when the feed or its window changes size (text size, art loading, rotation).
  // The window is watched by its border box: the float clearance below rewrites its padding.
  useEffect(() => {
    const el = ref.current;
    const content = el?.firstElementChild;
    if (!following || !el || !content) return;
    const observer = new ResizeObserver(() => jump(false));
    observer.observe(el, { box: "border-box" });
    observer.observe(content);
    return () => observer.disconnect();
  }, [following, state.empty]);

  // The feed's bottom clearance is the floating toast and catch-up's real height, so they never cover the newest line.
  useEffect(() => {
    const frame = frameRef.current;
    const float = floatRef.current;
    if (!frame || !float) return;
    const observer = new ResizeObserver(([entry]) => {
      frame.style.setProperty("--float-height", `${entry.borderBoxSize[0].blockSize}px`);
      if (followingRef.current) jump(false);
    });
    observer.observe(float, { box: "border-box" });
    return () => observer.disconnect();
  }, [state.empty]);

  const tick = `${count}:${state.sending ?? ""}:${state.other ?? ""}`;
  useEffect(() => {
    if (following) jump(true);
  }, [tick, following]);

  const fresh = seenAt === null ? 0 : count - seenAt;
  const toast = state.reconnecting ? (
    <div className="a-toast" role="status">
      <Icon name="alert" size="sm" />
      Se cortó la conexión. Reintentamos solos.
    </div>
  ) : null;

  if (state.empty) {
    return (
      <div ref={frameRef} className="reader-frame">
        <div className="a-feed reader is-empty">
          <h2 className="a-title">La mesa se está armando</h2>
          <p className="t-body t-muted">Cuando Ciro empiece a narrar, la historia aparece acá. Mientras, podés revisar tu personaje.</p>
        </div>
        <div ref={floatRef} className="reader-float">
          {toast}
        </div>
      </div>
    );
  }

  return (
    <div ref={frameRef} className="reader-frame">
      <div ref={ref} className="a-feed reader" onScroll={onScroll} aria-live="polite" aria-relevant="additions" tabIndex={0} aria-label="Historia">
        <div className="reader-measure">
          <Recap />
          {state.entries.map((entry) => renderEntry(entry, state.mode === "combate" ? undefined : currentScene))}
          {state.other ? <LiveLine seatId={state.other} /> : null}
        </div>
      </div>
      <div ref={floatRef} className="reader-float">
        {toast}
        {fresh > 0 ? (
          <button type="button" className="a-catchup" onClick={() => jump(true)}>
            <Icon name="down" size="sm" />
            Volver al presente · {fresh} {fresh === 1 ? "nueva" : "nuevas"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
