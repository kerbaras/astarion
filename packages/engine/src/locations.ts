import { isDeepStrictEqual } from "node:util";
import { locationGraph } from "@astarion/package-schema";
import type {
  CampaignPackageV2, KitConnection, KitEntity, KitLocation, SceneCondition, SceneTrigger,
} from "@astarion/package-schema";
import type { CanonEvent, EntityMoveCause, EventContext, LocationSceneCause, Navigation } from "./events.js";
import type { Projection } from "./projections.js";
import { characterSheetSchema } from "./rulesets/d20/schemas.js";
import type { SceneWorld } from "./scenes.js";

type Topology = CampaignPackageV2["kit"]["topologies"][number];
type LocationSceneChanged = Extract<CanonEvent, { type: "location_scene_changed" }>;
type EntityMoved = Extract<CanonEvent, { type: "entity_moved" }>;

export type LocationState = {
  definition: KitLocation;
  currentSceneId: string;
  changedBy?: Pick<LocationSceneChanged, "seq" | "sessionId" | "actor"> & { cause: LocationSceneCause };
};

/** Where a roaming entity is now, and the event that last put it there. */
export type EntityState = {
  definition: KitEntity;
  locationId: string;
  movedBy?: { seq: number; cause: EntityMoveCause };
};

/** Replayed map state: stable locations, their current scenes, connections and the kit's scene triggers. */
export type Atlas = {
  /** False when the kit predates locations and the graph was derived from its scenes and routes. */
  authored: boolean;
  locations: Map<string, LocationState>;
  connections: KitConnection[];
  sceneTriggers: SceneTrigger[];
  sceneLocation: Map<string, string>;
  firedTriggers: Map<string, number>;
  entities: Map<string, EntityState>;
};

/** A connection seen from one end, with whether canon meets its requirements now. */
export type LocationExit = { connection: KitConnection; toLocationId: string; open: boolean };

export function createAtlas(topology: Topology): Atlas {
  const graph = locationGraph(topology);
  return {
    authored: graph.authored,
    locations: new Map(graph.locations.map((definition) => [definition.id,
      { definition, currentSceneId: definition.initialSceneId }])),
    connections: graph.connections,
    sceneTriggers: graph.sceneTriggers,
    sceneLocation: graph.sceneLocation,
    firedTriggers: new Map(),
    entities: new Map(graph.entities.map((definition) => [definition.id,
      { definition, locationId: definition.initialLocationId }])),
  };
}

export function sceneLocation(world: SceneWorld, sceneId: string): LocationState | undefined {
  const locationId = world.atlas.sceneLocation.get(sceneId);
  return locationId === undefined ? undefined : world.atlas.locations.get(locationId);
}

/** Where a party heading for `sceneId` actually arrives: whatever is happening at that scene's location now. */
export function arrivalSceneId(world: SceneWorld, sceneId: string): string {
  return sceneLocation(world, sceneId)?.currentSceneId ?? sceneId;
}

/** Sessions whose party, or a hero it left behind, stands in `locationId`. */
export function sessionsAtLocation(state: Projection, locationId: string): string[] {
  const world = state.sceneWorld;
  if (!world) return [];
  const here = (sceneId: string | null | undefined) => sceneId != null && world.atlas.sceneLocation.get(sceneId) === locationId;
  return [...state.sessions].filter(([, session]) =>
    here(session.sceneId) || [...session.leftBehind?.values() ?? []].some(here)).map(([id]) => id);
}

export function conditionHolds(state: Projection, condition: SceneCondition): boolean {
  const world = state.sceneWorld;
  if (!world) return false;
  switch (condition.type) {
    case "feature_state":
      return world.scenes.get(condition.sceneId)?.features.get(condition.featureId)?.state === condition.state;
    case "clue_discovered":
      return (world.clues.get(condition.clueId)?.discoveries.length ?? 0) > 0;
    case "prop_held": {
      const holder = world.clues.get(condition.clueId)?.handoffs?.at(-1)?.toId;
      return holder !== undefined && state.party.has(holder);
    }
    case "deal_struck":
      return world.npcs.get(condition.npcId)?.utterances.some(({ response }) =>
        response?.kind === "deal" && response.offerId === condition.offerId) ?? false;
    case "npc_disposition":
      return world.npcs.get(condition.npcId)?.disposition === condition.disposition;
    case "clock_filled": {
      const clock = world.scenes.get(condition.sceneId)?.clocks.get(condition.clockId);
      return clock !== undefined && clock.progress >= clock.segments;
    }
    case "scene_visited":
      return [...world.visits.values()].some((visits) => visits.some(({ sceneId }) => sceneId === condition.sceneId));
    case "quest_flag":
      return state.world.quests.has(condition.questId)
        && (condition.flag === undefined || isDeepStrictEqual(state.world.quests.get(condition.questId), condition.flag));
    case "item_held":
      return [...state.party.values()].some(({ inventory }) => (inventory.get(condition.itemId) ?? 0) > 0);
    case "location_scene":
      return world.atlas.locations.get(condition.locationId)?.currentSceneId === condition.sceneId;
  }
}

