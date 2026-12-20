import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { gameScript } from "../src/web.js";

function element() {
  const listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
  const button = { disabled: false };
  return {
    hidden: true, disabled: false, textContent: "", className: "", value: "", scrollTop: 0, scrollHeight: 0,
    children: [] as { className: string; textContent: string }[],
    querySelector: () => button,
    addEventListener: (type: string, listener: (event: { preventDefault(): void }) => Promise<void>) => listeners.set(type, listener),
    submit: () => listeners.get("submit")!({ preventDefault() {} }),
    click: () => listeners.get("click")!({ preventDefault() {} }),
    append(child: { className: string; textContent: string }) { this.children.push(child); },
  };
}

async function openGame(states: ReadonlyMap<string, object>, playerId = "hero_1", now = () => Date.now(), stored?: string) {
  const ids = ["unlock", "join", "action", "retry", "game", "log", "turn-order", "turn-progress", "readiness", "countdown",
    "status", "error", "seat", "password", "name", "job", "text", "recovery", "recovery-link", "ready", "start",
    "panels", "scene-panel", "scene-name", "scene-frame", "scene-clues", "sheet-name", "sheet-vitals",
    "sheet-stats", "sheet-skills", "sheet-inventory"];
  const elements = new Map(ids.map((id) => ["#" + id, element()]));
  const scheduled: (() => void)[] = [];
  const seat = { playerId, name: "Tomás", token: "test" };
  const requests: { path: string; headers: Record<string, string> }[] = [];
  const submissions: Record<string, unknown>[] = [];
  const posts: { path: string; body: string; authorization: string }[] = [];
  runInNewContext(gameScript, {
    document: { querySelector: (id: string) => elements.get(id), createElement: element },
    location: { pathname: "/play/game_example" },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => stored ?? null, removeItem() { stored = undefined; } },
    window: { setTimeout: (poll: () => void) => scheduled.push(poll) },
    AbortSignal,
    Date: { now },
    URLSearchParams,
    crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
    async fetch(url: string, { headers, body }: { headers: Record<string, string>; body?: string }) {
      const path = url.slice("/games/game_example".length);
      requests.push({ path, headers: { ...headers } });
      if (body) posts.push({ path, body, authorization: headers.Authorization });
      if (path === "/messages" && body) {
        submissions.push(JSON.parse(body));
        const reply = states.get(path) ?? { accepted: true };
        return { ok: !("error" in reply), json: async () => reply };
      }
      if (path === "/start") return { ok: true, json: async () => ({ phase: "waiting" }) };
      const state = states.get(path) ?? (path === "/me" ? seat : undefined) ?? states.get(path === "/lobby" ? "?after=0" : path.replace(/&afterAction=0$/, ""));
      return { ok: !!state && !("error" in state), status: state && "error" in state ? 401 : 200,
        json: async () => state ?? { error: "Unexpected state request: " + url } };
    },
  });
  const turnOrder = elements.get("#turn-order")!;
  const log = elements.get("#log")!;
  const status = elements.get("#status")!;
  async function poll() {
    scheduled.shift()!();
    await setImmediate();
    assert.notEqual(status.textContent, "Se perdió la conexión. Reintentando…");
  }

  await setImmediate();
  await setImmediate();
  assert.notEqual(status.textContent, "Se perdió la conexión. Reintentando…");
  return {
    turnOrder, readiness: elements.get("#readiness")!, log, status, poll, elements,
    requests, submissions,
    posts, retry: elements.get("#retry")!, text: elements.get("#text")!,
  };
}

const idle = {
  phase: "waiting", turn: 1, eligible: ["hero_1"], submitted: [], actions: [], actionCursor: 0, pendingRolls: [], deadline: null,
  party: [{ id: "hero_1", name: "Tomás" }], combat: { monsters: [], currentActor: null },
  cursor: 0, rollCursor: 4, narration: [], turnOrder: null, rollResults: [],
  readiness: [{ playerId: "hero_1", ready: false, present: true }],
};

