import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { SceneEvent, EventV2 } from "./events.js";
import { initialStateV1 } from "./projections.js";
import type { Projection } from "./projections.js";

type Kit = CampaignPackageV2["kit"];
type Topology = Kit["topologies"][number];
type Scene = Topology["scenes"][number];
type Route = Topology["routes"][number];
type KitRun = Extract<EventV2, { type: "run_started" }>;
type Provenance = Pick<SceneEvent, "seq" | "sessionId" | "actor"> & { cause: SceneEvent["payload"]["cause"] };
type Visit = { sceneId: string; routeId?: string; entered: Provenance; exited?: Provenance };
type Discovery = Pick<Extract<SceneEvent, { type: "clue_revealed" }>["payload"], "method" | "sourceId" | "recipients">
  & Provenance & { sceneId: string };
type Utterance = Pick<Extract<SceneEvent, { type: "npc_utterance" }>["payload"], "gist" | "disclosures" | "recipients">
  & Provenance & { sceneId: string };
type FeatureState = Scene["features"][number] & { state: string; changedBy?: Provenance };
type ClockState = NonNullable<Scene["clocks"]>[number] & {
  progress: number; advancedBy?: Provenance; filledBy?: Provenance;
};
type NpcState = Kit["npcs"][number] & { disposition: string; changedBy?: Provenance; utterances: Utterance[] };
type Consequence = Kit["complications"][number] & { clockId: string; triggeredBy: Provenance };
type SceneState = {
  definition: Scene;
  features: Map<string, FeatureState>;
  clocks: Map<string, ClockState>;
  consequences: Consequence[];
};

export type SceneWorld = {
  topology: Topology;
  scenes: Map<string, SceneState>;
  npcs: Map<string, NpcState>;
  clues: Map<string, { definition: Kit["clues"][number]; discoveries: Discovery[] }>;
  complications: Map<string, Kit["complications"][number]>;
  visits: Map<string, Visit[]>;
  checkHelp: Map<number, Extract<EventV2, { type: "check_help_declared" }> & { visitSeq: number; targetState: string }>;
};

export function initialStateV2(event: KitRun): Projection {
  const campaign = parseAdventurePackage(event.payload.campaignPackage);
  if (campaign.schemaVersion !== 2 || campaign.id !== event.payload.campaignId
    || campaign.ruleset.id !== event.payload.ruleset.id || campaign.ruleset.version !== event.payload.ruleset.version) {
    throw new Error("Pinned adventure kit does not match the run");
  }
  const { kit } = campaign;
  const topology = kit.topologies.find(({ id }) => id === event.payload.topologyId);
  if (!topology) throw new Error(`Unknown topology: ${event.payload.topologyId}`);
  return { ...initialStateV1(event), sceneWorld: createSceneWorld(topology, kit) };
}

export function createSceneWorld(topology: Topology, kit: Pick<Kit, "npcs" | "clues" | "complications">): SceneWorld {
  return {
    topology,
    scenes: new Map(topology.scenes.map((scene) => [scene.id, {
      definition: scene,
      features: new Map(scene.features.map((feature) => [feature.id, { ...feature, state: feature.initialState }])),
      clocks: new Map((scene.clocks ?? []).map((clock) => [clock.id, { ...clock, progress: 0 }])),
      consequences: [],
    }])),
    npcs: new Map(kit.npcs.map((npc) => [npc.id, { ...npc, disposition: "neutral", utterances: [] }])),
    clues: new Map(kit.clues.map((clue) => [clue.id, { definition: clue, discoveries: [] }])),
    complications: new Map(kit.complications.map((complication) => [complication.id, complication])),
    visits: new Map(),
    checkHelp: new Map(),
  };
}

function reachableExits(world: SceneWorld, visits: readonly Visit[], sceneId: string): Route[] {
  const used = new Set(visits.map(({ routeId }) => routeId));
  return world.topology.routes.filter((route) => route.from === sceneId && route.requires.every((id) => used.has(id)));
}

/** Engine-side scene view. Audience filtering and adjudication of each exit's method belong to callers. */
export function projectScene(state: Projection, sessionId: string) {
  const world = state.sceneWorld;
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const scene = sceneId ? world?.scenes.get(sceneId) : undefined;
  if (!world || !scene) return;
  const visits = world.visits.get(sessionId) ?? [];
  return {
    id: scene.definition.id, name: scene.definition.name, regionId: scene.definition.regionId,
    x: scene.definition.x, y: scene.definition.y, question: scene.definition.question,
    sensoryFrame: scene.definition.sensoryFrame, terminal: scene.definition.terminal ?? false,
    features: scene.features,
    clocks: scene.clocks,
    consequences: scene.consequences,
    npcs: new Map(scene.definition.npcIds.map((id) => {
      const npc = world.npcs.get(id)!;
      return [id, { ...npc, utterances: npc.utterances.filter((entry) =>
        entry.sceneId === sceneId && entry.sessionId === sessionId) }];
    })),
    clues: new Map([...world.clues.values()].flatMap(({ definition, discoveries }) => {
      const local = discoveries.filter((entry) => entry.sceneId === sceneId && entry.sessionId === sessionId);
      return local.length ? [[definition.id, { fact: definition.fact, discoveries: local }] as const] : [];
    })),
    reachableExits: reachableExits(world, visits, scene.definition.id),
  };
}

