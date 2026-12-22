import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { rngDice } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { HostedApi, HostedSource, hostedEvents, hostedGameId } from "../src/sources/hosted";
import type { HostedState } from "../src/sources/hosted";
import type { HostedRoll, TableEvent } from "../src/protocol/table";
import { applyTableEvent, emptyTable } from "../src/state/table";
import { Feed, Ledger } from "../src/ui/ChatFeed";
import { HostedRollTray, HostedStatus, rollCommand } from "../src/ui/HostedControls";
import { makeRollAnswer, readRollResult } from "../src/ui/rolls";
import { Table } from "../src/ui/Table";
import { PackPanel, SheetPanel, Vitals, sheetCaption } from "../src/ui/Personaje";
import * as tableHooks from "../src/hooks/useTable";

const game = "game_" + "a".repeat(32);
const seat = { playerId: "hero_1", name: "Ana", token: "player-token" };
const path = `/games/${game}`;
const password = "private-table";
const intent = { playerId: seat.playerId, turn: 4, inputId: "input-1" };
const dice = { count: 1, sides: 20, keep: undefined, terms: [{ label: "PER", value: 3 }] };
const roll = { rollId: "pending", playerId: seat.playerId, label: "Mirar", roll: "1d20 + 3 (PER)", instructions: "", dice };
const turnOrder = { current: { id: "hero_2", name: "Luz" }, order: [], next: null, text: "Luz" };
const deadline = 1730000000000;

afterEach(() => vi.useRealTimers());