test("the browser retries the stored turn without asking for another action", async () => {
  const failed = { ...idle, phase: "retryable", eligible: [], submitted: ["hero_1"] };
  const next = { ...idle, turn: 2 };
  const { posts, poll, retry, status, text } = await openGame(new Map<string, object>([
    ["?after=0", failed], ["?after=0&afterRoll=0", failed], ["/retry", { accepted: true, turn: 1 }],
    ["?after=0&afterRoll=4", next],
  ]));
  assert.equal(retry.hidden, false);
  assert.equal(text.disabled, true);
  assert.match(status.textContent, /Podés reintentar/);
  await retry.click();
  assert.deepEqual(posts, [{ path: "/retry", body: '{"turn":1}', authorization: "Bearer test" }]);
  assert.equal(retry.hidden, true);
  await poll();
  assert.equal(retry.hidden, true);
  assert.equal(text.disabled, false);
  assert.match(status.textContent, /Turno 2 · Escribí tu acción/);
});

test("read-only panels render server text and clear old clues on the next poll", async () => {
  const sheet = { name: "Tomás", job: "Mago", level: 1, xp: 0, hp: 8, maxHp: 10, mp: 5, maxMp: 6, inspiration: 1,
    stats: ["INT +3"], skills: ["Investigar"], inventory: ["Bastón"] };
  const initial = { ...idle, panels: { sheet, scene: { name: "Umbral", frame: "La entrada está a oscuras.",
    clues: ["<b>Un pasador</b>"] } } };
  const next = { ...idle, panels: { sheet: { ...sheet, hp: 7, inspiration: 0 }, scene: { name: "Patio", clues: [] } } };
  const page = await openGame(new Map([["?after=0", idle], ["?after=0&afterRoll=0", initial], ["?after=0&afterRoll=4", next]]));
  const get = (id: string) => page.elements.get("#" + id)!;
  assert.equal(get("panels").hidden, false);
  assert.equal(get("scene-name").textContent, "Umbral");
  assert.match(get("scene-clues").textContent, /<b>Un pasador<\/b>/);
  assert.match(get("sheet-name").textContent, /Tomás/);
  assert.match(get("sheet-vitals").textContent, /8\/10 PV · 5\/6 PM · Inspiración 1/);
  await page.poll();
  assert.equal(get("scene-name").textContent, "Patio");
  assert.equal(get("scene-frame").textContent, "");
  assert.doesNotMatch(get("scene-clues").textContent, /pasador/);
  assert.match(get("sheet-vitals").textContent, /7\/10 PV · 5\/6 PM · Inspiración 0/);
  assert.deepEqual(page.submissions, []);
});

test("the browser submits actions and passes without secure-context crypto APIs", async () => {
  const page = await openGame(new Map([["?after=0", idle], ["?after=0&afterRoll=0", idle], ["?after=0&afterRoll=4", idle]]));
  page.elements.get("#text")!.value = "Escucho.";
  await page.elements.get("#action")!.submit();
  await page.poll();
  await page.elements.get("#ready")!.click();

  assert.deepEqual(page.submissions.map(({ inputId, ...input }) => {
    assert.match(String(inputId), /^[A-Za-z0-9_-]{1,64}$/);
    return input;
  }), [{ kind: "action", turn: 1, text: "Escucho." }, { kind: "ready", turn: 1 }]);
  assert.notEqual(page.submissions[0].inputId, page.submissions[1].inputId);
});

test("the browser keeps off-turn combat asides open after sending without enabling Pass", async () => {
  const offTurn = { ...idle, eligible: ["hero_2"], combat: { monsters: [], currentActor: "hero_2" } };
  const opening = { ...offTurn, canAside: true };
  const next = "?after=0&afterRoll=4&afterAction=0";
  const states = new Map<string, object>([["?after=0", opening], ["?after=0&afterRoll=0", opening]]);
  const page = await openGame(states);
  const ready = page.elements.get("#ready")!;
  for (const [phase, text] of [["waiting", "¡Cuidado!"], ["resolving", "¡Atrás tuyo!"]]) {
    states.set(next, { ...opening, phase });
    await page.poll();
    assert.equal(page.text.disabled, false);
    assert.equal(ready.disabled, true);
    page.text.value = text;
    await page.elements.get("#action")!.submit();
    assert.equal(page.text.disabled, false);
    await ready.click();
  }
  assert.deepEqual(page.submissions.map(({ kind, turn, text }) => ({ kind, turn, text })), [
    { kind: "action", turn: 1, text: "¡Cuidado!" }, { kind: "action", turn: 1, text: "¡Atrás tuyo!" },
  ]);
  states.set(next, offTurn);
  await page.poll();
  assert.equal(page.text.disabled, true);
});

