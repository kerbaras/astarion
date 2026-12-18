import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { actorName } from "../data/party";
import { RECAP } from "../data/story";
import { useReturnFocus } from "../hooks/useReturnFocus";
import { useSheets } from "../hooks/useSheets";
import { useSimulation } from "../hooks/useSimulation";
import { InitiativeStrip } from "../mesa/InitiativeStrip";
import { Reader } from "../mesa/Reader";
import { PrototypeBand, TopBar } from "../mesa/TopBar";
import { VoiceDock } from "../mesa/VoiceDock";
import { SheetHost } from "../sheets/SheetHost";
import { type Table, TableContext } from "../state/context";
import { initialState, isMyTurn, reducer } from "../state/table";
import { Ribbon } from "../ui/Ribbon";

export function Mesa({ seatId }: { seatId: string }) {
  const [state, dispatch] = useReducer(reducer, seatId, initialState);
  const { stack, open, back, reset } = useSheets();
  const { clockRunning } = useSimulation(state, dispatch);
  const table: Table = useMemo(() => ({ state, dispatch, open, back, reset }), [state, open, back, reset]);

  const scenes = state.entries.filter((entry) => entry.kind === "scene");
  const scene = scenes[scenes.length - 1];

  const myTurn = isMyTurn(state);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    setAnnouncement(myTurn ? `Te toca, ${actorName(seatId)}. Ronda ${state.round}.` : "");
  }, [myTurn, state.round, seatId]);

  const jumpTo = useCallback(
    (entryId: string) => {
      reset();
      window.setTimeout(() => document.getElementById(`entry-${entryId}`)?.scrollIntoView({ block: "start" }), 0);
    },
    [reset],
  );

  return (
    <TableContext.Provider value={table}>
      <div className={`mesa${state.mode === "combate" ? " is-combat" : ""}`}>
        <div className="mesa-main" inert={stack.length > 0 || state.ended}>
          <PrototypeBand />
          <TopBar sceneNumber={scene?.scene ?? 1} sceneTitle={scene?.title ?? ""} />
          {state.mode === "combate" ? <InitiativeStrip /> : null}
          <Reader currentScene={scene?.id} />
          <VoiceDock clockRunning={clockRunning} />
        </div>
        <SheetHost stack={stack} currentScene={scene?.scene ?? 1} onJump={jumpTo} />
        {state.ended ? <Ending
            onBack={() => {
              reset();
              dispatch({ type: "ended", on: false });
            }}
          /> : null}
        <p className="visually-hidden" aria-live="assertive">
          {announcement}
        </p>
      </div>
    </TableContext.Provider>
  );
}

function Ending({ onBack }: { onBack: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useReturnFocus();
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <section ref={ref} className="ending" role="dialog" aria-modal="true" aria-label="Fin de la sesión" tabIndex={-1}>
      <Ribbon height={48} />
      <p className="caption">Fin de la sesión</p>
      <h1 className="display">Hasta la próxima marea</h1>
      <ol className="ending-list">
        {[...RECAP, "Remo admitió que el sello azul es de los que vinieron con la niebla.", "Dos ahogados salieron del agua bajo el muelle."].map((line) => (
          <li key={line} className="body">
            {line}
          </li>
        ))}
      </ol>
      <button type="button" className="secondary wide" onClick={onBack}>
        Volver a la historia
      </button>
    </section>
  );
}
