import assert from "node:assert/strict";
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

async function openGame(states: ReadonlyMap<string, object>) {
  const ids = ["unlock", "join", "action", "retry", "game", "log", "turn-order", "exploration", "status", "error", "seat", "password", "name", "job", "text"];
  const elements = new Map(ids.map((id) => ["#" + id, element()]));
  const scheduled: (() => void)[] = [];
  const posts: { path: string; body: string; authorization: string }[] = [];
  runInNewContext(gameScript, {
    document: { querySelector: (id: string) => elements.get(id), createElement: element },
    location: { pathname: "/play/example" },
    sessionStorage: { getItem: () => JSON.stringify({ playerId: "hero_1", name: "Tomás", token: "test" }) },
    window: { setTimeout: (poll: () => void) => scheduled.push(poll) },
    AbortSignal,
    async fetch(url: string, options: { method: string; body: string; headers: Record<string, string> }) {
      const path = url.slice("/games/example".length);
      if (options.method === "POST") posts.push({ path, body: options.body, authorization: options.headers.Authorization });
      const state = states.get(path);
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
  return { turnOrder, exploration: elements.get("#exploration")!, log, status, poll, posts, retry: elements.get("#retry")!, text: elements.get("#text")! };
}

const idle = {
  phase: "waiting", turn: 1, eligible: ["hero_1"], submitted: [], pendingRolls: [],
  party: [{ id: "hero_1", name: "Tomás" }], combat: { monsters: [], currentActor: null },
  cursor: 0, rollCursor: 4, narration: [], turnOrder: null, rollResults: [],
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

test("the browser shows the instructions for a pending roll", async () => {
  const instructions = "Respondé /tirar con el total, incluido el modificador (entre 4 y 9), o /tirar solo para que tire la mesa.";
  const state = { ...idle, pendingRolls: [{ playerId: "hero_1", roll: "1d6 + 3 (INT)", instructions }] };
  const { status } = await openGame(new Map([["?after=0", state], ["?after=0&afterRoll=0", state]]));
  assert.equal(status.textContent, "Turno 1 · Tirada pendiente: 1d6 + 3 (INT). " + instructions);
});

test("the browser keeps turn order current and appends every roll line only once", async () => {
  const order = "Turno: Lena · Sigue: Tomás · Iniciativa: Lena → Tomás";
  const nextOrder = "Turno: Tomás · Sigue: Lena · Iniciativa: Lena → Tomás";
  const firstRoll = "Iniciativa · Lena: 1d20: 17 + 2 = 19";
  const secondRoll = "Iniciativa · Tomás: 1d20: 8 + 1 = 9";
  const states = new Map<string, object>([
    ["?after=0", idle],
    ["?after=0&afterRoll=0", { ...idle, exploration: "Ubicación: Encrucijada. Salidas: Puerta del Musgo." }],
    ["?after=0&afterRoll=4", {
      ...idle, cursor: 1, rollCursor: 8, narration: [{ kind: "dm", text: "Empieza el combate." }],
      turnOrder: { text: order }, rollResults: [{ seq: 8, text: firstRoll }, { seq: 8, text: secondRoll }],
    }],
    ["?after=1&afterRoll=8", { ...idle, cursor: 1, rollCursor: 9, turnOrder: { text: nextOrder } }],
    ["?after=1&afterRoll=9", { ...idle, phase: "finished", cursor: 1, rollCursor: 10 }],
  ]);
  const { turnOrder, exploration, log, status, poll } = await openGame(states);
  assert.equal(turnOrder.hidden, true);
  assert.equal(exploration.hidden, false);
  assert.match(exploration.textContent, /Salidas: Puerta del Musgo/);

  await poll();
  assert.equal(turnOrder.hidden, false);
  assert.equal(exploration.hidden, true);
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
