import { describe, expect, it } from "vitest";
import { INITIATIVE } from "../src/prototype/data/party.ts";
import { type Action, canSpeakInCall, initialState, reducer, rollOutcome, statRequest, turnAwaitsYou } from "../src/prototype/state/table.ts";

const play = (...actions: Action[]) => actions.reduce(reducer, initialState("brenna"));

describe("prototype table", () => {
  it("holds a sent line as «Enviado» until it reaches the table, then Ciro answers", () => {
    const sent = play({ type: "send", text: "Miro la puerta." });
    expect(sent.sending).toBe(sent.entries.at(-1)?.id);
    expect(sent.queue).toHaveLength(0);
    const settled = reducer(sent, { type: "settle" });
    expect(settled.sending).toBeUndefined();
    expect(settled.queue).toHaveLength(1);
  });

  it("gives a quick callout no answer from Ciro", () => {
    const combat = play({ type: "mode", mode: "combate" });
    const sent = reducer(combat, { type: "send", text: "¡Cuidado atrás!" });
    expect(sent.entries.at(-1)).toMatchObject({ kind: "player", callout: true });
    expect(reducer(sent, { type: "settle" }).queue).toEqual(combat.queue);
  });

  it("says roll outcomes in words, with a natural 20 as Crítico", () => {
    expect(rollOutcome(20, -5, 30, "Percepción")).toBe("Crítico");
    expect(rollOutcome(11, 2, 13, "Percepción")).toBe("Logra");
    expect(rollOutcome(10, 2, 13, "Percepción")).toBe("Falla");
    expect(rollOutcome(12, 0, 12, "Ataque")).toBe("Acierta");
    expect(rollOutcome(12, 0, undefined, "Ataque")).toBeUndefined();
  });

  it("asks for a stat roll by its full name", () => {
    expect(statRequest("brenna", "PER", "Escuchás algo")).toMatchObject({ label: "Percepción", command: "Tirá Percepción", why: "Escuchás algo" });
  });

  it("cycles Ciro's reading speed and keeps the Personaje tab", () => {
    const state = play({ type: "speed" }, { type: "speed" }, { type: "tab", tab: "bolso" });
    expect(state.speed).toBe(1.5);
    expect(reducer(state, { type: "speed" }).speed).toBe(1);
    expect(state.tab).toBe("bolso");
  });
});

describe("prototype voice transcripts", () => {
  it("never sends an unsent written draft by voice, and keeps it for Escribir", () => {
    const state = play({ type: "draft", text: "Uso la cuerda" }, { type: "pttStart" }, { type: "pttRelease" }, { type: "pttSend" });
    expect(state.entries.at(-1)).toMatchObject({ kind: "player" });
    expect(state.entries.at(-1)).not.toMatchObject({ text: "Uso la cuerda" });
    expect(state.draft).toBe("Uso la cuerda");
    expect(reducer(state, { type: "send", text: "Uso la cuerda" }).draft).toBeUndefined();
  });

  it("posts a transcript when you finish speaking in an open call, never while muted", () => {
    const call = play({ type: "mic", mode: "llamada" });
    const speaking = reducer(call, { type: "callSpeak", on: true });
    expect(speaking.callSpeaking).toBe(true);
    const done = reducer(speaking, { type: "callSpeak", on: false });
    expect(done).toMatchObject({ callSpeaking: false, sending: done.entries.at(-1)?.id });
    const muted = reducer(call, { type: "mute" });
    expect(reducer(muted, { type: "callSpeak", on: true }).callSpeaking).toBe(false);
  });
});

describe("prototype open call eligibility", () => {
  const call = (...actions: Action[]) => play({ type: "mic", mode: "llamada" }, ...actions);
  const speak: Action = { type: "callSpeak", on: true };

  it("takes no speech while the mic is denied, reconnecting, or Ciro holds the floor", () => {
    expect(canSpeakInCall(call())).toBe(true);
    for (const blocked of [
      call({ type: "micDenied", on: true }),
      call({ type: "reconnecting", on: true }),
      call({ type: "mute" }),
      call({ type: "send", text: "Miro." }, { type: "settle" }, { type: "think" }),
      call({ type: "send", text: "Miro." }, { type: "settle" }, { type: "speak" }),
    ]) {
      expect(canSpeakInCall(blocked)).toBe(false);
      expect(reducer(blocked, speak).callSpeaking).toBe(false);
    }
  });

  it("takes speech while Ciro is paused", () => {
    const paused = call({ type: "send", text: "Miro." }, { type: "settle" }, { type: "speak" }, { type: "pause" });
    expect(paused.narration).toBe("paused");
    expect(reducer(paused, speak).callSpeaking).toBe(true);
  });

  it("drops a sentence cut off by a mic block, without posting it", () => {
    for (const cut of [{ type: "micDenied", on: true }, { type: "reconnecting", on: true }, { type: "mute" }] as Action[]) {
      const speaking = call(speak);
      const after = reducer(reducer(speaking, cut), { type: "callSpeak", on: false });
      expect(after.callSpeaking).toBe(false);
      expect(after.entries).toHaveLength(speaking.entries.length);
    }
  });

  it("stops your turn clock and offers no pass while you speak in the call", () => {
    const combat = call({ type: "mode", mode: "combate" });
    const mine = { ...combat, turn: INITIATIVE.indexOf("brenna") };
    const ready = { ...mine, narration: "idle" as const, queue: [], request: undefined, sending: undefined };
    if (!turnAwaitsYou(ready)) return expect.fail("expected Brenna's clock to run on her idle turn");
    expect(turnAwaitsYou(reducer(ready, speak))).toBe(false);
  });

  it("ignores a pass while you speak in the call", () => {
    const combat = call({ type: "mode", mode: "combate" });
    const speaking = reducer({ ...combat, turn: INITIATIVE.indexOf("brenna"), narration: "idle", queue: [] }, speak);
    expect(speaking.callSpeaking).toBe(true);
    const passed = reducer(speaking, { type: "passTurn" });
    expect(passed.queue).toEqual(speaking.queue);
    expect(passed.turn).toBe(speaking.turn);
    expect(reducer({ ...speaking, callSpeaking: false }, { type: "passTurn" }).queue).toHaveLength(1);
  });
});
