import { ArrowDown } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RECAP } from "../data/story";
import type { Entry } from "../data/types";
import { useTable } from "../state/context";
import { Narration, OocNote, PlayerLine, RequestCard, RollLedger, SceneBreak } from "./Entries";

const NEAR_BOTTOM = 48;

function renderEntry(entry: Entry, currentScene: string | undefined): ReactNode {
  switch (entry.kind) {
    case "scene":
      return <SceneBreak key={entry.id} entry={entry} current={entry.id === currentScene} />;
    case "narration":
      return <Narration key={entry.id} entry={entry} />;
    case "player":
      return <PlayerLine key={entry.id} entry={entry} />;
    case "roll":
      return <RollLedger key={entry.id} entry={entry} />;
    case "ooc":
      return <OocNote key={entry.id} entry={entry} />;
    case "request":
      return <RequestCard key={entry.id} entry={entry} />;
  }
}

/** The story reader: follows Ciro while you are at the bottom, never yanks you while you reread. */
export function Reader({ currentScene }: { currentScene?: string }) {
  const { state } = useTable();
  const ref = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [recap, setRecap] = useState(true);

  const onScroll = () => {
    const el = ref.current;
    if (el) setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM);
  };

  const jump = (behavior: ScrollBehavior) => {
    const el = ref.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior });
  };

  useLayoutEffect(() => jump("auto"), []);

  const tick = `${state.entries.length}:${state.speaking?.paragraph ?? -1}:${state.undo ?? ""}`;
  useEffect(() => {
    if (following) jump(matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  }, [tick, following]);

  const ciroActive = state.narration === "speaking" || state.narration === "paused";

  if (state.empty) {
    return (
      <div className="reader is-empty">
        <p className="title">La mesa se está armando</p>
        <p className="body muted">Cuando Ciro empiece a narrar, la historia aparece acá. Mientras, podés revisar tu personaje.</p>
      </div>
    );
  }

  return (
    <div className="reader-frame">
      <div ref={ref} className="reader" onScroll={onScroll} aria-live="polite" aria-relevant="additions" tabIndex={0} aria-label="Historia">
        <div className="reader-measure">{state.entries.map((entry) => renderEntry(entry, currentScene))}</div>
      </div>
      {recap ? (
        <aside className="recap" aria-label="Antes, en la mesa">
          <p className="heading">Antes, en la mesa…</p>
          <ul>
            {RECAP.map((line) => (
              <li key={line} className="body">
                {line}
              </li>
            ))}
          </ul>
          <button type="button" className="secondary" onClick={() => setRecap(false)}>
            Seguí leyendo
          </button>
        </aside>
      ) : null}
      {!following && ciroActive ? (
        <button type="button" className="follow-pill" onClick={() => jump("smooth")}>
          <ArrowDown size={18} strokeLinecap="square" aria-hidden />
          Volver a lo que narra Ciro
        </button>
      ) : null}
    </div>
  );
}