test("the browser keeps the free-flow composer open after sending, when ready, and while resolving", async () => {
  const opening = { ...idle, freeFlow: true };
  const next = "?after=0&afterRoll=4&afterAction=0";
  const states = new Map<string, object>([["?after=0", opening], ["?after=0&afterRoll=0", opening]]);
  const { elements, poll, submissions, text } = await openGame(states);
  const action = elements.get("#action")!;
  const ready = elements.get("#ready")!;
  const send = async (value: string) => {
    assert.equal(text.disabled, false);
    assert.equal(action.querySelector().disabled, false);
    text.value = value;
    await action.submit();
    assert.equal(text.disabled, false);
    assert.equal(ready.disabled, true);
  };

  await send("Miro la puerta.");
  const waiting = { ...opening, submitted: ["hero_1"], readiness: [{ ...idle.readiness[0], ready: true }] };
  states.set(next, waiting);
  await poll();
  await send("También miro las bisagras.");
  states.set(next, { ...waiting, phase: "resolving", eligible: [] });
  await poll();
  await send("Me acerco un poco más.");
  await ready.click();

  assert.deepEqual(submissions.map(({ inputId: _, ...input }) => input), [
    { kind: "action", turn: 1, text: "Miro la puerta." },
    { kind: "action", turn: 1, text: "También miro las bisagras." },
    { kind: "action", turn: 1, text: "Me acerco un poco más." },
  ]);
  states.set(next, { ...waiting, freeFlow: false, phase: "resolving", eligible: [] });
  await poll();
  assert.equal(text.disabled, true);
});

test("the browser reuses an input ID on retry but not when identical text is sent again", async () => {
  const opening = { ...idle, freeFlow: true };
  const states = new Map<string, object>([["?after=0", opening], ["?after=0&afterRoll=0", opening]]);
  const page = await openGame(states);
  const action = page.elements.get("#action")!;
  const message = "¿Me escuchan?";
  page.text.value = message;
  states.set("/messages", { error: "No llegó la confirmación." });
  await action.submit();
  assert.equal(page.text.value, message);

  states.delete("/messages");
  await action.submit();
  assert.equal(page.text.value, "");
  page.text.value = message;
  await action.submit();

  assert.deepEqual(page.submissions.map(({ text }) => text), [message, message, message]);
  const [original, retry, repeat] = page.submissions.map(({ inputId }) => inputId);
  assert.equal(retry, original);
  assert.notEqual(repeat, original);
});

test("the browser asks for a rotated password without discarding its saved seat", async () => {
  const next = "?after=0&afterRoll=4&afterAction=0";
  const states = new Map<string, object>([["?after=0", idle], ["?after=0&afterRoll=0", idle]]);
  const { elements, poll, requests, status } = await openGame(states);
  states.set(next, { code: "invalid_password", error: "Contraseña de la mesa incorrecta." });
  await poll();
  assert.equal(elements.get("#unlock")!.hidden, false);
  assert.equal(elements.get("#game")!.hidden, true);
  assert.match(elements.get("#error")!.textContent, /Contraseña de la mesa incorrecta/);

  states.set(next, idle);
  elements.get("#password")!.value = "new-password";
  await elements.get("#unlock")!.submit();
  await setImmediate();
  await setImmediate();
  assert.equal(elements.get("#unlock")!.hidden, true);
  assert.equal(elements.get("#game")!.hidden, false);
  assert.deepEqual(requests.at(-1), { path: next, headers: {
    Authorization: "Bearer test", "X-Astarion-Password": "new-password", "ngrok-skip-browser-warning": "1",
  } });
  assert.match(status.textContent, /Escribí tu acción/);

  states.set(next, { code: "invalid_seat", error: "Supply your player token as a Bearer credential." });
  await poll();
  assert.match(status.textContent, /ya no tiene acceso al asiento/);
});

test("an open table sits a returning device down without a password and lets any seat start it", async () => {
  const lobby = { ...idle, phase: "lobby", eligible: [], party: [...idle.party, { id: "hero_2", name: "Luz" }] };
  const { elements, posts, requests, status } = await openGame(new Map([["?after=0", lobby], ["?after=0&afterRoll=0", lobby]]));
  assert.deepEqual(requests[0], { path: "/me", headers: { "ngrok-skip-browser-warning": "1" } });
  assert.equal(elements.get("#unlock")!.hidden, true);
  assert.equal(elements.get("#game")!.hidden, false);
  assert.match(status.textContent, /En la mesa: Tomás, Luz/);
  assert.equal(elements.get("#start")!.hidden, false);
  await elements.get("#start")!.click();
  assert.deepEqual(posts.at(-1), { path: "/start", body: "{}", authorization: "Bearer test" });
  assert.equal(elements.get("#start")!.hidden, true);
});

