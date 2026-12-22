import { SPAWN_PRICE_BANDS } from "./events.js";
import type { CanonEvent, Spawn } from "./events.js";
import type { Projection } from "./projections.js";
import { DEFEATED_DISPOSITION } from "./scenes.js";
import type { SceneWorld } from "./scenes.js";

type ContentSpawned = Extract<CanonEvent, { type: "content_spawned" }>;

/** Why the engine would refuse this spawn: an unknown or defeated NPC, a reused item id, or a price outside its band. */
export function spawnBlocker(world: SceneWorld, spawn: Spawn): string | undefined {
  const npc = world.npcs.get(spawn.npcId);
  if (!npc) return `Unknown NPC: ${spawn.npcId}`;
  if (npc.disposition === DEFEATED_DISPOSITION) return `NPC ${spawn.npcId} is defeated`;
  const taken = new Set([...world.npcs.values()].flatMap(({ wares, loot }) =>
    [...wares ?? [], ...loot?.filter((entry) => entry.kind === "item") ?? []].map(({ id }) => id)));
  const ids = spawn.kind === "stock" ? spawn.wares.map(({ id }) => id) : [spawn.item.id];
  for (const id of ids) {
    if (taken.has(id)) return `Item id ${id} already exists`;
    taken.add(id);
  }
  if (spawn.kind !== "stock") return;
  for (const { id, price, category } of spawn.wares) {
    const [min, max] = SPAWN_PRICE_BANDS[category];
    if (price < min || price > max) return `${id} costs ${price} po, outside the ${category} band of ${min}-${max} po`;
  }
}

/** Applies goods or an object the Game Master invented, within the engine's bounds, so it lasts like authored content. */
export function applyContentSpawned(state: Projection, event: ContentSpawned) {
  const world = state.sceneWorld;
  if (!world) throw new Error("Spawning content requires an adventure kit");
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  const spawn = event.payload;
  const blocker = spawnBlocker(world, spawn);
  if (blocker) throw new Error(blocker);
  const npc = world.npcs.get(spawn.npcId)!;
  if (spawn.kind === "stock") {
    npc.wares = [...npc.wares ?? [], ...spawn.wares.map(({ id, name, price }) => ({ id, name, price }))];
  } else {
    npc.loot = [...npc.loot ?? [], { kind: "item", ...spawn.item }];
  }
  state.seq = event.seq;
}
