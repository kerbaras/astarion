import { SPAWN_PRICE_BANDS } from "./events.js";
import type { CanonEvent, CreateLocation, Spawn } from "./events.js";
import type { Projection } from "./projections.js";
import { MONSTER_RANK_IDS } from "./rulesets/d20/constants.js";
import { applyLocationCreated } from "./scene-authoring.js";
import { DEFEATED_DISPOSITION } from "./scenes.js";
import type { SceneWorld } from "./scenes.js";
import { rulesetFor } from "./system-registry.js";

type ContentSpawned = Extract<CanonEvent, { type: "content_spawned" }>;
type CreatureSpawn = Extract<Spawn, { kind: "npc" | "monster" }>;

/** The danger tier of the place a scene belongs to; a place the kit left unrated is tier 1. */
export function dangerTier(world: SceneWorld, sceneId: string): number {
  const locationId = world.atlas.sceneLocation.get(sceneId);
  return (locationId === undefined ? undefined : world.atlas.locations.get(locationId)?.definition.dangerTier) ?? 1;
}

/**
 * What a monster spawned in this scene may be under its place's danger tier: on the d20 table a rank (E at tier 1 up to
 * A at tier 5; S is only ever authored), else an entry of the rules' bestiary. A table whose creatures are all one
 * generic stat block takes any monster, and one with no creature stat blocks takes none.
 */
export function spawnableMonsters(state: Projection, sceneId: string) {
  const tier = dangerTier(state.sceneWorld!, sceneId);
  const table = rulesetFor(state.run.ruleset)?.system?.table;
  if (!table) return { tier, ranks: MONSTER_RANK_IDS.slice(0, tier) };
  if (table.bestiary) return { tier, monsters: table.bestiary.filter((entry) => entry.tier <= tier).map(({ id, name }) => ({ id, name })) };
  return { tier, generic: Boolean(table.creature) };
}

function creatureBlocker(state: Projection, world: SceneWorld, spawn: CreatureSpawn): string | undefined {
  if (!world.scenes.has(spawn.sceneId)) return `Unknown scene: ${spawn.sceneId}`;
  if (world.npcs.has(spawn.npc.id) || state.party.has(spawn.npc.id)) return `${spawn.npc.id} already exists`;
  if (spawn.kind === "npc") {
    return rulesetFor(state.run.ruleset)?.system?.table?.bestiary?.some(({ id }) => id === spawn.npc.id)
      ? `${spawn.npc.id} is a bestiary creature, so it spawns as a monster within its place's danger tier` : undefined;
  }
  const { tier, ranks, monsters, generic } = spawnableMonsters(state, spawn.sceneId);
  if (ranks) {
    if (spawn.monsterId) return `This table fights by rank, not with a bestiary entry like ${spawn.monsterId}`;
    return spawn.rank && !ranks.includes(spawn.rank)
      ? `A rank ${spawn.rank} monster is beyond danger tier ${tier}, which allows rank ${ranks.at(-1)} at most` : undefined;
  }
  if (spawn.rank) return "Only the d20 table gives monsters a rank";
  if (monsters) {
    if (!spawn.monsterId) return "A monster needs a monsterId from the bestiary";
    return monsters.some(({ id }) => id === spawn.monsterId)
      ? undefined : `${spawn.monsterId} is not in the bestiary up to danger tier ${tier}`;
  }
  if (!generic) return "This table has no stat blocks for monsters";
  return spawn.monsterId ? `This table has no bestiary to take ${spawn.monsterId} from` : undefined;
}

/**
 * Why the engine would refuse this spawn: an unknown or defeated NPC, a reused id, a price outside its band, or a
 * monster stronger than its place's danger tier allows.
 */
export function spawnBlocker(state: Projection, spawn: Spawn): string | undefined {
  const world = state.sceneWorld;
  if (!world) return "Spawning content requires an adventure kit";
  if (spawn.kind === "npc" || spawn.kind === "monster") return creatureBlocker(state, world, spawn);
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

/** Applies goods, an object, a person or a monster the Game Master invented, within the engine's bounds, so it lasts like authored content. */
export function applyContentSpawned(state: Projection, event: ContentSpawned) {
  const world = state.sceneWorld;
  if (!world) throw new Error("Spawning content requires an adventure kit");
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  const spawn = event.payload;
  const blocker = spawnBlocker(state, spawn);
  if (blocker) throw new Error(blocker);
  if (spawn.kind === "npc" || spawn.kind === "monster") {
    const monster = spawn.kind === "monster" ? spawn : undefined;
    const ranks = monster && spawnableMonsters(state, spawn.sceneId).ranks;
    const rank = ranks && (monster.rank ?? ranks.at(-1));
    world.npcs.set(spawn.npc.id, {
      ...spawn.npc, offers: [], disposition: monster ? "hostile" : "neutral", utterances: [],
      ...(rank && { rank }), ...(monster?.monsterId && { monsterId: monster.monsterId }),
    });
    const scene = world.scenes.get(spawn.sceneId)!;
    scene.definition = { ...scene.definition, npcIds: [...scene.definition.npcIds, spawn.npc.id] };
  } else {
    const npc = world.npcs.get(spawn.npcId)!;
    if (spawn.kind === "stock") {
      npc.wares = [...npc.wares ?? [], ...spawn.wares.map(({ id, name, price }) => ({ id, name, price }))];
    } else {
      npc.loot = [...npc.loot ?? [], { kind: "item", ...spawn.item }];
    }
  }
  state.seq = event.seq;
}

/**
 * The projection once a plan's new places and spawns exist, so what the plan does with them (a monster spawned in a new
 * place, an ambush by it) can be checked before anything commits. Throws what the engine would refuse.
 */
export function withPlannedContent(state: Projection, places: readonly CreateLocation[], spawns: readonly Spawn[]): Projection {
  if (!state.sceneWorld || (!places.length && !spawns.length)) return state;
  const draft = { ...state, sceneWorld: structuredClone(state.sceneWorld) };
  const envelope = { seq: state.seq, sessionId: "plan", actor: "plan", rng: [] };
  for (const payload of places) applyLocationCreated(draft, { ...envelope, type: "location_created", payload });
  for (const payload of spawns) applyContentSpawned(draft, { ...envelope, type: "content_spawned", payload });
  return { ...draft, seq: state.seq };
}
