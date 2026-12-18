import { describe, expect, it } from "vitest";
import { type Action, initialState, narrationControls, reducer } from "../src/prototype/state/table.ts";

const play = (...actions: Action[]) => actions.reduce(reducer, initialState("brenna"));
const ciroAnswers: Action[] = [{ type: "send", text: "Miro la puerta." }, { type: "settle" }, { type: "speak" }];

describe("prototype narration controls", () => {
  it("keeps Pausar and Saltar al texto after resuming Ciro in an open call", () => {
    const state = play(
      ...ciroAnswers,
      { type: "pause" },
      { type: "mic", mode: "llamada" },
      { type: "resume" },
    );
    expect(state).toMatchObject({ mic: "llamada", narration: "speaking" });
    expect(narrationControls(state)).toEqual(["pause", "skip"]);
  });

  it("offers the same controls in an open call as with push-to-talk", () => {
    const ptt = play(...ciroAnswers);
    const call = reducer(ptt, { type: "mic", mode: "llamada" });
    expect(narrationControls(ptt)).toEqual(["pause", "skip"]);
    expect(narrationControls(call)).toEqual(narrationControls(ptt));
  });
});
