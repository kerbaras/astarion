import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { isDeepStrictEqual } from "node:util";
import type { WorldGenerated } from "./events.js";
import type { Projection } from "./projections.js";
import { draw } from "./rng.js";
import type { Draw } from "./rng.js";
import { createSceneWorld } from "./scenes.js";

type Kit = CampaignPackageV2["kit"];

function resolveWorld(kit: Kit, topologyId: string | undefined, next: (bound: number) => number): WorldGenerated["payload"] {
  function pick<T>(options: readonly T[]): T {
    return options.length === 1 ? options[0] : options[next(options.length) - 1];
  }
  const topology = topologyId === undefined ? pick(kit.topologies) : kit.topologies.find(({ id }) => id === topologyId);
  if (!topology) throw new Error(`Unknown topology: ${topologyId}`);
  const npcIds = new Set(topology.scenes.flatMap((scene) => scene.npcIds));
  const regionIds = new Set(topology.scenes.map(({ regionId }) => regionId));
  const objectives = kit.objectives.filter((objective) => objective.topologyId === topology.id);
  const twists = kit.twists.filter((twist) => twist.topologyId === topology.id);
  const bosses = kit.bosses.filter(({ npcId }) => npcIds.has(npcId));
  const objectiveId = pick(objectives).id;
  const twistId = twists.length ? pick(twists).id : undefined;
  const bossId = bosses.length ? pick(bosses).id : undefined;
  const paletteIds = kit.regions.flatMap(({ id }) => {
    if (!regionIds.has(id)) return [];
    const palettes = kit.palettes.filter(({ regionId }) => regionId === id);
    return palettes.length ? [pick(palettes).id] : [];
  });
  const complications = kit.complications.filter(({ topologyId }) => topologyId === topology.id);
  const complicationIds = topology.scenes.flatMap((scene) => {
    const required = new Set((scene.clocks ?? []).map(({ onFillComplicationId }) => onFillComplicationId));
    const optional = complications.filter(({ id, sceneId }) => sceneId === scene.id && !required.has(id));
    return [...required, ...(optional.length ? [pick(optional).id] : [])];
  });
  return {
    topology, objectiveId, ...(twistId !== undefined && { twistId }), ...(bossId !== undefined && { bossId }), paletteIds,
    npcIds: [...npcIds],
    clueIds: kit.clues.filter(({ discoveries }) => discoveries.some((d) => d.topologyId === topology.id)).map(({ id }) => id),
    complicationIds,
  };
}

export function generateWorld(kit: Kit, seed: number, topologyId?: string) {
  const rng: Draw[] = [];
  const payload = resolveWorld(kit, topologyId, (bound) => {
    const picked = draw(seed, rng.length, bound);
    rng.push(picked);
    return picked.value;
  });
  return { payload, rng };
}

export function applyGeneratedWorld(state: Projection, event: WorldGenerated) {
  const { run } = state;
  if (run.runtimeVersion !== 3) throw new Error("Generated worlds require a runtime 3 run header");
  const campaign = parseAdventurePackage(run.campaignPackage);
  if (campaign.schemaVersion !== 2 || campaign.id !== run.campaignId
    || campaign.ruleset.id !== run.ruleset.id || campaign.ruleset.version !== run.ruleset.version) {
    throw new Error("Pinned adventure kit does not match the run");
  }
  let index = 0;
  const expected = resolveWorld(campaign.kit, run.topologyId, (bound) => {
    const recorded = event.rng[index];
    if (!isDeepStrictEqual(recorded, draw(run.seed, index, bound))) {
      throw new Error(`RNG replay mismatch at event ${event.seq}, draw ${index}`);
    }
    index++;
    return recorded.value;
  });
  if (index !== event.rng.length) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  if (!isDeepStrictEqual(expected, event.payload)) throw new Error("Generated world does not match the pinned kit and draws");
  const { topology, npcIds, clueIds, complicationIds } = event.payload;
  const npcs = new Set(npcIds);
  const clues = new Set(clueIds);
  const complications = new Set(complicationIds);
  state.sceneWorld = createSceneWorld(topology, {
    npcs: campaign.kit.npcs.filter(({ id }) => npcs.has(id)),
    clues: campaign.kit.clues.filter(({ id }) => clues.has(id)),
    complications: campaign.kit.complications.filter(({ id }) => complications.has(id)),
  }, campaign.audio?.narratorVoiceId);
  state.sceneWorld.objective = campaign.kit.objectives.find(({ id }) => id === event.payload.objectiveId);
  state.generatedWorld = event.payload;
  state.nextDrawIndex = index;
  state.seq = event.seq;
}
