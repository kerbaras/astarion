import { useEffect } from "react";
import type { Action, TableState } from "../state/table";
import { currentActor, isMyTurn } from "../state/table";

export const TURN_SECONDS = 30;
/** How long a sent line travels before Ciro takes it (the dock shows «Enviado»). */
export const SENT_MS = 1200;

/** Reading pace for a paragraph: slow enough to follow, never a dead wait. */
export function readingTime(text: string, speed = 1) {
  return Math.min(7000, Math.max(2200, text.length * 48)) / speed;
}

function after(ms: number, run: () => void) {
  const timer = window.setTimeout(run, ms);
  return () => window.clearTimeout(timer);
}

/**
 * Drives every simulated timeline: Ciro thinking and reading, a sent line reaching the table,
 * transcription, the combat order and your turn's clock. No network, no audio.
 */
export function useSimulation(state: TableState, dispatch: (action: Action) => void) {
  const { narration, queue, speaking, ptt, sending, mode, request, ended, reconnecting, speed } = state;
  const held = ptt === "recording" || ptt === "cancelling" || state.callSpeaking;

  // Ciro picks up the next cue once nobody is mid-sentence and the last line has landed.
  useEffect(() => {
    if (narration !== "idle" || queue.length === 0 || sending || held || ended) return;
    dispatch({ type: "think" });
  }, [narration, queue.length, sending, held, ended, dispatch]);

  // An open-call turn lasts a sentence, then its transcript lands like a released hold.
  useEffect(() => {
    if (!state.callSpeaking) return;
    return after(2400, () => dispatch({ type: "callSpeak", on: false }));
  }, [state.callSpeaking, dispatch]);

  useEffect(() => {
    if (narration !== "thinking") return;
    return after(1100, () => dispatch({ type: "speak" }));
  }, [narration, dispatch]);

  // While a player holds the floor Ciro finishes the sentence but holds the next one.
  const paragraphText = (() => {
    if (!speaking) return "";
    const entry = state.entries.find((candidate) => candidate.id === speaking.entryId);
    return entry?.kind === "narration" ? (entry.paragraphs[speaking.paragraph]?.text ?? "") : "";
  })();
  useEffect(() => {
    if (narration !== "speaking" || !speaking || held) return;
    return after(readingTime(paragraphText, speed), () => dispatch({ type: "advance" }));
  }, [narration, speaking, paragraphText, held, speed, dispatch]);

  useEffect(() => {
    if (ptt !== "transcribing") return;
    return after(900, () => dispatch({ type: "pttSend" }));
  }, [ptt, dispatch]);

  useEffect(() => {
    if (!sending) return;
    return after(SENT_MS, () => dispatch({ type: "settle" }));
  }, [sending, dispatch]);

  // Everyone else in the initiative order acts on their own.
  const actor = currentActor(state);
  const othersTurn = mode === "combate" && actor !== state.seatId;
  useEffect(() => {
    if (!othersTurn || ended || reconnecting || narration !== "idle" || queue.length > 0) return;
    return after(900, () => dispatch({ type: "actorBeat" }));
  }, [othersTurn, actor, state.round, ended, reconnecting, narration, queue.length, dispatch]);

  // Your clock runs only while the floor is yours and nothing else is pending.
  const clockRunning = isMyTurn(state) && narration === "idle" && queue.length === 0 && !sending && !request && ptt === "ready" && !ended;
  useEffect(() => {
    if (!clockRunning) return;
    return after(TURN_SECONDS * 1000, () => dispatch({ type: "passTurn" }));
  }, [clockRunning, dispatch]);

  return { clockRunning };
}
