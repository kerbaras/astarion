import { createHash } from "node:crypto";
import type { CanonEvent, Projection } from "@astarion/engine";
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

export function explorationPacing(log: readonly CanonEvent[], sessionId: string, entryBeatId: string) {
  let location: string | undefined, scene = entryBeatId, rounds = 0, lastProgress = 0;
  let priorLeadHashes: readonly string[] = [];
  for (const event of log) {
    let progressed = false;
    if (event.type === "party_moved") {
      progressed = location !== event.payload.locationId;
      location = event.payload.locationId;
    } else if (event.type === "npc_killed") {
      progressed = true;
    } else if (event.sessionId === sessionId) {
      switch (event.type) {
        case "scene_set":
          progressed = scene !== event.payload.sceneId;
          scene = event.payload.sceneId;
          break;
        case "combat_started":
        case "combat_ended":
        case "initiative_set":
          progressed = true;
          break;
        case "exploration_stalled":
          rounds++;
          if (event.payload.leadHashes?.length) priorLeadHashes = event.payload.leadHashes;
          break;
      }
    }
    if (progressed) {
      rounds = 0;
      lastProgress = event.seq;
    }
  }
  return { rounds, lastProgress, priorLeadHashes };
}

export function leadHashes(text: string) {
  return text.trim().split(/(?<=[.!?…])\s+|\n+/u)
    .map((sentence) => sentence.toLowerCase().replace(/\s+/gu, " ").trim())
    .filter((sentence) => sentence.split(" ").length >= 5 && !sentence.endsWith("?"))
    .slice(0, 32)
    .map((sentence) => createHash("sha256").update(sentence).digest("hex"));
}

export function explorationLead(campaign: CampaignPackage, state: Projection, beat: Beat) {
  const { partyLocationId: here, locations, npcs } = state.world;
  const storyNpcIds = [...beat.exits, ...beat.failForward]
    .flatMap((id) => findBeat(campaign, id)?.entryConditions ?? [])
    .flatMap((condition) => typeof condition === "string" ? [] : [condition.npcId]);
  const targets = [...new Set([...storyNpcIds, ...campaign.encounters.flatMap(({ statBlocks }) =>
    statBlocks.flatMap(({ id }) => typeof id === "string" ? [id] : []))])]
    .flatMap((id) => npcs.get(id) ?? [])
    .filter((npc) => npc.alive && npc.locationId);
  const routesFrom = (start: string, reverse = false) => {
    const routes = new Map([[start, [start]]]);
    const queue = [start];
    for (const from of queue) {
      for (const edge of state.run.travel) {
        const [origin, next] = reverse ? [edge.to, edge.from] : [edge.from, edge.to];
        if (origin !== from || routes.has(next)) continue;
        const path = routes.get(from)!;
        routes.set(next, reverse ? [next, ...path] : [...path, next]);
        queue.push(next);
      }
    }
    return routes;
  };
  const outgoing = here ? routesFrom(here) : new Map<string, string[]>();
  const incoming = here ? routesFrom(here, true) : new Map<string, string[]>();
  const target = targets.find(({ locationId }) => locationId && outgoing.has(locationId));
  const next = (target?.locationId && outgoing.get(target.locationId)?.[1])
    ?? [...outgoing.keys()].find((id) => id !== here && !locations.get(id)?.visited);
  const routeStep = next ? outgoing.get(next)?.[1] : undefined;
  const arrival = targets.flatMap((npc) => {
    const path = npc.locationId && incoming.get(npc.locationId);
    return path && (path.length > 1 || !npc.appeared) ? [{ npcId: npc.id, path }] : [];
  })[0];
  const failForward = beat.failForward.map((id) => findBeat(campaign, id))
    .find((next) => next && next.id !== beat.id && conditionsMet(next, state));
  const focus = target?.locationId === here ? target?.id : routeStep;
  return { focus, routeStep, goal: beat.goals[0], arrival, failForward };
}
