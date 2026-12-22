import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay, spawnSchema } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { ContextBundle } from "../src/context-system.js";
import { createQdrantMemory } from "../src/qdrant-context.js";
import { revealedStory, storyGraph } from "../src/story-graph.js";
import type { StoryGraph } from "../src/story-graph.js";
import { tableKnowledge } from "../src/table-knowledge.js";
import { setupStore, sluiceKit } from "./sluice-fixtures.js";

const sessionId = "run_1";

function table(t: TestContext, kit = sluiceKit()) {
  const { store, ctx } = setupStore(t, 12, kit);
  const graph = () => {
    const state = replay(JSON.parse(JSON.stringify(store.read())), d20Ruleset);
    return storyGraph(state, sessionId, tableKnowledge(state, sessionId));
  };
  const spawnSeal = () => store.record({ type: "spawn", ...spawnSchema.parse({ kind: "item", npcId: "guard",
    reason: "El sereno guarda la prueba", item: { id: "sello", name: "Sello de bronce", quantity: 1 } }) }, ctx);
  return { graph, spawnSeal };
}

const node = (graph: StoryGraph, id: string) => graph.nodes.find((entry) => entry.id === id);

test("the story graph is rebuilt from the kit and the event log, flagging what the players have learned", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = { name: "Llave del pestillo", holderNpcId: "guard", releases: [{ topologyId: "sluice", sceneId: "yard" }] };
  const { graph, spawnSeal } = table(t, kit);
  spawnSeal();
  const story = graph();
  assert.deepEqual(story, graph(), "the same log always rebuilds the same graph");
  assert.deepEqual(node(story, "hero:ana"), { id: "hero:ana", entity: "hero", name: "Ana", tags: { class: "guerrero", level: 1 }, revealed: true });
  const guard = node(story, "npc:guard")!;
  assert.equal(guard.revealed, true, "the party stands in the yard with the guard");
  assert.notEqual(guard.name, "Sereno", "a guard who never gave a name goes by the table's label");
  assert.deepEqual(guard.secrets, { name: "Sereno", want: "Mantener el dique seguro", fear: "Inundación", boundary: "No abrir la brecha sin garantía" });
  assert.equal(node(story, "scene:yard")!.revealed, true);
  assert.equal(node(story, "scene:inside")!.revealed, false, "an unvisited room stays unrevealed");
  assert.equal(node(story, "clue:latch")!.revealed, false);
  assert.deepEqual(node(story, "object:guard:sello"), { id: "object:guard:sello", entity: "object", name: "Sello de bronce",
    tags: { quantity: 1 }, revealed: false }, "an object spawned in play joins the graph, hidden until shown");
  assert.ok(story.edges.some(({ from, relation, to, revealed }) =>
    from === "npc:guard" && relation === "carries" && to === "object:guard:sello" && !revealed));
  assert.ok(story.edges.every(({ revealed }) => typeof revealed === "boolean"));
  assert.deepEqual(story.edges.filter(({ from, relation }) => from === "npc:guard" && relation === "in_scene")
    .map(({ to, revealed }) => [to, revealed]), [["scene:yard", true], ["scene:inside", false]], "the kit places the guard in both rooms");
  assert.deepEqual(node(story, "object:latch"), { id: "object:latch", entity: "object", name: "Llave del pestillo", tags: {}, revealed: false });
  assert.ok(story.edges.some(({ from, relation, to }) => from === "npc:guard" && relation === "carries" && to === "object:latch"),
    "a clue prop is carried by its holder");

  const known = revealedStory(story);
  assert.ok(known.nodes.every(({ revealed }) => revealed) && known.edges.every(({ revealed }) => revealed));
  assert.doesNotMatch(JSON.stringify(known), /Sereno|Inundación|pestillo|Sello de bronce|Sala de cadenas/iu);
  assert.ok(known.edges.some(({ from, relation, to }) => from === "hero:ana" && relation === "in_scene" && to === "scene:yard"));
});