test("a seat the page kept in tab storage before cookies is handed to the host once", async () => {
  const stored = JSON.stringify({ playerId: "hero_1", name: "Tomás", token: "old-tab-token" });
  const { requests } = await openGame(new Map([["?after=0", idle], ["?after=0&afterRoll=0", idle]]), "hero_1", Date.now, stored);
  assert.deepEqual(requests[0], { path: "/me", headers: { "ngrok-skip-browser-warning": "1", Authorization: "Bearer old-tab-token" } });
});

test("typed table: a returning seat renders server-confirmed readiness, actions and deadline without duplicates", async () => {
  const state = {
    ...idle,
    party: [...idle.party, { id: "hero_2", name: "Luz" }],
    eligible: ["hero_1", "hero_2"], submitted: ["hero_1"],
    readiness: [{ playerId: "hero_1", ready: true, present: true }, { playerId: "hero_2", ready: false, present: false }],
    deadline: Date.now() + 30_000,
    actions: [{ playerId: "hero_1", text: "Escucho.", afterNarration: 0, afterRoll: 4 }], actionCursor: 1,
  };
  const { readiness, log, poll, elements } = await openGame(new Map([
    ["?after=0", state], ["?after=0&afterRoll=0", state],
    ["?after=0&afterRoll=0&afterAction=0", state], ["?after=0&afterRoll=4&afterAction=1", { ...state, actions: [] }],
  ]));
  assert.match(readiness.textContent, /Tomás.*Luz/);
  assert.match(elements.get("#countdown")!.textContent, /0:\d\d/);
  assert.match(readiness.textContent, /sin conexión/i);
  await poll();
  assert.equal(log.children.filter(({ textContent }) => textContent.includes("Escucho.")).length, 1);
});

test("the browser shows the instructions for a pending roll", async () => {
  const instructions = "Respondé /tirar con el total, incluido el modificador (entre 4 y 9), o /tirar solo para que tire la mesa.";
  const state = { ...idle, pendingRolls: [{ playerId: "hero_1", roll: "1d6 + 3 (INT)", instructions }] };
  const { status } = await openGame(new Map([["?after=0", state], ["?after=0&afterRoll=0", state]]));
  assert.equal(status.textContent, "Turno 1 · Tirada pendiente: 1d6 + 3 (INT). " + instructions);
});

test("both seats see Nerea's accepted line, who is still needed, and the turn deadline", async () => {
  const text = "Che Facu, bancame un segundito, miro si hay huellas 😅";
  let now = 100_000;
  const opening = {
    ...idle, eligible: ["hero_1", "hero_2"],
    party: [{ id: "hero_1", name: "Nerea" }, { id: "hero_2", name: "Facu" }],
    readiness: [...idle.readiness, { playerId: "hero_2", ready: false, present: true }],
    deadline: null,
  };
  const waiting = {
    ...opening, deadline: now + 90_000, submitted: ["hero_1"],
    readiness: [{ playerId: "hero_1", ready: true, present: true }, opening.readiness[1]],
    actionCursor: 1, actions: [{ playerId: "hero_1", text, afterNarration: 0, afterRoll: 4 }],
  };
  const states = new Map<string, object>([["?after=0", opening], ["?after=0&afterRoll=0", opening]]);
  const nerea = await openGame(states, "hero_1", () => now);
  const facu = await openGame(states, "hero_2", () => now);
  assert.equal(facu.elements.get("#countdown")!.textContent, "El tiempo empieza con la primera acción.");
  states.set("?after=0&afterRoll=4", waiting);
  for (const [page, label] of [[nerea, "Vos"], [facu, "Nerea"]] as const) {
    await page.poll();
    assert.deepEqual(page.log.children.map(({ textContent }) => textContent), [label + " › " + text]);
    assert.match(page.elements.get("#readiness")!.textContent, /1\/2.*Listo: Nerea.*Falta: Facu/);
    assert.match(page.elements.get("#countdown")!.textContent, /1:30/);
  }
  states.set("?after=0&afterRoll=4&afterAction=1", { ...waiting, actions: [] });
  assert.equal(nerea.elements.get("#action")!.querySelector().disabled, true);
  assert.equal(facu.elements.get("#action")!.querySelector().disabled, false);
  assert.match(facu.status.textContent, /Escribí tu acción/);
  now += 1000;
  await facu.poll();
  assert.match(facu.elements.get("#countdown")!.textContent, /1:29/);
  assert.equal(facu.log.children.length, 1);
  states.set("?after=0&afterRoll=4&afterAction=1", { ...waiting, actions: [], phase: "resolving", eligible: [], deadline: null });
  await facu.poll();
  assert.equal(facu.elements.get("#turn-progress")!.hidden, true);
  assert.match(facu.status.textContent, /El DM está resolviendo/);
});

