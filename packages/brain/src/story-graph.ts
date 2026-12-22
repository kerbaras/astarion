import { npcInScene, npcPurse } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import type { TableKnowledge } from "./context-system.js";
import { projectPartyCharacters } from "./turn-plan.js";

export type StoryEntity = "hero" | "npc" | "monster" | "place" | "scene" | "object" | "clue";
export type StoryRelation = "in_scene" | "part_of" | "connects" | "carries" | "sells" | "knows" | "promised";

/** An entity of the story, tagged for search. `secrets` are what the table has not learned about it. */
export type StoryNode = {
  id: string; entity: StoryEntity; name: string; tags: Record<string, string | number>;
  secrets?: Record<string, string>; revealed: boolean;
};
export type StoryEdge = { from: string; relation: StoryRelation; to: string; note?: string; revealed: boolean };
export type StoryGraph = { nodes: StoryNode[]; edges: StoryEdge[] };

/**
 * The story as the engine's canon has it for one session: who and what exists, where, and how they relate, each entry
 * flagged by whether the players have learned it. Derived from the kit and the event log only, so it is rebuilt, never
 * authored, and never writes back.
 */
export function storyGraph(state: Projection, sessionId: string, knowledge: TableKnowledge): StoryGraph {
  const world = state.sceneWorld;
  const nodes: StoryNode[] = [];
  const edges: StoryEdge[] = [];
  if (!world) return { nodes, edges };
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const visited = new Set(world.visits.get(sessionId)?.map(({ sceneId: id }) => id));
  const sceneKnown = (id: string) => knowledge.sceneName(id) !== undefined;
  for (const [id, { definition }] of world.scenes) {
    nodes.push({ id: `scene:${id}`, entity: "scene", name: definition.name, tags: {}, revealed: sceneKnown(id) });
    const locationId = world.atlas.sceneLocation.get(id);
    if (locationId) edges.push({ from: `scene:${id}`, relation: "part_of", to: `place:${locationId}`, revealed: sceneKnown(id) });
  }
  for (const [id, { definition }] of world.atlas.locations) {
    nodes.push({ id: `place:${id}`, entity: "place", name: definition.name, tags: { dangerTier: definition.dangerTier ?? 1 },
      revealed: sceneKnown(`location:${id}`) });
  }
  for (const { between: [a, b], kind, hidden } of world.atlas.connections) {
    edges.push({ from: `place:${a}`, relation: "connects", to: `place:${b}`, note: kind,
      revealed: !hidden && kind !== "hidden_passage" && sceneKnown(`location:${a}`) && sceneKnown(`location:${b}`) });
  }
  for (const hero of projectPartyCharacters(state)) {
    nodes.push({ id: `hero:${hero.id}`, entity: "hero", name: hero.name, tags: { class: hero.job, level: hero.level }, revealed: true });
    if (sceneId) edges.push({ from: `hero:${hero.id}`, relation: "in_scene", to: `scene:${sceneId}`, revealed: true });
  }
  for (const [id, npc] of world.npcs) {
    const moved = npc.relocations?.filter((entry) => entry.sessionId === sessionId).at(-1)?.location;
    const scenes = moved?.kind === "party" ? sceneId ? [sceneId] : []
      : moved ? [moved.id] : [...world.scenes].flatMap(([scene, { definition }]) => definition.npcIds.includes(id) ? [scene] : []);
    const met = knowledge.knowsName(id) || npc.utterances.some((entry) => entry.sessionId === sessionId)
      || [...visited].some((scene) => npcInScene(world, sessionId, scene, id));
    const node = `npc:${id}`;
    nodes.push({
      id: node, entity: npc.disposition === "hostile" && (npc.rank || npc.monsterId) ? "monster" : "npc",
      name: met ? knowledge.npcLabel(id) ?? npc.name : npc.name,
      tags: { archetype: npc.archetype, disposition: npc.disposition, ...(npc.rank && { rank: npc.rank }) },
      secrets: { ...!knowledge.knowsName(id) && { name: npc.name }, want: npc.want, fear: npc.fear, boundary: npc.boundary },
      revealed: met,
    });
    for (const scene of scenes) edges.push({ from: node, relation: "in_scene", to: `scene:${scene}`, revealed: met && sceneKnown(scene) });
    for (const item of scenes.length ? npcPurse(world, sessionId, scenes[0], id) : []) {
      if (item.kind !== "item") continue;
      const object = `object:${id}:${item.id}`;
      nodes.push({ id: object, entity: "object", name: item.name, tags: { quantity: item.quantity }, revealed: false });
      edges.push({ from: node, relation: "carries", to: object, revealed: false });
    }
    for (const ware of npc.wares ?? []) {
      const object = `object:${id}:${ware.id}`;
      nodes.push({ id: object, entity: "object", name: ware.name, tags: { price: ware.price }, revealed: met });
      edges.push({ from: node, relation: "sells", to: object, revealed: met });
    }
    for (const promise of npc.promises ?? []) {
      if (promise.sessionId !== sessionId) continue;
      for (const hero of promise.owedTo) {
        edges.push({ from: node, relation: "promised", to: `hero:${hero}`, note: promise.what, revealed: true });
      }
    }
  }
  const shownProps = new Set([...world.npcs.values()].flatMap(({ utterances }) =>
    utterances.flatMap((entry) => entry.sessionId === sessionId ? entry.propIds ?? [] : [])));
  for (const [id, { definition, handoffs }] of world.clues) {
    const revealed = knowledge.isPublicFactText(definition.fact);
    nodes.push({ id: `clue:${id}`, entity: "clue", name: definition.fact, tags: {}, revealed });
    if (definition.prop) {
      const passed = handoffs?.filter((entry) => entry.sessionId === sessionId) ?? [];
      const holder = passed.at(-1)?.toId ?? definition.prop.holderNpcId;
      const seen = revealed || shownProps.has(id) || passed.length > 0;
      nodes.push({ id: `object:${id}`, entity: "object", name: definition.prop.name, tags: {}, revealed: seen });
      edges.push({ from: `${world.npcs.has(holder) ? "npc" : "hero"}:${holder}`, relation: "carries", to: `object:${id}`, revealed: seen });
    }
    for (const discovery of definition.discoveries) {
      if (discovery.method === "ask" && discovery.topologyId === world.topology.id) {
        edges.push({ from: `npc:${discovery.npcId}`, relation: "knows", to: `clue:${id}`, revealed });
      }
    }
  }
  return { nodes, edges };
}

/** Only what the players have learned: revealed entries between revealed nodes, with no secrets. */
export function revealedStory({ nodes, edges }: StoryGraph): StoryGraph {
  const shown = nodes.filter(({ revealed }) => revealed).map(({ secrets: _, ...node }) => node);
  const ids = new Set(shown.map(({ id }) => id));
  return { nodes: shown, edges: edges.filter(({ from, to, revealed }) => revealed && ids.has(from) && ids.has(to)) };
}

/** One line per node, with its tags, secrets and relations, as it is embedded and searched. */
export function storyLines({ nodes, edges }: StoryGraph): Map<string, string> {
  const names = new Map(nodes.map(({ id, name }) => [id, name]));
  return new Map(nodes.map((node) => {
    const tags = Object.entries({ ...node.tags, ...node.secrets }).map(([key, value]) => `${key}: ${value}`);
    const links = edges.filter(({ from, to }) => from === node.id || to === node.id).map(({ from, relation, to, note }) =>
      `${names.get(from) ?? from} ${relation} ${names.get(to) ?? to}${note ? ` (${note})` : ""}`);
    return [node.id, [`${node.entity}: ${node.name}`, ...tags, ...links].join("; ")];
  }));
}