/** A loopback Qdrant that keeps each point's payload and honours the revealed filter. */
function fakeQdrant(t: TestContext) {
  const collections = new Map<string, Map<number, { revealed?: boolean }>>();
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const { pathname } = new URL(url);
    const [, name, points = ""] = pathname.match(/^\/collections\/(astarion_[\w-]+)(\/points.*)?$/u)!;
    const body = request.body ? JSON.parse(String(request.body)) : undefined;
    const collection = collections.get(name);
    if (!points && request.method === "PUT") collections.set(name, new Map());
    else if (!points && request.method === "DELETE") collections.delete(name);
    else if (!collection) return new Response("missing", { status: 404 });
    else if (points === "/points" && request.method === "PUT") {
      for (const point of body.points) collection.set(point.id, point.payload ?? {});
    } else if (points === "/points/delete" && request.method === "POST") {
      for (const id of body.points) collection.delete(id);
    } else if (points === "/points/search" && request.method === "POST") {
      const onlyRevealed = body.filter?.must?.some(({ key }: { key: string }) => key === "revealed");
      return Response.json({ result: [...collection].filter(([, payload]) => !onlyRevealed || payload.revealed)
        .slice(0, body.limit).map(([id]) => ({ id, score: 1 })) });
    } else assert.fail(`Unexpected Qdrant request: ${request.method} ${url}`);
    return Response.json({ result: true });
  });
  return collections;
}

test("the narrator retrieves only revealed story entries while the Storyteller reads the whole graph", async (t) => {
  const collections = fakeQdrant(t);
  const { graph, spawnSeal } = table(t);
  const embedded: string[] = [];
  const memory = createQdrantMemory({ url: undefined, async embed(texts) {
    embedded.push(...texts);
    return texts.map(() => [1, 0]);
  } })();
  const read = ({ messages }: ContextBundle) => JSON.parse((messages![0] as { text: string }).text).grafoHistoria as {
    nodos: StoryGraph["nodes"]; relaciones: StoryGraph["edges"];
  };

  const voice = read(await memory.story("narrator", graph(), "¿Quién vigila la compuerta?"));
  assert.ok(voice.nodos.length && voice.nodos.every(({ revealed, secrets }) => revealed && !secrets));
  assert.ok(voice.relaciones.every(({ revealed }) => revealed));
  assert.doesNotMatch(JSON.stringify(voice), /Sereno|Inundación|pestillo|Sala de cadenas/u);
  assert.ok(!embedded.some((text) => text.includes("Sereno")), "a revealed node is embedded as the players know it");

  spawnSeal();
  embedded.length = 0;
  const story = read(await memory.story("storyteller", graph(), "¿Qué guarda el sereno?"));
  assert.ok(story.nodos.some(({ id, revealed }) => id === "object:guard:sello" && !revealed), "the Storyteller sees hidden entries");
  assert.equal(embedded.length, 2, "only the new seal and the query are embedded again");
  assert.match(embedded[0], /^object: Sello de bronce; quantity: 1; .+ carries Sello de bronce$/u);
  assert.ok(!embedded.some((text) => text.startsWith("npc:")), "the guard's public entry did not change, so it is not re-embedded");

  const [storyCollection] = [...collections.keys()].filter((name) => name.startsWith("astarion_story_"));
  collections.delete(storyCollection);
  assert.ok((await memory.story("narrator", graph(), "La compuerta")).messages, "a lost collection is rebuilt from canon");
  await memory.close();
  assert.equal(collections.size, 0);
});

test("an entry the players learn is re-flagged in Qdrant even when its text did not change", async (t) => {
  fakeQdrant(t);
  const memory = createQdrantMemory({ url: undefined, async embed(texts) { return texts.map(() => [1, 0]); } })();
  const clue = (revealed: boolean): StoryGraph => ({ nodes: [{ id: "clue:latch", entity: "clue", name: "El pestillo abre la puerta", tags: {}, revealed }], edges: [] });
  assert.deepEqual(await memory.story("narrator", clue(false), "la puerta"), {});
  const found = await memory.story("narrator", clue(true), "la puerta");
  assert.match(JSON.stringify(found.messages), /El pestillo abre la puerta/u);
  await memory.close();
});
