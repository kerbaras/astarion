import type { Projection } from "@astarion/engine";
import type { CampaignPackage } from "@astarion/package-schema";

type Beat = CampaignPackage["spine"]["acts"][number]["chapters"][number]["beats"][number];

export function findBeat(campaign: CampaignPackage, id: string) {
  return campaign.spine.acts.flatMap((act) => act.chapters.flatMap((chapter) => chapter.beats))
    .find((beat) => beat.id === id);
}

export function conditionsMet(beat: Beat, state: Projection, killed: readonly string[] = []) {
  return beat.entryConditions.every((condition) => typeof condition !== "string"
    && (killed.includes(condition.npcId) || state.world.npcs.get(condition.npcId)?.alive === false));
}

export function completedEnding(campaign: CampaignPackage, state: Projection, sessionId: string, killed: readonly string[]) {
  if (!killed.length) return;
  const current = findBeat(campaign, state.sessions.get(sessionId)?.sceneId ?? campaign.spine.entryBeatId);
  return current?.exits.map((id) => findBeat(campaign, id)).find((beat) =>
    beat?.terminal && beat.entryConditions.some((condition) =>
      typeof condition !== "string" && killed.includes(condition.npcId)) && conditionsMet(beat, state, killed));
}

export function explorationLead(campaign: CampaignPackage, state: Projection, beat: Beat) {
  const { partyLocationId: here, locations, npcs } = state.world;
  const targets = [...beat.exits, ...beat.failForward]
    .flatMap((id) => findBeat(campaign, id)?.entryConditions ?? [])
    .flatMap((condition) => typeof condition === "string" ? [] : npcs.get(condition.npcId) ?? [])
    .filter((npc) => npc.alive && npc.locationId);
  const local = targets.find((npc) => npc.locationId === here);
  if (local) return `Pueden buscar a ${local.name} acá e intentar hablarle sin atacar.`;

  if (here) {
    const firstSteps = new Map([[here, here]]);
    const queue = [here];
    for (const from of queue) {
      for (const edge of state.run.travel) {
        if (edge.from !== from || firstSteps.has(edge.to)) continue;
        firstSteps.set(edge.to, from === here ? edge.to : firstSteps.get(from)!);
        queue.push(edge.to);
      }
    }
    const destination = queue.find((id) => targets.some((npc) => npc.locationId === id))
      ?? queue.find((id) => !locations.get(id)?.visited);
    const next = destination && locations.get(firstSteps.get(destination)!);
    if (next) return `Si quieren seguir, pueden tomar el camino a ${next.name}.`;
  }
  const goal = beat.goals[0];
  if (goal) return `Un objetivo pendiente: ${goal.replace(/[.!?]$/u, "")}.`;
}