test("the browser keeps turn order current and appends every roll line only once", async () => {
  const order = "Turno: Lena · Sigue: Tomás · Iniciativa: Lena → Tomás";
  const nextOrder = "Turno: Tomás · Sigue: Lena · Iniciativa: Lena → Tomás";
  const firstRoll = "Iniciativa · Lena: 1d20: 17 + 2 = 19";
  const secondRoll = "Iniciativa · Tomás: 1d20: 8 + 1 = 9";
  const states = new Map<string, object>([
    ["?after=0", idle],
    ["?after=0&afterRoll=0", { ...idle, panels: { scene: { name: "Encrucijada", clues: [] }, sheet: { name: "Tomás", job: "Mago", stats: [], skills: [],
      inventory: [], hp: 8, maxHp: 10, mp: 5, maxMp: 6, level: 1, xp: 0 } } }],
    ["?after=0&afterRoll=4", {
      ...idle, cursor: 1, rollCursor: 8, narration: [{ cursor: 1, kind: "dm", text: "Empieza el combate." }],
      turnOrder: { text: order }, rollResults: [{ seq: 8, text: firstRoll }, { seq: 8, text: secondRoll }],
    }],
    ["?after=1&afterRoll=8", { ...idle, cursor: 1, rollCursor: 9, turnOrder: { text: nextOrder } }],
    ["?after=1&afterRoll=9", { ...idle, phase: "finished", cursor: 1, rollCursor: 10 }],
  ]);
  const { turnOrder, log, status, poll, elements } = await openGame(states);
  assert.equal(turnOrder.hidden, true);
  assert.equal(elements.get("#scene-panel")!.hidden, false);

  await poll();
  assert.equal(turnOrder.hidden, false);
  assert.equal(elements.get("#scene-panel")!.hidden, true);
  assert.equal(turnOrder.textContent, order);
  assert.deepEqual(log.children.map(({ className, textContent }) => [className, textContent]), [
    ["dm", "DM › Empieza el combate."], ["roll", "Dados › " + firstRoll], ["roll", "Dados › " + secondRoll],
  ]);

  await poll();
  assert.equal(turnOrder.textContent, nextOrder);
  assert.equal(log.children.length, 3);

  await poll();
  assert.equal(turnOrder.hidden, true);
  assert.equal(status.textContent, "La partida terminó.");
});

test("the browser places rolls before the narration they precede, including on reload", async () => {
  const opener = { cursor: 1, seq: 4, kind: "dm", text: "Empieza el combate." };
  const initiative = { seq: 8, text: "Iniciativa · Lena: 1d20: 17 + 2 = 19" };
  const firstPrompt = { cursor: 2, seq: 8, kind: "dm", text: "¿Qué hacés, Lena?" };
  const attack = { seq: 12, text: "Lena · Ataque: 1d20: 15 + 2 = 17" };
  const secondPrompt = { cursor: 3, seq: 13, kind: "dm", text: "¿Qué hacés, Tomás?" };
  const game = await openGame(new Map<string, object>([
    ["?after=0", idle],
    ["?after=0&afterRoll=0", { ...idle, cursor: 1, narration: [opener] }],
    ["?after=1&afterRoll=4", { ...idle, cursor: 2, rollCursor: 8, narration: [firstPrompt], rollResults: [initiative] }],
    ["?after=2&afterRoll=8", { ...idle, cursor: 3, rollCursor: 13, narration: [secondPrompt], rollResults: [attack] }],
  ]));
  await game.poll();
  assert.deepEqual(game.log.children.map(({ textContent }) => textContent), [
    "DM › " + opener.text, "Dados › " + initiative.text, "DM › " + firstPrompt.text,
  ]);
  await game.poll();
  const fullState = {
    ...idle, cursor: 3, rollCursor: 13, narration: [opener, firstPrompt, secondPrompt], rollResults: [initiative, attack],
  };
  const reloaded = await openGame(new Map([["?after=0", fullState], ["?after=0&afterRoll=0", fullState]]));
  const transcript = game.log.children.map(({ textContent }) => textContent);
  assert.deepEqual(transcript.slice(3), ["Dados › " + attack.text, "DM › " + secondPrompt.text]);
  assert.deepEqual(reloaded.log.children.map(({ textContent }) => textContent), transcript);
});