function discoveryFor(world: SceneWorld, clueId: string, discovery: Discovery) {
  const clue = world.clues.get(clueId);
  if (!clue?.definition.discoveries.some((route) => route.topologyId === world.topology.id
    && route.sceneId === discovery.sceneId && route.method === discovery.method
    && (route.method === "ask" ? route.npcId : route.featureId) === discovery.sourceId)) {
    throw new Error(`No authored discovery for clue ${clueId} from ${discovery.sourceId} in ${discovery.sceneId}`);
  }
  return clue.discoveries;
}

export function applySceneEvent(state: Projection, event: SceneEvent) {
  const world = state.sceneWorld!;
  const { seq, sessionId, actor, payload: { sceneId, cause } } = event;
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${seq}`);
  if (cause.eventSeq !== undefined && cause.eventSeq >= seq) {
    throw new Error(`Consequence source event must precede event ${seq}`);
  }
  const scene = world.scenes.get(sceneId);
  if (!scene) throw new Error(`Unknown scene: ${sceneId}`);
  const provenance = { seq, sessionId, actor, cause };
  const session = state.sessions.get(sessionId) ?? { sceneId: null, initiative: [] };
  const visits = world.visits.get(sessionId) ?? [];
  const last = visits.at(-1);
  if (event.type !== "scene_entered" && session.sceneId !== sceneId) {
    throw new Error(`Scene ${sceneId} is not the active scene for session ${sessionId}`);
  }
  switch (event.type) {
    case "scene_entered": {
      const { routeId } = event.payload;
      if (!last) {
        if (sceneId !== world.topology.entrySceneId || routeId !== undefined) {
          throw new Error(`Session must start at entry scene ${world.topology.entrySceneId}`);
        }
      } else if (routeId !== undefined) {
        if (!reachableExits(world, visits, last.sceneId).some((route) => route.id === routeId && route.to === sceneId)) {
          throw new Error(`Route ${routeId} is not a reachable exit from ${last.sceneId} to ${sceneId}`);
        }
      } else if (last.sceneId !== sceneId || !last.exited) {
        throw new Error("Scene entry requires a reachable exit or re-entry into the last exited scene");
      }
      if (last && !last.exited) last.exited = provenance;
      visits.push({ sceneId, ...(routeId !== undefined && { routeId }), entered: provenance });
      world.visits.set(sessionId, visits);
      session.sceneId = sceneId;
      break;
    }
    case "scene_exited":
      last!.exited = provenance;
      session.sceneId = null;
      break;
    case "feature_transitioned": {
      const { featureId, transitionId } = event.payload;
      const feature = scene.features.get(featureId);
      const transition = feature?.transitions?.find(({ id }) => id === transitionId);
      if (!feature || !transition) throw new Error(`Unknown transition ${transitionId} for Feature ${featureId}`);
      if (feature.state !== transition.from) {
        throw new Error(`Cannot apply transition ${transitionId} from Feature state ${feature.state}`);
      }
      feature.state = transition.to;
      feature.changedBy = provenance;
      break;
    }
    case "clue_revealed": {
      const { clueId, method, sourceId, recipients } = event.payload;
      const discovery = { ...provenance, sceneId, method, sourceId, recipients };
      discoveryFor(world, clueId, discovery).push(discovery);
      break;
    }
    case "npc_disposition_changed":
    case "npc_utterance": {
      const { npcId } = event.payload;
      const npc = scene.definition.npcIds.includes(npcId) ? world.npcs.get(npcId) : undefined;
      if (!npc) throw new Error(`NPC ${npcId} is not present in scene ${sceneId}`);
      if (event.type === "npc_disposition_changed") {
        npc.disposition = event.payload.disposition;
        npc.changedBy = provenance;
      } else {
        const { gist, disclosures, recipients } = event.payload;
        const discovery = { ...provenance, sceneId, method: "ask" as const, sourceId: npcId, recipients };
        const records = disclosures.map((clueId) => discoveryFor(world, clueId, discovery));
        for (const discoveries of records) discoveries.push(discovery);
        npc.utterances.push({ ...provenance, sceneId, gist, disclosures, recipients });
      }
      break;
    }
    case "clock_advanced": {
      const { clockId, amount } = event.payload;
      const clock = scene.clocks.get(clockId);
      if (!clock) throw new Error(`Unknown clock ${clockId} in scene ${sceneId}`);
      if (amount > clock.segments - clock.progress) throw new Error(`Clock ${clockId} has fewer than ${amount} segments remaining`);
      clock.progress += amount;
      clock.advancedBy = provenance;
      if (clock.progress === clock.segments) {
        clock.filledBy = provenance;
        scene.consequences.push({ ...world.complications.get(clock.onFillComplicationId)!, clockId, triggeredBy: provenance });
      }
      break;
    }
  }
  state.sessions.set(sessionId, session);
  state.seq = seq;
}
