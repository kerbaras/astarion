import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrainContextRequest, ContextTranscript, NarratorContextRequest, TableKnowledge } from "../src/context-system.js";
import { createQdrantContextSystem } from "../src/qdrant-context.js";

test("Qdrant retrieves relevant shared history for both roles without embedding hidden or private text", async (t) => {
  const collections = new Map<string, Map<number, number[]>>();
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const [_, collection, points] = new URL(url).pathname.match(/^(\/collections\/astarion_[\w-]+)(\/points(?:\/search)?)?$/u)!;
    const body = request.body ? JSON.parse(String(request.body)) : undefined;
    let result: unknown = true;
    if (!points && request.method === "PUT") {
      assert.deepEqual(body, { vectors: { size: 1536, distance: "Cosine" } });
      assert.ok(!collections.has(collection));
      collections.set(collection, new Map());
    } else if (!points && request.method === "DELETE") {
      assert.ok(collections.delete(collection));
    } else if (points === "/points" && request.method === "PUT") {
      for (const point of body.points) {
        assert.deepEqual(Object.keys(point), ["id", "vector"]);
        collections.get(collection)!.set(point.id, point.vector);
      }
    } else if (points === "/points/search" && request.method === "POST") {
      const allowed: number[] = body.filter.must[0].has_id;
      result = [...collections.get(collection)!].filter(([id]) => allowed.includes(id))
        .map(([id, vector]) => ({ id, score: 1 - Math.abs(vector[0] - body.vector[0]) }))
        .filter(({ score }) => score >= body.score_threshold)
        .sort((a, b) => b.score - a.score).slice(0, body.limit);
    } else {
      assert.fail(`Unexpected Qdrant call: ${request.method} ${url}`);
    }
    return Response.json({ result });
  });
  const embedded: string[] = [];
  const retrieved: string[] = [];
  const factory = createQdrantContextSystem({
    url: undefined,
    async embed(texts) {
      embedded.push(...texts);
      return texts.map((text) => /ferry/iu.test(text) ? [1, 0] : [0, 1]);
    },
    onRetrieval(role, count) { retrieved.push(`${role}:${count}`); },
  });
  const model = { async generate() { return {}; } };
  const context = factory({ sessionId: "test", model });
  const knowledge = {
    isPublicTranscriptText: (text: string) => !text.includes("hidden canon"),
    withheldSceneNames: ["Secret Hall"],
  } as TableKnowledge;
  const transcript: ContextTranscript = {
    enteredAt: 0,
    narration: [
      { cursor: 1, text: "The ferry leaves at dawn." },
      { cursor: 2, text: "The baker has sourdough." },
      { cursor: 3, text: "The private password is one.", recipients: ["ana"] },
      { cursor: 4, text: "The hidden canon says the boss is behind the door." },
      { cursor: 5, text: "The Secret Hall is open." },
      { cursor: 6, kind: "table", text: "A host-only diagnostic." },
      ...["The rain stops.", "The clouds part.", "It is now dark.", "The ferry is in sight."].map((text, i) =>
        ({ cursor: 7 + i, text })),
    ],
    players: [
      { playerId: "ana", afterNarration: 1, afterRoll: 0, text: "I promised to guard the ferry." },
      { playerId: "ana", afterNarration: 10, afterRoll: 0, text: "Where is the ferry going?" },
    ],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
    publishedSummary: "A generated summary is not a retrieval source.",
  };
  const brain: BrainContextRequest = {
    sessionId: "test", turn: 2, state: {} as BrainContextRequest["state"], events: [],
    planContext: {} as BrainContextRequest["planContext"], transcript, knowledge,
    inputs: [{ seat: "ana", text: "Can I catch the ferry?" }, { seat: "ana", text: "Where is the Secret Hall?" }],
  };
  const wanted = [{ role: "user", text: JSON.stringify({ memoriaPublica: [
    { speaker: "DM", text: "The ferry leaves at dawn." },
    { speaker: "Ana", text: "I promised to guard the ferry." },
  ] }) }];
  assert.deepEqual((await context.buildBrainContext(brain)).messages, wanted);
  const narrator = {
    transcript, knowledge, outcome: { scene: null }, state: {}, sessionId: "test", isPublicText: knowledge.isPublicTranscriptText,
  } as NarratorContextRequest;
  const result = await context.buildNarratorContext(narrator);
  assert.deepEqual(result.messages, wanted);
  assert.ok(result.narrationContext?.currentSceneMessages.length);
  assert.deepEqual(retrieved, ["brain:2", "narrator:2"]);
  assert.ok(!embedded.some((text) => /private|hidden canon|Secret Hall|diagnostic|generated summary/iu.test(text)));
  assert.equal(embedded.filter((text) => text.includes("The ferry leaves at dawn.")).length, 1);

  const before = embedded.length;
  const other = factory({ sessionId: "test", model });
  assert.deepEqual(await other.buildBrainContext({
    ...brain, transcript: { ...transcript, narration: [], players: [] },
  }), {});
  assert.equal(embedded.length, before);
  await other.close?.();
  await context.close?.();
  assert.equal(collections.size, 0);
});
