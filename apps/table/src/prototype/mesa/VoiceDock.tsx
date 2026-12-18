import { Keyboard, MoreHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { actorName } from "../data/party";
import { TURN_SECONDS } from "../hooks/useSimulation";
import { useTable } from "../state/context";
import { Disc } from "../ui/Disc";
import { D20 } from "../ui/Glyphs";
import { ContextRow } from "./ContextRow";
import { MuteButton, PttButton } from "./PttButton";

const PTT_CAP = 45;

export function VoiceDock({ clockRunning }: { clockRunning: boolean }) {
  const { state, dispatch, open } = useTable();
  const elapsed = useRecordingClock(state.ptt === "recording" || state.ptt === "cancelling");

  useEffect(() => {
    if (elapsed >= PTT_CAP) dispatch({ type: "pttRelease" });
  }, [elapsed, dispatch]);

  const primary = state.request ? (
    <button type="button" className="primary roll-button" onClick={() => open({ kind: "dados" })}>
      <D20 size={24} />
      Tirar {state.request.label}
    </button>
  ) : state.mic === "llamada" ? (
    <MuteButton />
  ) : (
    <PttButton />
  );

  return (
    <footer className="dock">
      {clockRunning ? <span className="turn-clock" style={{ animationDuration: `${TURN_SECONDS}s` }} aria-hidden /> : null}
      <ContextRow elapsed={elapsed} />
      <div className="dock-controls">
        <button type="button" className="dock-side" onClick={() => open({ kind: "personaje" })} aria-label={`Personaje: ${actorName(state.seatId)}`}>
          <Disc seatId={state.seatId} size={48} />
        </button>
        {primary}
        {state.mic === "llamada" ? (
          <button type="button" className="icon-button dock-side" onClick={() => open({ kind: "mas" })} aria-label="Más opciones de llamada">
            <MoreHorizontal size={24} strokeLinecap="square" />
          </button>
        ) : (
          <button type="button" className="icon-button dock-side" onClick={() => open({ kind: "escribir" })} aria-label="Escribir">
            <Keyboard size={24} strokeLinecap="square" />
          </button>
        )}
      </div>
    </footer>
  );
}

function useRecordingClock(running: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return setSeconds(0);
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return seconds;
}
