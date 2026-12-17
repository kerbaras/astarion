import assert from "node:assert/strict";
import { test } from "node:test";
import { createChromaContextSystem } from "../src/chroma-context.js";
import { createDefaultContextSystem } from "../src/context-system.js";
import type { BrainContextRequest, ContextTranscript, NarratorContextRequest } from "../src/context-system.js";

const model = { async generate() { return { text: "" }; } };
const transcript: ContextTranscript = {
  enteredAt: 10,
  narration: [
    { cursor: 1, seq: 1, text: "La llave abre el cofre." },
    { cursor: 2, seq: 2, text: "Cae la tarde." },
    { cursor: 3, seq: 3, text: "Mensaje privado.", recipients: ["ana"] },
    { cursor: 4, seq: 4, kind: "table", text: "Mensaje de control." },
    { cursor: 5, seq: 5, text: "El secreto está enterrado." },
    { cursor: 6, seq: 10, text: "Ya es de noche." },
  ],
  players: [
    { afterNarration: 1, afterRoll: 1, playerId: "ana", text: "Guardé la llave." },
    { afterNarration: 4, afterRoll: 4, playerId: "ana", text: "No digas el secreto." },
    { afterNarration: 6, afterRoll: 10, playerId: "ana", text: "¿Quién tiene la llave?" },
    { afterNarration: 6, afterRoll: 10, playerId: "ana", text: "¿Está en la cueva oculta?" },
  ],
  rolls: [{ seq: 1, text: "Tirada de percepción: 13." }, { seq: 2, text: "Tirada sobre el secreto." }],
  names: new Map([["ana", "Ana"]]),
};

function request(sessionId: string, history = transcript): BrainContextRequest {
  return {
    sessionId,
    transcript: history,
    knowledge: {
      isPublicTranscriptText: (text: string) => !text.includes("secreto"),
      routeText: (text: string) => text.replace("cueva oculta", "ese lugar"),
    } as BrainContextRequest["knowledge"],
  } as BrainContextRequest;
}

function inMemoryIndex() {
  const collections = new Map<string, Map<string, number[]>>();
  const inputs: { kind: string; texts: string[] }[] = [];
  const factory = createChromaContextSystem({}, {
    async openIndex(name) {
      const vectors = collections.get(name) ?? new Map();
      collections.set(name, vectors);
      return {
        async upsert(records) {
          for (const { id, embedding } of records) vectors.set(id, embedding);
        },
        async query([keyword], ids, limit) {
          return ids.filter((id) => vectors.has(id))
            .sort((a, b) => Math.abs(vectors.get(a)![0] - keyword) - Math.abs(vectors.get(b)![0] - keyword))
            .slice(0, limit);
        },
      };
    },
    async embed(texts, kind) {
      inputs.push({ texts, kind });
      return texts.map((text) => [text.includes("llave") ? 1 : 0]);
    },
  });
  return { collections, inputs, factory };
}

test("Chroma embeds only shared, public historical entries and retrieves attributed memories", async () => {
  const { collections, inputs, factory } = inMemoryIndex();
  const brain = factory({ sessionId: "one", model });
  const result = await brain.buildBrainContext(request("one"));
  const passages = inputs.filter(({ kind }) => kind === "passage").flatMap(({ texts }) => texts);
  assert.deepEqual(passages, ["DM: La llave abre el cofre.", "DM: Cae la tarde.", "Ana: Guardé la llave.", "Tirada: Tirada de percepción: 13."]);
  assert.deepEqual(inputs.find(({ kind }) => kind === "query")?.texts, ["¿Quién tiene la llave?"]);
  assert.equal([...collections.values()][0].size, 4);
  const message = result.messages?.[0];
  assert.ok(message?.role === "user");
  assert.deepEqual(JSON.parse(message.text).recuerdosDeLaMesa.slice(0, 2), [
    { speaker: "DM", text: "La llave abre el cofre." },
    { speaker: "Ana", text: "Guardé la llave." },
  ]);
  await brain.buildBrainContext(request("one"));
  assert.equal(inputs.filter(({ kind }) => kind === "passage").length, 1);
});

