import assert from "node:assert/strict";
import { test } from "node:test";
import { createQdrantMemory } from "../src/qdrant-context.js";

test("Qdrant memory rebuilds the collection and index if the collection disappears", async (t) => {
  let points: number[] | undefined;
  let recreations = 0;
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname;
    if (!path.includes("/points")) {
      assert.equal(request.method, "PUT");
      recreations++;
      points = [];
      return Response.json({ result: true });
    }
    if (!points) return new Response(null, { status: 404 });
    const body = JSON.parse(String(request.body));
    if (request.method === "PUT") {
      points.push(...body.points.map(({ id }: { id: number }) => id));
      return Response.json({ result: true });
    }
    assert.deepEqual(body.filter.must[0].has_id, points);
    return Response.json({ result: points.map((id) => ({ id })) });
  });
  const memory = createQdrantMemory({ url: undefined, embed: async (inputs) => inputs.map(() => [1]) })();
  const history = Array.from({ length: 5 }, (_, i) => ({ speaker: "DM", text: `Detail ${i}` }));
  const first = await memory.retrieve("brain", history);
  assert.match(JSON.stringify(first.messages), /Detail 0/u);
  points = undefined;
  assert.deepEqual(await memory.retrieve("brain", history), first);
  assert.equal(recreations, 2);
});
