import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { actorName } from "../data/party";
import { TURN_SECONDS } from "../hooks/useSimulation";
import { useTable } from "../state/context";
import { Icon } from "../ui/Icon";
import { Talk } from "./Talk";

const PTT_CAP = 45;

/** Personaje, the talk control, and Escribir (Colgar in a call): the thumb row, nothing stacked above it. */
export function VoiceDock({ clockRunning }: { clockRunning: boolean }) {
  const { state, dispatch, open } = useTable();
  const ref = useRef<HTMLElement>(null);
  const elapsed = useTicker(state.ptt === "recording" || state.ptt === "cancelling");
  const turn = useTicker(clockRunning);
  const labels = useLabelsFit(ref);
  const call = state.mic === "llamada";

  useEffect(() => {
    if (elapsed >= PTT_CAP) dispatch({ type: "pttRelease" });
  }, [elapsed, dispatch]);

  return (
    <footer ref={ref} className={`a-dock dock${labels ? "" : " is-bare"}`}>
      {clockRunning ? <span className="a-dock__clock turn-clock" style={{ animationDuration: `${TURN_SECONDS}s` }} aria-hidden /> : null}
      <div className="a-dock__side">
        <button type="button" className="a-iconbtn a-iconbtn--outlined" onClick={(event) => open({ kind: "personaje" }, event.currentTarget)} aria-label={`Personaje: ${actorName(state.seatId)}`}>
          <Icon name="character" />
        </button>
        <span className="dock-label" aria-hidden>
          Personaje
        </span>
        <span className="dock-label dock-probe" data-probe aria-hidden>
          Personaje
        </span>
      </div>
      <Talk elapsed={elapsed} remaining={clockRunning ? Math.max(0, TURN_SECONDS - turn) : null} />
      <div className="a-dock__side">
        {call ? (
          <button type="button" className="a-iconbtn a-iconbtn--outlined" onClick={() => dispatch({ type: "mic", mode: "ptt" })} aria-label="Colgar">
            <Icon name="phone" />
          </button>
        ) : (
          <button type="button" className="a-iconbtn a-iconbtn--outlined" onClick={(event) => open({ kind: "escribir" }, event.currentTarget)} aria-label="Escribir">
            <Icon name="keyboard" />
          </button>
        )}
        <span className="dock-label" aria-hidden>
          {call ? "Colgar" : "Escribir"}
        </span>
        <span className="dock-label dock-probe" data-probe aria-hidden>
          {call ? "Colgar" : "Escribir"}
        </span>
      </div>
    </footer>
  );
}

/** Seconds since `running` turned on. */
function useTicker(running: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return setSeconds(0);
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return seconds;
}

/**
 * Whether every dock label fits its column at the text size actually rendered. Enlarged
 * text does not trip `em` media queries, so the dock measures hidden copies of its labels
 * and drops them all, before the controls ever shrink.
 */
function useLabelsFit(ref: RefObject<HTMLElement | null>) {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const dock = ref.current;
    if (!dock) return;
    const probes = () => Array.from(dock.querySelectorAll<HTMLElement>("[data-probe]"));
    const measure = () => setFits(probes().every((probe) => probe.offsetWidth <= (probe.parentElement?.clientWidth ?? 0)));
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    for (const probe of probes()) observer.observe(probe);
    measure();
    return () => observer.disconnect();
  }, [ref]);
  return fits;
}