describe("Hosted Mesa", () => {
  it("renders a hosted Blades sheet without hit points or defense", () => {
    const state = hostedState();
    state.panels.character = {
      id: seat.playerId, name: seat.name, kind: "character", job: "Acechador", level: 0, hp: 1, maxHp: 1,
      defense: 0, defenseLabel: "", inspiration: 0, dead: false, caido: false, zone: "cuerpo_a_cuerpo",
      systemLabel: "Blades in the Dark", showVitals: false,
      attributes: [{ id: "prowl", label: "Merodear", value: 2, detail: "Destreza" }], actions: ["prowl"], conditions: [],
      facts: [{ label: "Daño leve", value: "Magullado" }],
      resources: [{ label: "Estrés", remaining: 2, max: 9 }, { label: "Trauma", remaining: 0, max: 4 }],
    };
    const view = hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId)
      .reduce(applyTableEvent, emptyTable);
    const sheet = view.sheets[seat.playerId];
    const onInfo = vi.fn();
    const html = renderToStaticMarkup(createElement(SheetPanel, { sheet, onInfo, onRoll: vi.fn(), onUse: vi.fn(), party: [], seats: [] }));
    expect(html).toContain("Blades in the Dark");
    expect(html).toMatch(/Merodear<\/span><span class="as-row__meta">Destreza<\/span><\/span><span class="as-row__trail"><span class="as-row__figure">2</);
    expect(html).toContain("Magullado");
    expect(html).toMatch(/Estrés<\/span>.*2\/9/);
    expect(html).toMatch(/Trauma<\/span>.*0\/4/);
    expect(html).not.toContain("Puntos de vida");
    const vitals = renderToStaticMarkup(createElement(Vitals, { sheet }));
    expect(sheetCaption(sheet)).toBe("Acechador");
    expect(vitals).not.toMatch(/Defensa|Puntos de vida|nivel/);
  });

  it("collects shown assets for reconnecting seats and spotlights a live reveal just once", () => {
    const state = hostedState();
    state.handouts = [{ id: "map", kind: "map", title: "El Bosque", src: "/handouts/map.svg", seq: 12, presented: true }];
    const cursor = { cursor: 1, rollCursor: 0, actionCursor: 0 };
    const snapshot = hostedEvents(state, cursor, seat.playerId).reduce(applyTableEvent, emptyTable);
    expect(snapshot.handouts.map(({ title }) => title)).toEqual(["El Bosque"]);
    expect(snapshot.presentedHandout).toBeUndefined();
    const live = hostedEvents(state, cursor, seat.playerId, false).filter(({ kind }) => kind === "handout");
    const presented = live.reduce(applyTableEvent, emptyTable);
    expect(presented.presentedHandout?.id).toBe("map");
    expect(live.reduce(applyTableEvent, presented)).toBe(presented);
  });
  it("calls the default browser fetch with its global receiver when unlocking the lobby", async () => {
    vi.stubGlobal("fetch", async function (this: unknown, url: string) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      expect(url).toBe(path + "/lobby");
      return Response.json({ phase: "lobby" });
    });
    try {
      await expect(new HostedApi(game, password).lobby()).resolves.toEqual({ phase: "lobby" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the transcript alongside a voiced cue and ignores an unavailable clip", async () => {
    const state = hostedState();
    state.narration[0].audioSegments = 3;
    const events = hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId);
    expect(events.find((event) => event.kind === "narration")).toMatchObject({
      text: "Una figura llega.", audio: { cursor: 1, segments: 3 },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: "Narration audio is unavailable." }, { status: 503 }));
    const api = new HostedApi(game, password, fetcher);
    await expect(api.narrationAudio(seat.token, 1, 2, new AbortController().signal)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledWith(path + "/narration-audio?cursor=1&segment=2", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${seat.token}`, "X-Astarion-Password": password }),
    }));
  });

  it("reads a clip with the delivery cue it was performed with", async () => {
    const clip = (headers: Record<string, string>) => new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/mpeg", ...headers } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(clip({ "x-narration-delivery": "whispers" })).mockResolvedValueOnce(clip({}));
    const api = new HostedApi(game, password, fetcher);
    const whispered = await api.narrationAudio(seat.token, 1, 0, new AbortController().signal);
    expect(whispered?.delivery).toBe("whispers");
    expect(new Uint8Array(whispered!.audio)).toEqual(new Uint8Array([1, 2]));
    expect((await api.narrationAudio(seat.token, 1, 1, new AbortController().signal))?.delivery).toBeUndefined();
  });

  it("reads the short invite link and sends no password header to an open table", async () => {
    expect(hostedGameId(`/p/${"q".repeat(21)}g/`)).toBe(game);
    expect(hostedGameId(`/p/${"q".repeat(21)}h/`)).toBeUndefined();
    expect(hostedGameId(`/p/${"q".repeat(21)}`)).toBeUndefined();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ phase: "waiting" }));
    await new HostedApi(game, "", fetcher).start(seat.token);
    expect(fetcher).toHaveBeenCalledWith(path + "/start", expect.objectContaining({
      method: "POST",
      headers: { "ngrok-skip-browser-warning": "1", Authorization: `Bearer ${seat.token}`, "Content-Type": "application/json" },
      body: "{}",
    }));
  });

  it("uses the host's invite path and recovers with the separate table password", async () => {
    expect(hostedGameId(`/play/${game}`)).toBe(game);
    expect(hostedGameId(`/play/${game}/`)).toBe(game);
    expect(hostedGameId(path)).toBeUndefined();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(seat));
    const api = new HostedApi(game, password, fetcher);
    await expect(api.recover("one-time-code")).resolves.toEqual(seat);
    expect(fetcher).toHaveBeenCalledWith(path + "/recover", expect.objectContaining({
      method: "POST",
      headers: { "X-Astarion-Password": password, "ngrok-skip-browser-warning": "1", "Content-Type": "application/json" },
      body: '{"code":"one-time-code"}',
    }));
  });

  it("checks an invite before offering character creation and claims it with the table password", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(Response.json(seat));
    const api = new HostedApi(game, password, fetcher);
    await expect(api.invitedSeat("seat-code")).resolves.toBeNull();
    await expect(api.invitedSeat("seat-code", { name: "Ana", job: "mago" })).resolves.toEqual(seat);
    expect(fetcher).toHaveBeenNthCalledWith(2, path + "/seat", expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-Astarion-Password": password }),
      body: '{"code":"seat-code","character":{"name":"Ana","job":"mago"}}',
    }));
  });

  it.each(["invalid_seat", "invalid_password"])("clears a saved seat only when polling receives %s for the seat", async (code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code, error: "Rejected" }, { status: 401 }));
    const onInvalidSeat = vi.fn();
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat, onInvalidSeat);
    const status = vi.fn();
    await source.connect({ event: vi.fn(), status });
    expect(status).toHaveBeenLastCalledWith("error", "Rejected");
    expect(onInvalidSeat).toHaveBeenCalledTimes(code === "invalid_seat" ? 1 : 0);
  });

  it("announces typing at most every two seconds and each push-to-talk change once, ignoring failures", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ accepted: true }, { status: 202 }));
      const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
      const sent = () => fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body)).activity]);
      source.activity("idle");
      source.activity("typing");
      source.activity("typing");
      vi.advanceTimersByTime(2_000);
      source.activity("typing");
      source.activity("talking");
      source.activity("talking");
      fetcher.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      source.activity("idle");
      expect(sent()).toEqual([[path + "/activity", "typing"], [path + "/activity", "typing"],
        [path + "/activity", "talking"], [path + "/activity", "idle"]]);
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it("repeats a playing narration every three seconds and each other listening change once", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ accepted: true }, { status: 202 }));
      const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
      const sent = () => fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body)).listening]);
      source.listening("off");
      source.listening("heard");
      source.listening("playing");
      vi.advanceTimersByTime(2_999);
      source.listening("playing");
      vi.advanceTimersByTime(1);
      source.listening("playing");
      source.listening("heard");
      source.listening("heard");
      expect(sent()).toEqual([[path + "/activity", "heard"], [path + "/activity", "playing"],
        [path + "/activity", "playing"], [path + "/activity", "heard"]]);
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the other seats that are composing", () => {
    const table = hostedEvents({ ...hostedState(), composing: [{ playerId: "hero_2", kind: "talking" }] },
      { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
    expect(table.hosted?.composing).toEqual([{ name: "Luz", kind: "talking" }]);
  });

  it("uploads a held clip as raw audio with the seat token and returns only its text", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ text: "Abro la puerta." }))
      .mockResolvedValueOnce(Response.json({ error: "La grabación es demasiado larga." }, { status: 413 }))
      .mockResolvedValueOnce(Response.json({ error: "Voice input is not enabled on this host." }, { status: 404 }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    const clip = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm;codecs=opus" });
    await expect(source.transcribe(clip)).resolves.toBe("Abro la puerta.");
    expect(fetcher).toHaveBeenCalledWith(path + "/transcribe", expect.objectContaining({
      method: "POST", body: clip,
      headers: expect.objectContaining({
        "X-Astarion-Password": password, Authorization: `Bearer ${seat.token}`, "Content-Type": "audio/webm;codecs=opus",
      }),
    }));
    await expect(source.transcribe(clip)).rejects.toThrow("La grabación es demasiado larga.");
    await expect(source.transcribe(clip)).rejects.toThrow("No pudimos pasar tu voz a texto. Probá de nuevo o escribilo.");
    await expect(source.transcribe(clip)).rejects.toThrow("No llegó tu voz a la mesa. Revisá la conexión y probá de nuevo.");
  });

  it("turns on the hold-to-talk mic only when the host transcribes speech", () => {
    const state = (speech?: boolean) => hostedEvents({ ...hostedState(), speech }, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId)
      .find((event) => event.kind === "turn");
    expect(state(true)).toMatchObject({ hosted: { speech: true } });
    expect(state(undefined)).toMatchObject({ hosted: { speech: undefined } });
  });

  it("sends strict wire messages and distinguishes matching receipts, rejection and private answers", async () => {
    const requests: unknown[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(url).toBe(path + "/messages");
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${seat.token}`);
      const message = JSON.parse(String(init?.body));
      requests.push(message);
      if (message.kind === "query") return Response.json({ kind: "query", turn: 5, answer: "12 PV." });
      if (message.answer === "99") return Response.json({ error: "Esa tirada no vale para roll(1d20): 99 supera el máximo posible." }, { status: 400 });
      return Response.json({ accepted: true, kind: message.kind, turn: message.turn, inputId: message.inputId }, { status: 202 });
    });
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    await expect(source.submit({ ...intent, kind: "action", text: "Escucho." })).resolves.toEqual({ kind: "accepted" });
    await expect(source.submit({ ...intent, kind: "ready", inputId: "pass" })).resolves.toEqual({ kind: "accepted" });
    await expect(source.submit({ ...intent, kind: "query", text: "¿Mis PV?" })).resolves.toEqual({ kind: "query", answer: "12 PV." });
    await expect(source.submit({ ...intent, kind: "roll_answer", inputId: "bad", rollId: "pending", answer: "99" }))
      .resolves.toEqual({ kind: "rejected", error: "El resultado no es válido para esta tirada. Revisá los números e intentá de nuevo." });
    await expect(source.submit({ ...intent, kind: "roll_answer", inputId: "table", rollId: "pending" })).resolves.toEqual({ kind: "accepted" });
    expect(requests).toEqual([
      { kind: "action", turn: 4, inputId: "input-1", text: "Escucho." },
      { kind: "ready", turn: 4, inputId: "pass" },
      { kind: "query", turn: 4, text: "¿Mis PV?" },
      { kind: "roll", turn: 4, inputId: "bad", rollId: "pending", answer: "99" },
      { kind: "roll", turn: 4, inputId: "table", rollId: "pending" },
    ]);
  });

  it("reuses an uncertain submission ID and never treats a mismatched receipt as accepted", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce(Response.json({ accepted: true, kind: "ready", turn: 3, inputId: "input-1" }))
      .mockResolvedValueOnce(Response.json({ accepted: true, kind: "ready", turn: 4, inputId: "input-1" }));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    const ready = { ...intent, kind: "ready" } as const;
    expect((await source.submit(ready)).kind).toBe("rejected");
    expect((await source.submit({ ...ready, inputId: "input-2" })).kind).toBe("rejected");
    expect((await source.submit({ ...ready, inputId: "input-3" })).kind).toBe("accepted");
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).inputId)).toEqual(["input-1", "input-1", "input-1"]);
  });

  it("localizes known and unknown server rejections", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: "Use a roll message for a pending roll." }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: "That turn's deadline has passed." }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ error: "Unexpected server text." }, { status: 409 }));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    const action = { ...intent, kind: "action", text: "/tirar 14" } as const;
    await expect(source.submit(action)).resolves.toEqual({
      kind: "rejected", error: "Hay una tirada pendiente: respondela primero.", pendingRoll: true,
    });
    await expect(source.submit(action)).resolves.toEqual({ kind: "rejected", error: "Se terminó el tiempo de ese turno." });
    await expect(source.submit(action)).resolves.toEqual({ kind: "rejected", error: "La mesa no aceptó el envío. Revisá el turno e intentá de nuevo." });
  });

  it("prefills a roll command and renders a dice-specific hint instead of protocol instructions", () => {
    expect(rollCommand("  /TIRAR  8 14  ")).toEqual({ answer: "8 14" });
    expect(rollCommand("/tirar")).toEqual({ answer: "" });
    expect(rollCommand("/tirarme")).toBeNull();
    const markup = (request: HostedRoll, initialAnswer = rollCommand("/tirar 14")?.answer) => renderToStaticMarkup(createElement(HostedRollTray, {
      request: { ...request, instructions: "Respondé /tirar con el total" }, manual: true, motion: { state: "unsupported", enable: async () => {} },
      autoRoll: false, sending: false, error: null, initialAnswer, initialReal: true,
      onSubmit: async () => false, onClose: () => {},
    }));
    // A typed total lands on the real-die picker as its face, with the sum spelled out.
    expect(markup(roll)).toContain('aria-pressed="true"><span class="as-d20__num">11</span>');
    expect(markup(roll)).toContain("11 + 3 de Percepción = 14");
    expect(markup(roll)).not.toContain("/tirar");
    expect(markup(roll, "")).toContain("Total entre 4 y 23, con el modificador.");
    const kept = markup({ ...roll, dice: { ...dice, keep: "highest", count: 2 } });
    expect(kept).toContain("Ingresá los 2 dados por separado (de 1 a 20).");
    expect(kept).toContain('value="14"');
  });

  function hostedState(): HostedState {
    const created = d20Ruleset.resolve({
      kind: "create_character", id: seat.playerId, name: seat.name, job: "mago",
      stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
      trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston",
    }, rngDice(() => { throw new Error("Character creation does not roll"); }));
    if (created.kind !== "character_created") throw new Error("Expected a d20 character");
    const hero = created.character;
    return {
      gameId: game, size: 2, phase: "waiting", turn: 4, deadline, eligible: ["hero_2"], submitted: [],
      readiness: [{ playerId: seat.playerId, ready: false, present: true }], cursor: 1, actionCursor: 1, rollCursor: 10,
      narration: [{ cursor: 1, seq: 8, kind: "dm", turn: 4, text: "Una figura llega." }],
      actions: [{ playerId: "hero_2", text: "Paso al frente.", afterNarration: 1, afterRoll: 10 }],
      rollResults: [{ seq: 10, text: "Iniciativa: 20" }], turnOrder, ending: null,
      party: [{ id: seat.playerId, name: seat.name }, { id: "hero_2", name: "Luz" }],
      combat: { currentActor: "hero_2", monsters: [] }, manualRolls: true, pendingRolls: [],
      panels: {
        character: hero, sheet: { name: hero.name, job: "Mago", level: hero.level, xp: hero.xp, hp: hero.hp, maxHp: hero.maxHp,
          mp: hero.mp, maxMp: hero.maxMp, inspiration: 1, stats: [], skills: [], inventory: [] },
        scene: { name: "Puerta", frame: "Silencio.", clues: [] }, items: [],
      },
    };
  }

  it("lists the story objects a hero bought or stole in the Bolso", () => {
    const state = hostedState();
    state.panels = { ...state.panels, items: [
      { id: "carcaj", name: "Carcaj de cuero", quantity: 1 },
      { id: "llave_deposito", name: "Llave del depósito", quantity: 2 },
    ] };
    const table = hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
    const markup = renderToStaticMarkup(createElement(PackPanel, {
      sheet: table.sheets[seat.playerId], onInfo: () => {}, onRoll: () => {}, onUse: () => {},
    }));
    expect(markup).toContain("Objetos");
    expect(markup).toContain("Carcaj de cuero");
    expect(markup).toContain("Llave del depósito × 2");
  });

  it("marks committed rolls historical only on the first poll and keeps roll IDs stable across reloads", async () => {
    vi.useFakeTimers();
    const history = hostedState();
    const rollResults = [
      { seq: 10, text: "Ana · Prueba: 1d20: 20 + 3 = 23 (20 natural) vs CD 12 → éxito",
        dice: [{ count: 1, sides: 20, faces: [20], total: 20, natural: 20 as const }] },
      { seq: 12, text: "Ana · Daño: 2d6: [2, 5] + 3 → 10 PV",
        dice: [{ count: 2, sides: 6, faces: [2, 5], total: 7 }] },
    ];
    history.rollResults = rollResults.slice(0, 1);
    const delta = { ...history, rollCursor: 12, narration: [], actions: [], rollResults: rollResults.slice(1) };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(history)).mockResolvedValueOnce(Response.json(delta));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    const resultEvents: Extract<TableEvent, { kind: "roll_result" }>[] = [];
    try {
      await source.connect({ status: vi.fn(), event: (event) => { if (event.kind === "roll_result") resultEvents.push(event); } });
      await vi.advanceTimersByTimeAsync(1250);
    } finally {
      source.disconnect();
    }
    expect(resultEvents[0]).toMatchObject({ id: "roll-10-0", snapshot: true, dice: rollResults[0].dice });
    expect(resultEvents[1]).toStrictEqual({ kind: "roll_result", id: "roll-12-0",
      text: rollResults[1].text, dice: rollResults[1].dice });
    const reload = hostedEvents({ ...history, rollResults }, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId);
    expect(reload).toContainEqual({ ...resultEvents[1], snapshot: true });
    const markup = (entry: typeof resultEvents[number]) => renderToStaticMarkup(createElement(Ledger, { entry }));
    expect(markup(resultEvents[0])).toContain("(20 natural)");
    expect(readRollResult(resultEvents[0])).toMatchObject({ who: "Ana", what: "Prueba", value: "23", word: "Natural", natural: 20 });
    expect(markup(resultEvents[1])).toContain("+ 3 → 10 PV");
    expect(readRollResult(resultEvents[1])).toMatchObject({ who: "Ana", what: "Daño", value: "10", word: "PV" });
  });

  it("reads a Blades result as its action, highest die and outcome", () => {
    const pool = (text: string) => readRollResult({ kind: "roll_result", id: "blades", text,
      dice: [{ count: 2, sides: 6, faces: [3, 1], total: 1 }] });
    expect(pool("Brisa · Merodear: 1 → fallo")).toMatchObject({ who: "Brisa", what: "Merodear", value: "1", word: "Falla" });
    expect(pool("Brisa · Merodear: 5 → éxito con complicación")).toMatchObject({ value: "5", word: "Logra" });
    expect(pool("Brisa · Merodear: 6 → crítico")).toMatchObject({ value: "6", word: "Crítico" });
  });

  it("does not invent faces for a sum-only result", () => {
    const entry = { kind: "roll_result" as const, id: "manual-sum", text: "Ana · Daño: 2d6: 7 + 3 → 10 PV",
      dice: [{ count: 2, sides: 6, faces: null, total: 7 }] };
    const markup = renderToStaticMarkup(createElement(Ledger, { entry }));
    expect(markup).toContain("2d6: 7 + 3 → 10 PV");
    expect(markup).not.toMatch(/Crítico|Pifia|Natural/);
    expect(readRollResult(entry).natural).toBeUndefined();
  });

  it("shows a waiting seat its place in initiative", () => {
    const order = [turnOrder.current, { id: "hero_3", name: "Nara" }, { id: seat.playerId, name: seat.name }];
    const table = hostedEvents({ ...hostedState(), turnOrder: { ...turnOrder, order } },
      { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
    const bar = renderToStaticMarkup(createElement(HostedStatus, { state: table.hosted!, playerId: seat.playerId, seconds: null }));
    expect(bar).toContain(`Iniciativa: Luz → Nara → ${seat.name}`);
  });

  it.each(["waiting", "resolving"] as const)("keeps a ready seat open to messages while %s in free flow", (phase) => {
    const state: HostedState = {
      ...hostedState(), phase, freeFlow: true, canAct: true, turnOrder: null,
      readiness: [{ playerId: seat.playerId, ready: true, present: true }],
    };
    const table = hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId)
      .reduce(applyTableEvent, emptyTable);
    expect(table.hosted).toMatchObject({ ready: true, canAct: true, freeFlow: true });
    const bar = renderToStaticMarkup(createElement(HostedStatus, { state: table.hosted!, playerId: seat.playerId, seconds: null }));
    expect(bar).toContain("Recibiendo mensajes");
    expect(bar).not.toContain("Confirmaste");
  });

  it("shows an explicit host pause instead of advertising that the table is collecting actions", () => {
    const table = hostedEvents({ ...hostedState(), paused: true, canAct: false, freeFlow: false },
      { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
    const bar = renderToStaticMarkup(createElement(HostedStatus, { state: table.hosted!, playerId: seat.playerId, seconds: null }));
    expect(bar).toContain("Mesa en pausa");
    expect(bar).not.toContain("Recibiendo acciones");
  });

  it("hides the old retry notice and control while the table is paused", () => {
    const source = new HostedSource(new HostedApi(game, password), seat);
    const table = vi.spyOn(tableHooks, "useTable");
    vi.stubGlobal("window", { innerHeight: 768 });
    try {
      const base = hostedState();
      const state = hostedEvents({ ...base, phase: "retryable", paused: true, canAct: false,
        narration: [...base.narration, { cursor: 2, seq: 10, kind: "table", turn: base.turn,
          text: "No se pudo completar el turno. Podés reintentar desde el último estado registrado, sin repetir acciones." }],
      }, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
      table.mockReturnValue({ state, connection: { status: "live" }, send: vi.fn(), isMine: () => false });
      const html = renderToStaticMarkup(createElement(Table, {
        seat: { id: seat.playerId, name: seat.name, job: "mago" }, source, recorded: false, onLeave: vi.fn(), onRestart: vi.fn(),
      }));
      expect(html).toContain("Mesa en pausa");
      expect(html).not.toContain("Podés reintentar");
      expect(html).not.toContain("Retomar turno");
      expect(html).toContain("Consulta privada");
      expect(html).not.toContain("Pasar turno");
    } finally {
      table.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("restores the seat's action draft when entering a paused or resumed table", () => {
    const source = new HostedSource(new HostedApi(game, password), seat);
    const table = vi.spyOn(tableHooks, "useTable");
    const draftScope = `hosted:${game}`;
    const draft = "Busco un lugar para cubrirme.";
    const getItem = (key: string) =>
      key === `astarion.draft:${draftScope}:${seat.playerId}:action` ? draft : null;
    const storage = { getItem };
    vi.stubGlobal("window", { innerHeight: 768, localStorage: storage });
    try {
      const render = (paused: boolean, playerId = seat.playerId, scope = draftScope) => {
        const state = hostedEvents({ ...hostedState(), deadline: null, paused, canAct: !paused, canAside: false },
          { cursor: 0, rollCursor: 0, actionCursor: 0 }, playerId).reduce(applyTableEvent, emptyTable);
        table.mockReturnValue({ state, connection: { status: "live" }, send: vi.fn(), isMine: () => false });
        const props = {
          seat: { id: playerId, name: seat.name, job: "mago" }, source, recorded: false,
          onLeave: vi.fn(), onRestart: vi.fn(), draftScope: scope,
        };
        return renderToStaticMarkup(createElement(Table, props));
      };
      const saved = 'aria-label="Escribir · tenés un borrador"';
      expect(render(true)).toContain(saved);
      expect(render(false)).toContain(saved);
      expect(render(false, "hero_2")).not.toContain(saved);
      expect(render(false, seat.playerId, "hosted:another-game")).not.toContain(saved);
    } finally {
      table.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each(["waiting", "resolving"] as const)("opens the off-turn composer but not Pass while %s", (phase) => {
    const source = new HostedSource(new HostedApi(game, password), seat);
    const table = vi.spyOn(tableHooks, "useTable");
    vi.stubGlobal("window", { innerHeight: 768 });
    try {
      const render = (canAside?: boolean) => {
        const state = hostedEvents({ ...hostedState(), phase, canAct: false, canAside },
          { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
        table.mockReturnValue({ state, connection: { status: "live" }, send: vi.fn(), isMine: () => false });
        return renderToStaticMarkup(createElement(Table, {
          seat: { id: seat.playerId, name: seat.name, job: "mago" }, source, recorded: false, onLeave: vi.fn(), onRestart: vi.fn(), initialView: "chat",
        }));
      };
      const enabled = render(true);
      expect(enabled).toMatch(/<input[^>]*placeholder="¿Qué hace Ana\?"/);
      expect(enabled).not.toMatch(/<input[^>]*placeholder="¿Qué hace Ana\?"[^>]*disabled/);
      expect(enabled).toMatch(/<button[^>]*disabled[^>]*><span>Pasar turno<\/span><\/button>/);
      expect(render()).toMatch(/<input[^>]*placeholder="Esperá tu turno para actuar\."[^>]*disabled/);
    } finally {
      table.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each(["", "Luz, tirá "])("renders the public roll request as a system note on both seats (prefix %j)", (prefix) => {
    const first = hostedState();
    const formula = "1d20 + 3 (FUE) + 1 (rango)";
    first.narration.push(
      { cursor: 2, seq: 11, kind: "dm", turn: 5, playerId: "hero_2",
        text: `${prefix}ataque: roll(${formula}). Respondé /tirar con el total, incluido el modificador (entre 5 y 24), o /tirar solo para que tire la mesa.` },
      { cursor: 3, seq: 12, kind: "dm", turn: 5, text: "Luz alza su arma." },
      { cursor: 4, seq: 13, kind: "table", turn: 6, text: "El jugador pasó su turno." },
    );
    const pendingRoll = { ...roll, playerId: "hero_2", label: "ataque", roll: formula };
    for (const { id } of first.party) {
      const pendingRolls = id === pendingRoll.playerId ? [pendingRoll] : [];
      const state = hostedEvents({ ...first, pendingRolls }, { cursor: 0, rollCursor: 0, actionCursor: 0 }, id)
        .reduce(applyTableEvent, emptyTable);
      const html = renderToStaticMarkup(createElement(Feed, {
        feed: state.feed, seats: state.seats, isMine: () => false, onOpen: () => {}, empty: null,
      }));
      expect(html).toContain(`<p class="as-label chat-divider"><span>Turno 5</span></p><p class="chat-note" data-entry="true">Luz tira ataque · ${formula}</p>`);
      expect(html.match(/>Turno 5</g)).toHaveLength(1);
      expect(html).toContain('<p class="as-label chat-divider"><span>Turno 6</span></p><p class="chat-note" data-entry="true">El jugador pasó su turno.</p>');
      expect(html).toContain('<p class="as-chat__text">Una figura llega.</p>');
      expect(html).not.toContain("/tirar");
      expect(state.hosted?.roll).toEqual(pendingRolls[0] ?? null);
    }
  });

  describe("when the table closes", () => {
    const recap = [
      "Recorrieron El Cruce, Bóveda de Raíces y El Portal del Sur.",
      "Sellaron el trato con la Reina.",
      "Objetivo cumplido: Cruzar el Portal del Sur.",
    ];
    const render = (state: HostedState, detail: string) => {
      const source = new HostedSource(new HostedApi(game, password), seat);
      const table = vi.spyOn(tableHooks, "useTable");
      vi.stubGlobal("window", { innerHeight: 768 });
      try {
        const events = hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId);
        table.mockReturnValue({ state: events.reduce(applyTableEvent, emptyTable), connection: { status: "ended", detail },
          send: vi.fn(), isMine: () => false });
        return renderToStaticMarkup(createElement(Table, {
          seat: { id: seat.playerId, name: seat.name, job: "mago" }, source, recorded: false, onLeave: vi.fn(), onRestart: vi.fn(),
        }));
      } finally {
        table.mockRestore();
        vi.unstubAllGlobals();
      }
    };
    const finished = (ending: HostedState["ending"]): HostedState =>
      ({ ...hostedState(), phase: "finished", eligible: [], turnOrder: null, deadline: null, canAct: false, ending });

    it("reads a normally finished game as an ending with the party's recap", () => {
      const html = render(finished({ outcome: "completed", recap }), "La partida terminó.");
      expect(html).toContain("Fin de la partida");
      expect(html).toContain("La aventura terminó");
      expect(html).toContain("Terminó en el turno 4.");
      for (const line of recap) expect(html).toContain(line);
      expect(html).toContain("Salir de la mesa");
      expect(html).toContain('aria-label="La partida terminó"');
      expect(html).not.toMatch(/Te desconectaste|Saliste de la sala|Ya no estás en la sala|Volver a entrar/);
    });

    it("does not offer call mode in the recap even when the host still advertises speech", () => {
      const html = render({ ...finished({ outcome: "completed", recap }), speech: true }, "La partida terminó.");
      expect(html).toContain("Fin de la partida");
      expect(html).not.toContain("Modo llamada");
    });

    it.each([
      ["defeated", "El grupo cayó"],
      ["stalled", "La mesa se detuvo"],
      ["closed", "El anfitrión cerró la mesa"],
    ] as const)("names a %s game's ending", (outcome, heading) => {
      const html = render(finished({ outcome, recap: [] }), "La partida terminó.");
      expect(html).toContain("Fin de la partida");
      expect(html).toContain(heading);
      expect(html).not.toMatch(/Te desconectaste|Ya no estás en la sala/);
    });

    it("still shows a seat that dropped out of a running game as disconnected", () => {
      const html = render(hostedState(), "Se cortó la conexión con la sala.");
      expect(html).toContain("Te desconectaste");
      expect(html).toContain("Saliste de la sala");
      expect(html).toContain("Se cortó la conexión con la sala.");
      expect(html).toContain("Volver a entrar");
      expect(html).toContain('aria-label="Ya no estás en la sala"');
      expect(html).not.toContain("Fin de la partida");
    });
  });

  it("stops polling once the game finishes and hands the table its ending", async () => {
    const ending = { outcome: "completed" as const, recap: ["Objetivo cumplido: Cruzar el Portal del Sur."] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...hostedState(), phase: "finished", ending }));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    let state = emptyTable;
    const status = vi.fn();
    try {
      await source.connect({ event: (event) => { state = applyTableEvent(state, event); }, status });
      expect(state.ending).toEqual(ending);
      expect(status).toHaveBeenLastCalledWith("ended", "La partida terminó.");
    } finally {
      source.disconnect();
    }
  });

  it("does not append the current scene after historical narration on reload", () => {
    const state = hostedState();
    const snapshot = { cursor: 0, rollCursor: 0, actionCursor: 0 };
    const table = hostedEvents(state, snapshot, seat.playerId).reduce(applyTableEvent, emptyTable);
    expect(table.scene?.name).toBe("Puerta");
    expect(table.feed.filter(({ kind }) => kind === "scene")).toEqual([]);
    const arriving = { ...state, panels: { ...state.panels, scene: { ...state.panels.scene!, name: "Patio" } } };
    const delta = { cursor: state.cursor, rollCursor: state.rollCursor, actionCursor: state.actionCursor };
    const moved = hostedEvents(arriving, delta, seat.playerId).reduce(applyTableEvent, table);
    expect(moved.feed.filter(({ kind }) => kind === "scene")).toMatchObject([{ name: "Patio" }]);
  });

  it("keeps a runtime-1 status answer as narration before the compact roll note", () => {
    const state = hostedState();
    const answer = "Tenés 12 de 12 puntos de vida.";
    const formula = "1d20 + 3 (FUE) + 1 (rango)";
    state.narration = [{
      cursor: 2, seq: 11, kind: "dm", turn: 5, playerId: "hero_2",
      text: `${answer} Luz, tirá ataque: roll(${formula}). Respondé /tirar con el total, incluido el modificador (entre 5 y 24), o /tirar solo para que tire la mesa.`,
    }];
    state.actions = [];
    state.rollResults = [];
    const table = hostedEvents(state, { cursor: 1, rollCursor: 10, actionCursor: 1 }, seat.playerId)
      .reduce(applyTableEvent, emptyTable);
    expect(table.feed.filter((entry) => "id" in entry && entry.id.startsWith("dm-2"))).toEqual([
      { kind: "narration", id: "dm-2", turn: 5, text: answer },
      { kind: "table_note", id: "dm-2-roll", turn: 5, text: `Luz tira ataque · ${formula}` },
    ]);
  });

  it("polls independent cursors, shows combat lock and replaces the deadline and pending roll from canon", async () => {
    vi.useFakeTimers();
    const first = hostedState();
    const second: HostedState = { ...first, turn: 5, deadline: null, narration: [], rollResults: [], actions: [], eligible: [seat.playerId],
      turnOrder: { ...turnOrder, current: { id: seat.playerId, name: seat.name } }, pendingRolls: [roll] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(second));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    let state = emptyTable;
    const event = (event: TableEvent) => { state = applyTableEvent(state, event); };
    try {
      await source.connect({ event, status: () => {} });
      expect(state).toMatchObject({ turn: 4, deadline, hosted: { canAct: false, combat: { actorName: "Luz" } } });
      expect(renderToStaticMarkup(createElement(HostedStatus, { state: state.hosted!, playerId: seat.playerId, seconds: 24 })))
        .toContain("Combate · Luz · Acción bloqueada");
      expect(state.sheets[seat.playerId]).toMatchObject({ name: "Ana", inspiration: 1 });
      expect(state.scene?.name).toBe("Puerta");
      expect(state.feed.map(({ kind }) => kind)).toEqual(["narration", "table_note", "action"]);
      await vi.advanceTimersByTimeAsync(1_250);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        path + "?after=0&afterRoll=0&afterAction=0", path + "?after=1&afterRoll=10&afterAction=1",
      ]);
      expect(state).toMatchObject({ turn: 5, deadline: null, hosted: { canAct: true, roll: { rollId: "pending" } } });
      const unlocked = renderToStaticMarkup(createElement(HostedStatus, { state: state.hosted!, playerId: seat.playerId, seconds: null }));
      expect(unlocked).toContain("Combate · Tu turno");
      expect(unlocked).not.toContain("Acción bloqueada");
      expect(state.scene?.name).toBe("Puerta");
      expect(state.feed).toHaveLength(3);
    } finally {
      source.disconnect();
    }
  });

  it("explains a narrator-failure pause clearly without looking disconnected", () => {
    const source = new HostedSource(new HostedApi(game, password), seat);
    const table = vi.spyOn(tableHooks, "useTable");
    vi.stubGlobal("window", { innerHeight: 768 });
    try {
      const state = hostedEvents({
        ...hostedState(),
        phase: "retryable",
        paused: true,
        canAct: false,
        canAside: false,
        freeFlow: false,
        pause: { cause: "narration", retryable: true, narrationOnly: true, seatSafe: true, actionsSaved: true },
      }, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable);
      table.mockReturnValue({ state, connection: { status: "live" }, send: vi.fn(), isMine: () => false });
      const html = renderToStaticMarkup(createElement(Table, {
        seat: { id: seat.playerId, name: seat.name, job: "mago" }, source, recorded: false, onLeave: vi.fn(), onRestart: vi.fn(),
      }));
      expect(html).toContain("En vivo");
      expect(html).not.toContain("Sin conexión");
      expect(html).not.toContain("Ya no estás en la sala");
      expect(html).toContain("Pausa del narrador · Tu asiento sigue activo");
      expect(html).toContain("Tu asiento y tus acciones están a salvo");
      expect(html).toContain("No te desconectaste ni tenés que volver a entrar.");
      expect(html).toContain("El anfitrión puede reintentar solo la narración desde el estado guardado, sin repetir acciones ni tiradas.");
      expect(html).toContain("Consulta privada");
      expect(html).not.toContain("Retomar turno");
      expect(html).not.toContain("Pasar turno");
    } finally {
      table.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the pause visible and says the host is unreachable while the table reconnects", () => {
    const source = new HostedSource(new HostedApi(game, password), seat);
    const table = vi.spyOn(tableHooks, "useTable");
    vi.stubGlobal("window", { innerHeight: 768 });
    const render = (state: HostedState) => {
      table.mockReturnValue({
        state: hostedEvents(state, { cursor: 0, rollCursor: 0, actionCursor: 0 }, seat.playerId).reduce(applyTableEvent, emptyTable),
        connection: { status: "reconnecting" }, send: vi.fn(), isMine: () => false,
      });
      return renderToStaticMarkup(createElement(Table, {
        seat: { id: seat.playerId, name: seat.name, job: "mago" }, source, recorded: false, onLeave: vi.fn(), onRestart: vi.fn(),
      }));
    };
    try {
      const paused = render({
        ...hostedState(), phase: "retryable", paused: true, canAct: false, canAside: false, freeFlow: false,
        pause: { cause: "narration", retryable: true, narrationOnly: true, seatSafe: true, actionsSaved: true },
      });
      expect(paused).toContain("Sin conexión con el anfitrión");
      expect(paused).toContain("La mesa sigue en pausa del narrador");
      expect(paused).not.toContain("Tu asiento sigue activo");
      expect(paused).not.toContain("Asiento conectado");

      const waiting = render({ ...hostedState(), eligible: [seat.playerId] });
      expect(waiting).toContain("Sin conexión con el anfitrión");
      expect(waiting).not.toContain("Recibiendo acciones");
      expect(waiting).not.toContain("hosted-clock");
    } finally {
      table.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the last pause through a dropped poll and clears the offline state when the host answers", async () => {
    vi.useFakeTimers();
    const paused: HostedState = { ...hostedState(), phase: "retryable", paused: true, canAct: false,
      pause: { cause: "narration", retryable: true, narrationOnly: true, seatSafe: true, actionsSaved: true } };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(paused))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ ...paused, narration: [], rollResults: [], actions: [] }));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    let state = emptyTable;
    const status = vi.fn();
    try {
      await source.connect({ event: (event) => { state = applyTableEvent(state, event); }, status });
      expect(status).toHaveBeenLastCalledWith("live");
      await vi.advanceTimersByTimeAsync(1_250);
      expect(status).toHaveBeenLastCalledWith("reconnecting");
      expect(state.hosted).toMatchObject({ paused: true, pause: { cause: "narration" } });
      await vi.advanceTimersByTimeAsync(1_250);
      expect(status).toHaveBeenLastCalledWith("live");
      expect(state.hosted).toMatchObject({ paused: true, pause: { cause: "narration" } });
    } finally {
      source.disconnect();
    }
  });

  it("passes the last version so the host can hold idle polls, and polls again at once after a held answer", async () => {
    vi.useFakeTimers();
    const idle: HostedState = { ...hostedState(), version: "v1" };
    const quiet = { narration: [], rollResults: [], actions: [] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(idle))
      .mockImplementationOnce(() => new Promise((resolve) =>
        setTimeout(() => resolve(Response.json({ ...idle, ...quiet, turn: 5, version: "v2" })), 20_000)))
      .mockImplementationOnce(() => new Promise(() => {}));
    const source = new HostedSource(new HostedApi(game, password, fetcher), seat);
    let state = emptyTable;
    try {
      await source.connect({ event: (event) => { state = applyTableEvent(state, event); }, status: () => {} });
      expect(fetcher.mock.calls[0][0]).toBe(path + "?after=0&afterRoll=0&afterAction=0");
      await vi.advanceTimersByTimeAsync(1_250);
      expect(fetcher.mock.calls[1][0]).toBe(path + "?after=1&afterRoll=10&afterAction=1&since=v1");
      await vi.advanceTimersByTimeAsync(19_999);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(state.turn).toBe(5);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(fetcher.mock.calls[2][0]).toBe(path + "?after=1&afterRoll=10&afterAction=1&since=v2");
    } finally {
      source.disconnect();
    }
  });

  it("sends the modified total for one phone die and each face for several", () => {
    expect(makeRollAnswer(roll, () => 13)).toBe("17");
    const damage = { ...roll, dice: { ...dice, count: 2 } };
    const rolled = [3, 9];
    expect(makeRollAnswer(damage, () => rolled.shift()!)).toBe("4 10");
    const advantage = { ...roll, dice: { ...dice, count: 2, keep: "highest" as const } };
    const faces = [7, 13];
    expect(makeRollAnswer(advantage, () => faces.shift()!)).toBe("8 14");
  });
});