test("Chroma uses distinct game collections and rechecks indexed memories against current visibility", async () => {
  const { collections, factory } = inMemoryIndex();
  const one = factory({ sessionId: "one", model });
  const two = factory({ sessionId: "two", model });
  const first = request("one");
  await one.buildBrainContext(first);
  const second = await two.buildBrainContext(request("two", {
    ...transcript,
    narration: [{ cursor: 1, seq: 1, text: "Un farol está encendido." }, transcript.narration.at(-1)!],
    players: transcript.players.slice(-2),
  }));
  assert.equal(collections.size, 2);
  assert.match(JSON.stringify(second), /Un farol/);
  assert.doesNotMatch(JSON.stringify(second), /abre el cofre/);
  const result = await one.buildBrainContext({
    ...first, knowledge: { ...first.knowledge, isPublicTranscriptText: (text) => !/secreto|cofre/u.test(text) },
  });
  assert.doesNotMatch(JSON.stringify(result), /cofre/);
  assert.equal([...collections.values()][0].size, 4);
});

test("Chroma narrator uses the unresolved action, not the manual roll reply, to retrieve memories", async () => {
  const { inputs, factory } = inMemoryIndex();
  const context = factory({ sessionId: "one", model });
  const action = "Busco la llave debajo de la mesa.";
  const history: ContextTranscript = {
    ...transcript,
    narration: [
      { cursor: 1, turn: 1, seq: 1, text: "La llave abre el cofre." },
      { cursor: 2, turn: 1, seq: 2, text: "Cae la tarde." },
      { cursor: 3, turn: 2, seq: 5, text: "buscar: roll(1d20). Respondé /tirar con el total (entre 1 y 20), o /tirar solo para que tire la mesa." },
      { cursor: 4, turn: 2, seq: 8, text: "examinar: roll(2d20 (la más alta) + 2 (INT)). Respondé /tirar con los 2 dados por separado, sin modificadores (cada dado entre 1 y 20), o /tirar solo para que tire la mesa." },
    ],
    players: [
      { afterNarration: 2, afterRoll: 2, playerId: "ana", text: action },
      { afterNarration: 3, afterRoll: 5, playerId: "ana", text: "/tirar 12" },
      { afterNarration: 4, afterRoll: 8, playerId: "ana", text: "/tirar 9 15" },
    ],
    rolls: [],
  };
  const result = await context.buildNarratorContext({
    ...request("one", history), turn: 2, state: {} as NarratorContextRequest["state"],
    outcome: {} as NarratorContextRequest["outcome"], isPublicText: () => true,
  });
  assert.deepEqual(inputs, [
    { kind: "passage", texts: ["DM: La llave abre el cofre."] },
    { kind: "query", texts: [action] },
  ]);
  assert.match(JSON.stringify(result.messages), /La llave abre el cofre/);
});

test("Chroma errors log once per outage and preserve the default narrator context", async () => {
  let logs = 0;
  const init = { sessionId: "one", model };
  const factory = createChromaContextSystem({ onError: () => { logs++; } }, {
    async openIndex() { throw new Error("connection refused"); },
    async embed() { assert.fail("Embedding should not run when Chroma is unavailable"); },
  });
  const context = factory(init);
  const state = {} as NarratorContextRequest["state"];
  const outcome = {} as NarratorContextRequest["outcome"];
  const params = { ...request("one"), state, outcome, isPublicText: () => true };
  assert.deepEqual(await context.buildBrainContext(request("one")), {});
  assert.deepEqual(await context.buildNarratorContext(params), await createDefaultContextSystem(init).buildNarratorContext(params));
  assert.equal(logs, 1);
});