/**
 * After the last standing hero escapes a fight, the survivors still have to travel out through the exit they fled by;
 * until then the scene they fled must stay put. Heroes who fled a fight the others won, or a party that scattered
 * through different exits and so stays, do not hold it.
 */
function retreatPending(state: Projection, sessionId: string) {
  const { escapePositions, leftBehind } = state.sessions.get(sessionId) ?? {};
  if (!escapePositions?.size || new Set([...escapePositions.values()].map(({ exitId }) => exitId)).size > 1) return false;
  return [...state.party].every(([id, { sheet }]) => {
    if (leftBehind?.has(id) || escapePositions.has(id)) return true;
    const parsed = characterSheetSchema.safeParse(sheet);
    return parsed.success && (parsed.data.hp <= 0 || parsed.data.caido);
  });
}

function fightingAt(state: Projection, locationId: string) {
  return sessionsAtLocation(state, locationId).some((id) => state.sessions.get(id)?.combat || retreatPending(state, id));
}

/** Kit triggers whose conditions now hold and that would change their location's scene, in kit order. */
export function dueSceneTriggers(state: Projection): SceneTrigger[] {
  const atlas = state.sceneWorld?.atlas;
  if (!atlas) return [];
  return atlas.sceneTriggers.filter((trigger) => !atlas.firedTriggers.has(trigger.id)
    && atlas.locations.get(trigger.setScene.locationId)?.currentSceneId !== trigger.setScene.sceneId
    && !fightingAt(state, trigger.setScene.locationId)
    && trigger.when.every((condition) => conditionHolds(state, condition)));
}

export function sceneTriggerEvent(state: Projection, trigger: SceneTrigger, context: EventContext) {
  const { locationId, sceneId } = trigger.setScene;
  return {
    ...context, seq: state.seq + 1, rng: [], type: "location_scene_changed" as const,
    payload: {
      locationId, fromSceneId: state.sceneWorld!.atlas.locations.get(locationId)!.currentSceneId, toSceneId: sceneId,
      cause: { kind: "trigger" as const, triggerId: trigger.id },
    },
  };
}

/** Builds the payload for an agent-proposed off-screen scene switch; the reducer validates it. */
export function proposedSceneChange(state: Projection, locationId: string, sceneId: string, reason: string) {
  const location = state.sceneWorld?.atlas.locations.get(locationId);
  if (!location) throw new Error(`Unknown location: ${locationId}`);
  return {
    locationId, fromSceneId: location.currentSceneId, toSceneId: sceneId,
    cause: { kind: "proposal" as const, reason },
  };
}

/** Builds the payload for moving a roaming entity; the reducer validates it. */
export function entityMove(state: Projection, entityId: string, toLocationId: string, cause: EntityMoveCause) {
  const entity = state.sceneWorld?.atlas.entities.get(entityId);
  if (!entity) throw new Error(`Unknown entity: ${entityId}`);
  return { entityId, fromLocationId: entity.locationId, toLocationId, cause };
}

/** The connections leaving `locationId`, honoring one-way edges; hidden ones are included for the GM side only. */
export function locationExits(state: Projection, locationId: string): LocationExit[] {
  const atlas = state.sceneWorld?.atlas;
  if (!atlas) return [];
  return atlas.connections.flatMap((connection) => {
    const [from, to] = connection.between;
    const toLocationId = from === locationId ? to : !connection.oneWay && to === locationId ? from : undefined;
    if (toLocationId === undefined) return [];
    return [{ connection, toLocationId, open: (connection.requires ?? []).every((entry) => conditionHolds(state, entry)) }];
  });
}

export function navigationExitOpen(state: Projection, sessionId: string, { connection, open }: LocationExit): boolean {
  if (!open) return false;
  const requirements = connection.requires ?? [];
  if ((connection.hidden || connection.kind === "hidden_passage") && !requirements.length) return false;
  return requirements.every((condition) => condition.type !== "clue_discovered"
    || state.sceneWorld?.clues.get(condition.clueId)?.discoveries.some((entry) => entry.sessionId === sessionId));
}

