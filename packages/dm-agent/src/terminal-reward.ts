import { DEFEATED_DISPOSITION, objectiveOutcome, presentHeroes, projectScene } from "@astarion/engine";
import type { CanonEvent, Command, Projection } from "@astarion/engine";
import { z } from "zod";
import { tableKnowledge } from "./table-knowledge.js";

export const terminalRewardConfig = z.strictObject({
  sceneId: z.string().min(1),
  fromSceneId: z.string().min(1),
  npcId: z.string().min(1),
  recipientTitle: z.string().min(1),
  presenterId: z.string().min(1),
  amount: z.int().positive(),
});

export type TerminalReward = z.infer<typeof terminalRewardConfig>;

const paidReward = z.strictObject({
  presenter: z.string().min(1), recipient: z.string().min(1),
  amount: z.int().positive(), share: z.int().nonnegative(), remainder: z.int().nonnegative(),
  proof: z.string().min(1).optional(),
});

export function rewardText(event: Extract<CanonEvent, { type: "quest_set" }>) {
  if (!event.payload.questId.startsWith("terminal_reward_") && !event.payload.questId.startsWith("job_reward_")) return;
  const flag = paidReward.safeParse(event.payload.flag);
  if (!flag.success) return;
  const { presenter, recipient, amount, share, remainder, proof } = flag.data;
  const payment = `${amount} po: ${share} po para cada integrante${remainder ? ` y ${remainder} po más para ${presenter}` : ""}.`;
  if (proof) return `${presenter} presenta ${proof}; ${recipient} recibe la constancia y paga ${payment}`;
  const to = recipient.startsWith("el ") ? `al ${recipient.slice(3)}` : `a ${recipient}`;
  return `${presenter} le entrega la nota firmada ${to}, que la recibe como constancia y paga ${payment}`;
}

function payReward(state: Projection, questId: string, party: string[], presenterId: string,
  recipient: string, amount: number, proof?: string): Command[] {
  const presenter = state.party.get(presenterId)?.sheet.name;
  if (state.world.quests.has(questId) || !party.includes(presenterId) || typeof presenter !== "string") return [];
  const share = Math.floor(amount / party.length);
  const remainder = amount % party.length;
  return [
    ...party.map((playerId): Command => ({ type: "set_inventory", playerId, itemId: "coins",
      quantity: (state.party.get(playerId)?.inventory.get("coins") ?? 0) + share
        + (playerId === presenterId ? remainder : 0) })),
    { type: "set_quest", questId, flag: { presenter, recipient, amount, share, remainder, ...(proof && { proof }) } },
  ];
}

/** The quest the engine sets once a job's reward is paid; while it is set the job is closed. */
export function jobRewardQuestId(jobId: string) {
  return `job_reward_${jobId}`;
}

function jobRewardCommands(state: Projection, arrival: Extract<CanonEvent, { type: "scene_traveled" }>,
  recipientLabel: (npcId: string) => string): Command[] {
  const { sessionId, payload: { routeId, actorIds, cause } } = arrival;
  const job = state.sceneWorld?.topology.jobRewards?.find(({ routeIds }) => routeIds.includes(routeId));
  if (!job) return [];
  const npc = projectScene(state, sessionId)?.npcs.get(job.npcId);
  if (!npc || npc.disposition === DEFEATED_DISPOSITION) return [];
  const party = presentHeroes(state, sessionId).filter((id) => actorIds?.includes(id));
  return payReward(state, jobRewardQuestId(job.id), party, cause.sourceId, recipientLabel(job.npcId), job.amount, job.proof);
}

export function recordTravel(travel: Extract<Command, { type: "travel" }>, key: string, read: () => Projection,
  record: (command: Command, key: string) => CanonEvent): CanonEvent[] {
  const arrival = record(travel, key);
  const events = [arrival];
  if (arrival.type !== "scene_traveled") return events;
  const state = read();
  if (!state.sceneWorld?.topology.jobRewards?.length) return events;
  const knowledge = tableKnowledge(state, arrival.sessionId);
  const rewards = jobRewardCommands(state, arrival, (id) => knowledge.npcLabel(id) ?? id);
  for (const [i, command] of rewards.entries()) events.push(record(command, `${key}-job-reward-${i}`));
  return events;
}

export function terminalRewardCommands(config: TerminalReward, state: Projection, sessionId: string,
  events: readonly CanonEvent[], startSeq: number): Command[] {
  const arrival = events.find((event) => event.type === "scene_traveled" && event.sessionId === sessionId
    && event.seq > startSeq && event.payload.sceneId === config.fromSceneId);
  if (!arrival || arrival.type !== "scene_traveled" || projectScene(state, sessionId)?.id !== config.sceneId) return [];
  const outcome = objectiveOutcome(state, sessionId);
  if (outcome?.route.from !== config.fromSceneId) return [];
  const questId = `terminal_reward_${config.fromSceneId}_${config.sceneId}`;
  if (state.world.quests.has(questId)) return [];
  const proof = events.some((event) => event.type === "npc_utterance" && event.sessionId === sessionId
    && event.seq < arrival.seq && event.payload.sceneId === config.fromSceneId && event.payload.narrativeHandoff
    && outcome.route.crossing?.startsWith(`${event.payload.narrativeHandoff.lead}: «${event.payload.gist}»`));
  const recipient = projectScene(state, sessionId)?.npcs.has(config.npcId) && config.recipientTitle;
  const party = presentHeroes(state, sessionId).filter((id) => arrival.payload.actorIds?.includes(id));
  if (!outcome.achieved || !proof || !recipient) return [];
  return payReward(state, questId, party, config.presenterId, recipient, config.amount);
}
