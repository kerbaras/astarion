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
