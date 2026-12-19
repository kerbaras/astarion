import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { actorName } from "../data/party";
import { RECAP } from "../data/story";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useSheets } from "../hooks/useSheets";
import { useSimulation } from "../hooks/useSimulation";
import { InitiativeStrip } from "../mesa/InitiativeStrip";
import { NarratorStrip } from "../mesa/NarratorStrip";
import { Reader } from "../mesa/Reader";
import { TopBar } from "../mesa/TopBar";
import { VoiceDock } from "../mesa/VoiceDock";
import { SheetHost } from "../sheets/SheetHost";
import { type Table, TableContext } from "../state/context";
import { initialState, isMyTurn, reducer } from "../state/table";
import { Ribbon } from "../../design/Ribbon";

/** Historia: TopBar, NarratorStrip, feed, VoiceDock. Combate swaps the strip for initiative. */
export function Mesa({ seatId }: { seatId: string }) {
  const [state, dispatch] = useReducer(reducer, seatId, initialState);
  const { stack, open, back, reset } = useSheets();
  const { clockRunning } = useSimulation(state, dispatch);
  const table: Table = useMemo(() => ({ state, dispatch, open, back, reset }), [state, open, back, reset]);

  const scenes = state.entries.filter((entry) => entry.kind === "scene");
  const scene = scenes[scenes.length - 1];
  const combat = state.mode === "combate";

  const myTurn = isMyTurn(state);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    setAnnouncement(myTurn ? `Te toca, ${actorName(seatId)}. Ronda ${state.round}.` : "");
  }, [myTurn, state.round, seatId]);

  // The ending replaces every open sheet, so none of them can close or take focus behind it.
  // Focus returns to whatever opened the first of them.
  const [endTrigger, setEndTrigger] = useState<HTMLElement>();
  useLayoutEffect(() => {
    if (!state.ended || stack.length === 0) return;
    setEndTrigger(stack[0].trigger);
    reset();
  }, [state.ended, stack, reset]);

  const jumpTo = useCallback(
    (entryId: string) => {
      reset();
      window.setTimeout(() => document.getElementById(`entry-${entryId}`)?.scrollIntoView({ block: "start" }), 0);
    },
    [reset],
  );

  return (
    <TableContext.Provider value={table}>
      <div className="a-root mesa">
        <div className={`mesa-main${combat ? " is-combat" : ""}`} inert={stack.length > 0 || state.ended}>
          <div className="mesa-head">
            <TopBar sceneTitle={scene?.title ?? ""} />
            {combat ? <InitiativeStrip /> : <NarratorStrip />}
          </div>
          <Reader currentScene={scene?.id} />
          <VoiceDock clockRunning={clockRunning} />
        </div>
        <SheetHost stack={stack} currentScene={scene?.scene ?? 1} onJump={jumpTo} />
        {state.ended && stack.length === 0 ? (
          <Ending
            trigger={endTrigger}
            onBack={() => {
              reset();
              dispatch({ type: "ended", on: false });
            }}
          />
        ) : null}
        <p className="visually-hidden" aria-live="assertive">
          {announcement}
        </p>
      </div>
    </TableContext.Provider>
  );
}

function Ending({ trigger, onBack }: { trigger?: HTMLElement; onBack: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useReturnFocus(trigger);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <section ref={ref} className="ending" role="dialog" aria-modal="true" aria-label="Fin de la sesión" tabIndex={-1}>
      <Ribbon size="lg" />
      <p className="a-label">Fin de la sesión</p>
      <h1 className="a-display">Hasta la próxima marea</h1>
      <ol className="ending-list">
        {[...RECAP, "Remo admitió que el sello azul es de los que vinieron con la niebla.", "Dos ahogados salieron del agua bajo el muelle."].map((line) => (
          <li key={line} className="t-body">
            {line}
          </li>
        ))}
      </ol>
      <button type="button" className="a-btn a-btn--secondary a-btn--block" onClick={onBack}>
        Volver a la historia
      </button>
    </section>
  );
}
