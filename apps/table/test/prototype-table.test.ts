import { describe, expect, it } from "vitest";
import { type Action, initialState, reducer, rollOutcome, statRequest } from "../src/prototype/state/table.ts";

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
