import type { Projection } from "@astarion/engine";
import type { CampaignPackage } from "@astarion/package-schema";
import { findBeat } from "./spine.js";

export function explorationContext(campaign: CampaignPackage, state: Projection, sessionId: string, combatAvailable: boolean) {
  const { world, run } = state;
  const session = state.sessions.get(sessionId);
  const beat = findBeat(campaign, session?.sceneId ?? campaign.spine.entryBeatId);
  const location = world.partyLocationId ? world.locations.get(world.partyLocationId) : undefined;
  if (!location || beat?.terminal || session?.initiative.length) return null;

  const exits = [...new Set(run.travel.filter(({ from, to }) => from === location.id && from !== to).map(({ to }) => to))]
    .flatMap((id) => {
      const destination = world.locations.get(id);
      return destination ? [{ id, name: destination.name }] : [];
    });
  const goals: { text: string; completed?: boolean }[] = [];
  const encounterTargets: { id: string; name: string }[] = [];
  let identity = location.name;
  for (const goal of beat?.goals ?? []) {
    if (typeof goal === "string") {
      goals.push({ text: goal });
    } else if (goal.type === "visit_location") {
      const destination = world.locations.get(goal.locationId);
      if (destination) goals.push({ text: `Encontrar ${goal.description}`, completed: destination.visited });
      if (goal.locationId === location.id) identity = `${location.name} es ${goal.description}`;
    } else {
      const npc = world.npcs.get(goal.npcId);
      if (!npc) continue;
      goals.push({ text: `Derrotar a ${npc.name}`, completed: !npc.alive });
      if (combatAvailable && npc.alive && npc.locationId === location.id) encounterTargets.push({ id: npc.id, name: npc.name });
    }
  }
  return { location: { id: location.id, identity }, exits, goals, encounterTargets };
}

export function explorationText(context: ReturnType<typeof explorationContext>) {
  if (!context) return null;
  const { location, exits, goals, encounterTargets } = context;
  const pending = goals.filter(({ completed }) => !completed).map(({ text }) => text);
  return [
    `Ubicación: ${location.identity}.`,
    pending.length ? `Objetivo: ${pending.join("; ")}.` : undefined,
    `Salidas: ${exits.length ? exits.map(({ name }) => name).join(", ") : "ninguna conectada"}.`,
    encounterTargets.length ? `Para iniciar el combate, pueden atacar a ${encounterTargets.map(({ name }) => name).join(" o a ")}.` : undefined,
  ].filter(Boolean).join(" ");
}