test("reloading a waiting turn shows accepted lines after earlier narration and dice", async () => {
  const waiting = {
    ...idle, turn: 2, eligible: ["hero_1", "hero_2", "hero_3"], submitted: ["hero_1", "hero_2"],
    party: [{ id: "hero_1", name: "Tomás" }, { id: "hero_2", name: "Nerea" }, { id: "hero_3", name: "Facu" }],
    actions: [
      { playerId: "hero_1", text: "Examino el sendero.", afterNarration: 2, afterRoll: 8 },
      { playerId: "hero_2", text: "Voy con vos.", afterNarration: 2, afterRoll: 8 },
    ],
    cursor: 2, rollCursor: 8, actionCursor: 2,
    narration: [
      { cursor: 1, seq: 7, kind: "dm", text: "Están en Encrucijada." },
      { cursor: 2, seq: 8, kind: "dm", text: "Vieron huellas hacia el sur." },
    ],
    rollResults: [{ seq: 8, text: "Nerea · Prueba de Percibir: 19 vs CD 12 → éxito" }],
  };
  const page = await openGame(new Map([
    ["?after=0", waiting],
    ["?after=0&afterRoll=0", waiting],
    ["?after=2&afterRoll=8&afterAction=2", { ...waiting, actions: [], narration: [], rollResults: [] }],
  ]), "hero_3");
  const expected = [
    "DM › Están en Encrucijada.",
    "Dados › Nerea · Prueba de Percibir: 19 vs CD 12 → éxito",
    "DM › Vieron huellas hacia el sur.",
    "Tomás › Examino el sendero.",
    "Nerea › Voy con vos.",
  ];
  const transcript = () => page.log.children.map(({ textContent }) => textContent);
  assert.deepEqual(transcript(), expected);
  await page.poll();
  assert.deepEqual(transcript(), expected);
});

test("a combat action precedes its roll and recap on an incremental poll and on reload", async () => {
  const prompt = { cursor: 1, seq: 8, kind: "dm", text: "¿Qué hacés, Tomás?" };
  const recap = { cursor: 2, seq: 12, kind: "dm", text: "Tomás acierta." };
  const attack = { seq: 12, text: "Tomás · Ataque: 1d20: 15 + 2 = 17" };
  const opening = {
    ...idle, turn: 2, eligible: ["hero_1"], cursor: 1, rollCursor: 8, narration: [prompt],
    party: [...idle.party, { id: "hero_2", name: "Nerea" }],
  };
  const actionHistory = [{ playerId: "hero_1", text: "Ataco.", afterNarration: 1, afterRoll: 8 }];
  const resolved = { ...opening, turn: 3, cursor: 2, rollCursor: 12, actionCursor: 1, actions: actionHistory,
    narration: [recap], rollResults: [attack] };
  const page = await openGame(new Map<string, object>([
    ["?after=0", opening], ["?after=0&afterRoll=0", opening], ["?after=1&afterRoll=8", resolved],
  ]), "hero_2");
  await page.poll();
  const full = { ...resolved, narration: [prompt, recap] };
  const reloaded = await openGame(new Map([["?after=0", full], ["?after=0&afterRoll=0", full]]));
  const expected = ["DM › " + prompt.text, "Tomás › Ataco.", "Dados › " + attack.text, "DM › " + recap.text];
  assert.deepEqual(page.log.children.map(({ textContent }) => textContent), expected);
  assert.deepEqual(reloaded.log.children.map(({ textContent }) => textContent), [
    expected[0], "Vos › Ataco.", ...expected.slice(2),
  ]);
});