export function navigationPathOpen(state: Projection, sessionId: string, from: string | undefined, to: string | undefined,
  { fromLocationId, connectionIds }: Navigation): boolean {
  if (from !== fromLocationId || !to || from === to) return false;
  let at = from;
  const visited = new Set([at]);
  for (const id of connectionIds) {
    const exit = locationExits(state, at).find(({ connection }) => connection.id === id);
    if (!exit || visited.has(exit.toLocationId) || !navigationExitOpen(state, sessionId, exit)) return false;
    at = exit.toLocationId;
    visited.add(at);
  }
  return at === to;
}

export function applyLocationSceneChange(state: Projection, event: LocationSceneChanged) {
  const world = state.sceneWorld;
  if (!world) throw new Error("Location scenes require an adventure kit");
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  const { locationId, fromSceneId, toSceneId, cause } = event.payload;
  const location = world.atlas.locations.get(locationId);
  if (!location) throw new Error(`Unknown location: ${locationId}`);
  if (location.currentSceneId !== fromSceneId) {
    throw new Error(`Location ${locationId} is at scene ${location.currentSceneId}, not ${fromSceneId}`);
  }
  if (world.atlas.sceneLocation.get(toSceneId) !== locationId) {
    throw new Error(`Scene ${toSceneId} does not belong to location ${locationId}`);
  }
  if (toSceneId === fromSceneId) throw new Error(`Location ${locationId} is already at scene ${toSceneId}`);
  if (cause.kind === "trigger") {
    const trigger = world.atlas.sceneTriggers.find(({ id }) => id === cause.triggerId);
    if (!trigger) throw new Error(`Unknown scene trigger: ${cause.triggerId}`);
    if (!dueSceneTriggers(state).includes(trigger)) throw new Error(`Scene trigger ${trigger.id} is not due`);
    if (trigger.setScene.locationId !== locationId || trigger.setScene.sceneId !== toSceneId) {
      throw new Error(`Scene trigger ${trigger.id} sets ${trigger.setScene.locationId} to ${trigger.setScene.sceneId}`);
    }
    world.atlas.firedTriggers.set(trigger.id, event.seq);
  } else if (sessionsAtLocation(state, locationId).length) {
    throw new Error(`Location ${locationId} is on-screen; only off-screen scene changes can be proposed`);
  }
  const { seq, actor } = event;
  location.currentSceneId = toSceneId;
  location.changedBy = { seq, sessionId: event.sessionId, actor, cause };
  for (const [sessionId, session] of state.sessions) {
    for (const [heroId, at] of session.leftBehind ?? []) if (at === fromSceneId) session.leftBehind!.set(heroId, toSceneId);
    if (session.sceneId !== fromSceneId) continue;
    const provenance = { seq, sessionId, actor, cause: { sourceId: locationId } };
    const visits = world.visits.get(sessionId) ?? [];
    const last = visits.at(-1);
    if (last && !last.exited) last.exited = provenance;
    visits.push({ sceneId: toSceneId, ...(last?.routeId && { routeId: last.routeId }), entered: provenance });
    world.visits.set(sessionId, visits);
    world.actions.delete(sessionId);
    session.sceneId = toSceneId;
    delete session.escapePositions;
    const director = world.director.get(sessionId);
    director?.scenes.set(toSceneId, { stalled: 0, progressCursor: seq });
    if (director) delete director.invitation;
  }
  state.seq = seq;
}

export function applyEntityMove(state: Projection, event: EntityMoved) {
  const atlas = state.sceneWorld?.atlas;
  if (!atlas) throw new Error("Roaming entities require an adventure kit");
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  const { entityId, fromLocationId, toLocationId, cause } = event.payload;
  const entity = atlas.entities.get(entityId);
  if (!entity) throw new Error(`Unknown entity: ${entityId}`);
  if (entity.locationId !== fromLocationId) throw new Error(`Entity ${entityId} is at ${entity.locationId}, not ${fromLocationId}`);
  if (!atlas.locations.has(toLocationId)) throw new Error(`Unknown location: ${toLocationId}`);
  if (toLocationId === fromLocationId) throw new Error(`Entity ${entityId} is already at ${toLocationId}`);
  if (cause.kind === "proposal" && cause.navigation
    && !navigationPathOpen(state, event.sessionId, fromLocationId, toLocationId, cause.navigation)) {
    throw new Error("Navigation path is not open");
  }
  entity.locationId = toLocationId;
  entity.movedBy = { seq: event.seq, cause };
  state.seq = event.seq;
}
