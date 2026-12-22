import type { CanonEvent } from "./events.js";
import type { Projection } from "./projections.js";
import { sceneState } from "./scenes.js";
import type { SceneWorld } from "./scenes.js";

type SceneCreated = Extract<CanonEvent, { type: "scene_created" }>;
type SceneRevised = Extract<CanonEvent, { type: "scene_revised" }>;
type LocationCreated = Extract<CanonEvent, { type: "location_created" }>;
type Scene = SceneWorld["topology"]["scenes"][number];
type Feature = Scene["features"][number];

function authoringWorld(state: Projection, event: SceneCreated | SceneRevised | LocationCreated) {
  const world = state.sceneWorld;
  if (!world) throw new Error("Scene authoring requires an adventure kit");
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  return world;
}

function checkNpcs(world: SceneWorld, npcIds: readonly string[], present: readonly string[] = []) {
  const unknown = npcIds.find((id) => !world.npcs.has(id));
  if (unknown) throw new Error(`Unknown NPC: ${unknown}`);
  const all = [...present, ...npcIds];
  if (new Set(all).size !== all.length) throw new Error("An NPC can be listed in a scene only once");
}

function checkFeatures(features: readonly Feature[], existing: Iterable<string> = []) {
  const ids = new Set(existing);
  for (const { id, initialState, states, transitions = [] } of features) {
    if (ids.has(id)) throw new Error(`Feature ${id} already exists in the scene`);
    ids.add(id);
    if (new Set(states).size !== states.length || !states.includes(initialState)) {
      throw new Error(`Feature ${id} must start in one of its distinct states`);
    }
    if (new Set(transitions.map((transition) => transition.id)).size !== transitions.length) {
      throw new Error(`Feature ${id} repeats a transition id`);
    }
    const loose = transitions.find(({ from, to }) => from === to || !states.includes(from) || !states.includes(to));
    if (loose) throw new Error(`Feature ${id} transition ${loose.id} must join two of its states`);
  }
}

/** Pressure cues the Game Master adds become cue moves the Director can draw when the scene stalls. */
function cueMoves(seq: number, cues: readonly string[]) {
  return cues.map((cue, index) => ({ id: `cue-${seq}-${index + 1}`, kind: "cue" as const, cue }));
}

type NewScene = Omit<SceneCreated["payload"], "locationId" | "reason">;

function checkNewScene(world: SceneWorld, { sceneId, npcIds = [], features = [] }: NewScene) {
  if (world.scenes.has(sceneId)) throw new Error(`Scene ${sceneId} already exists`);
  checkNpcs(world, npcIds);
  checkFeatures(features);
}

function addScene(world: SceneWorld, seq: number, locationId: string, {
  sceneId, name, question, sensoryFrame, description, mood, gmNotes, npcIds = [], features = [], pressureCues = [],
}: NewScene) {
  const { regionId, x, y } = world.atlas.locations.get(locationId)!.definition;
  const definition: Scene = {
    id: sceneId, name, regionId, x, y, question, npcIds, features, locationId,
    ...(sensoryFrame && { sensoryFrame }), ...(description && { description }), ...(mood && { mood }),
    ...(gmNotes && { gmNotes }), ...(pressureCues.length && { pressureMoves: cueMoves(seq, pressureCues) }),
  };
  world.scenes.set(sceneId, sceneState(definition));
  world.atlas.sceneLocation.set(sceneId, locationId);
}

/** Adds an improvised scene to a location. It stays off the map until a location scene change makes it current. */
export function applySceneCreated(state: Projection, event: SceneCreated) {
  const world = authoringWorld(state, event);
  const { locationId } = event.payload;
  checkNewScene(world, event.payload);
  if (!world.atlas.locations.has(locationId)) throw new Error(`Unknown location: ${locationId}`);
  addScene(world, event.seq, locationId, event.payload);
  state.seq = event.seq;
}

/**
 * Adds a place off the authored map with its opening scene, joined both ways to the place it is reached from: a
 * connection on the map, and travel routes from each of that place's authored scenes and back. It may be at most one
 * danger tier harder than where it is reached from.
 */
export function applyLocationCreated(state: Projection, event: LocationCreated) {
  const world = authoringWorld(state, event);
  const { atlas, topology } = world;
  const { locationId, name, fromLocationId, connection, travelHours, dangerTier, scene } = event.payload;
  const from = atlas.locations.get(fromLocationId);
  if (!from) throw new Error(`Unknown location: ${fromLocationId}`);
  if (atlas.locations.has(locationId)) throw new Error(`Location ${locationId} already exists`);
  const fromTier = from.definition.dangerTier ?? 1;
  if (dangerTier > fromTier + 1) {
    throw new Error(`A place reached from ${fromLocationId} (danger tier ${fromTier}) can be danger tier ${fromTier + 1} at most`);
  }
  checkNewScene(world, scene);
  const exits = new Set([from.definition.initialSceneId,
    ...topology.scenes.filter(({ id }) => atlas.sceneLocation.get(id) === fromLocationId).map(({ id }) => id)]);
  const routes = [...exits].map((exit) => ({ id: `${exit}__${scene.sceneId}`, from: exit, to: scene.sceneId }));
  routes.push({ id: `${scene.sceneId}__${fromLocationId}`, from: scene.sceneId, to: from.definition.initialSceneId });
  const taken = routes.find(({ id }) => topology.routes.some((route) => route.id === id));
  if (taken) throw new Error(`Route ${taken.id} already exists`);
  const connectionId = `${fromLocationId}__${locationId}`;
  if (atlas.connections.some(({ id }) => id === connectionId)) throw new Error(`Connection ${connectionId} already exists`);
  const { regionId, x, y } = from.definition;
  atlas.locations.set(locationId, {
    definition: { id: locationId, name, regionId, x: x + 0.5, y: y + 0.5, initialSceneId: scene.sceneId, dangerTier },
    currentSceneId: scene.sceneId,
  });
  atlas.connections.push({ id: connectionId, between: [fromLocationId, locationId], kind: connection, ...(travelHours && { travelHours }) });
  world.topology = { ...topology, routes: [...topology.routes, ...routes.map((route) => ({ ...route, method: "travel" as const, requires: [] }))] };
  addScene(world, event.seq, locationId, scene);
  state.seq = event.seq;
}

/** Rewrites a scene's text and adds NPCs, features and pressure cues to it; nothing authored is removed. */
export function applySceneRevised(state: Projection, event: SceneRevised) {
  const world = authoringWorld(state, event);
  const { sceneId, set = {}, addNpcIds = [], addFeatures = [], addPressureCues = [] } = event.payload;
  const scene = world.scenes.get(sceneId);
  if (!scene) throw new Error(`Unknown scene: ${sceneId}`);
  if (!Object.keys(set).length && !addNpcIds.length && !addFeatures.length && !addPressureCues.length) {
    throw new Error("A scene revision must change something");
  }
  checkNpcs(world, addNpcIds, scene.definition.npcIds);
  checkFeatures(addFeatures, scene.features.keys());
  const { definition } = scene;
  scene.definition = {
    ...definition, ...set,
    npcIds: [...definition.npcIds, ...addNpcIds],
    features: [...definition.features, ...addFeatures],
    ...(addPressureCues.length && {
      pressureMoves: [...definition.pressureMoves ?? [], ...cueMoves(event.seq, addPressureCues)],
    }),
  };
  for (const feature of addFeatures) scene.features.set(feature.id, { ...feature, state: feature.initialState });
  state.seq = event.seq;
}
