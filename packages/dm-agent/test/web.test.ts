import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { gameScript } from "../src/web.js";

function element() {
  const listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
  const button = { disabled: false };
  return {
    hidden: true, textContent: "", className: "", value: "", scrollTop: 0, scrollHeight: 0,
    children: [] as { className: string; textContent: string }[],
    querySelector: () => button,
    addEventListener: (type: string, listener: (event: { preventDefault(): void }) => Promise<void>) => listeners.set(type, listener),
    submit: () => listeners.get("submit")!({ preventDefault() {} }),
    append(child: { className: string; textContent: string }) { this.children.push(child); },
  };
}

async function openGame(states: ReadonlyMap<string, object>, playerId = "hero_1", now = () => Date.now()) {
  const ids = ["unlock", "join", "action", "game", "log", "turn-order", "turn-progress", "readiness", "countdown",
    "status", "error", "seat", "password", "name", "job", "text"];
  const elements = new Map(ids.map((id) => ["#" + id, element()]));
  const scheduled: (() => void)[] = [];
  runInNewContext(gameScript, {
    document: { querySelector: (id: string) => elements.get(id), createElement: element },
    location: { pathname: "/play/example" },
    sessionStorage: { getItem: () => JSON.stringify({ playerId, name: "Tomás", token: "test" }) },
    window: { setTimeout: (poll: () => void) => scheduled.push(poll) },
    AbortSignal,
    Date: { now },
    async fetch(url: string) {
      const state = states.get(url.slice("/games/example".length));
      return { ok: !!state, json: async () => state ?? { error: "Unexpected state request: " + url } };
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

  await elements.get("#unlock")!.submit();
  await setImmediate();
  assert.notEqual(status.textContent, "Se perdió la conexión. Reintentando…");
  return { turnOrder, log, status, poll, elements };
}

const idle = {
  phase: "waiting", turn: 1, eligible: ["hero_1"], submitted: [], submittedActions: [], pendingRolls: [], deadline: null,
  party: [{ id: "hero_1", name: "Tomás" }], combat: { monsters: [], currentActor: null },
  cursor: 0, rollCursor: 4, narration: [], turnOrder: null, rollResults: [],
};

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
    deadline: null, submittedActions: [],
  };
  const waiting = {
    ...opening, deadline: now + 90_000, submitted: ["hero_1"],
    submittedActions: [{ playerId: "hero_1", text }],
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
  assert.equal(nerea.elements.get("#action")!.querySelector().disabled, true);
  assert.equal(facu.elements.get("#action")!.querySelector().disabled, false);
  assert.match(facu.status.textContent, /Escribí tu acción/);
  now += 1000;
  await facu.poll();
  assert.match(facu.elements.get("#countdown")!.textContent, /1:29/);
  assert.equal(facu.log.children.length, 1);
  states.set("?after=0&afterRoll=4", { ...waiting, phase: "resolving", eligible: [], deadline: null });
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
    ["?after=0&afterRoll=0", idle],
    ["?after=0&afterRoll=4", {
      ...idle, cursor: 1, rollCursor: 8, narration: [{ kind: "dm", text: "Empieza el combate." }],
      turnOrder: { text: order }, rollResults: [{ seq: 8, text: firstRoll }, { seq: 8, text: secondRoll }],
    }],
    ["?after=1&afterRoll=8", { ...idle, cursor: 1, rollCursor: 9, turnOrder: { text: nextOrder } }],
    ["?after=1&afterRoll=9", { ...idle, phase: "finished", cursor: 1, rollCursor: 10 }],
  ]);
  const { turnOrder, log, status, poll } = await openGame(states);
  assert.equal(turnOrder.hidden, true);

  await poll();
  assert.equal(turnOrder.hidden, false);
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
  const opener = { seq: 4, kind: "dm", text: "Empieza el combate." };
  const initiative = { seq: 8, text: "Iniciativa · Lena: 1d20: 17 + 2 = 19" };
  const firstPrompt = { seq: 8, kind: "dm", text: "¿Qué hacés, Lena?" };
  const attack = { seq: 12, text: "Lena · Ataque: 1d20: 15 + 2 = 17" };
  const secondPrompt = { seq: 13, kind: "dm", text: "¿Qué hacés, Tomás?" };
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
    submittedActions: [{ playerId: "hero_1", text: "Examino el sendero." }, { playerId: "hero_2", text: "Voy con vos." }],
    cursor: 2, rollCursor: 8,
    narration: [
      { seq: 7, kind: "dm", text: "Están en Encrucijada." },
      { seq: 8, kind: "dm", text: "Vieron huellas hacia el sur." },
    ],
    rollResults: [{ seq: 8, text: "Nerea · Prueba de Percibir: 19 vs CD 12 → éxito" }],
  };
  const page = await openGame(new Map([
    ["?after=0", waiting],
    ["?after=0&afterRoll=0", waiting],
    ["?after=2&afterRoll=8", { ...waiting, narration: [], rollResults: [] }],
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
