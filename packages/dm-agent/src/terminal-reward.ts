import { DEFEATED_DISPOSITION, dealStruck, objectiveOutcome, presentHeroes, projectScene } from "@astarion/engine";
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
  const world = state.sceneWorld;
  const scene = projectScene(state, sessionId);
  if (!world || !scene) return [];
  const unpaid = world.topology.jobRewards?.filter(({ id }) => !state.world.quests.has(`job_reward_${id}`)) ?? [];
  const dealDone = (id: string) => socialDealDone(state, sessionId, id);
  const payable = unpaid.filter(({ npcId }) => {
    const npc = scene.npcs.get(npcId);
    return npc && npc.disposition !== DEFEATED_DISPOSITION;
  });
  const job = payable.find(({ routeIds }) => routeIds.includes(routeId))
    ?? payable.find(({ routeIds }) => routeIds.some(dealDone));
  if (!job) return [];
  const party = presentHeroes(state, sessionId).filter((id) => actorIds?.includes(id));
  return payReward(state, jobRewardQuestId(job.id), party, cause.sourceId, recipientLabel(job.npcId), job.amount, job.proof);
}

export type JobClaim = { commands: Command[] } | { refusal: "unknown" | "paid" | "absent" | "unfinished" };

/** A hero claims a job's pay from its payer: paid now when the job is done in canon, else the reason it is not. */
export function claimJobReward(state: Projection, sessionId: string, jobId: string, presenterId: string,
  recipientLabel: (npcId: string) => string): JobClaim {
  const world = state.sceneWorld;
  const job = world?.topology.jobRewards?.find(({ id }) => id === jobId);
  if (!world || !job) return { refusal: "unknown" };
  if (state.world.quests.has(jobRewardQuestId(job.id))) return { refusal: "paid" };
  const payer = projectScene(state, sessionId)?.npcs.get(job.npcId);
  if (!payer || payer.disposition === DEFEATED_DISPOSITION) return { refusal: "absent" };
  const walked = world.visits.get(sessionId)?.some(({ routeId }) => routeId !== undefined && job.routeIds.includes(routeId));
  if (!walked && !job.routeIds.some((id) => socialDealDone(state, sessionId, id))) return { refusal: "unfinished" };
  const commands = payReward(state, jobRewardQuestId(job.id), presentHeroes(state, sessionId), presenterId,
    recipientLabel(job.npcId), job.amount, job.proof);
  return commands.length ? { commands } : { refusal: "absent" };
}

function socialDealDone(state: Projection, sessionId: string, routeId: string) {
  const world = state.sceneWorld;
  const route = world?.topology.routes.find((candidate) => candidate.id === routeId);
  return route?.method === "social" && dealStruck(world!.npcs.get(route.npcId), sessionId, route.offerId);
}

export function recordTravel(travel: Extract<Command, { type: "travel" }>, key: string, read: () => Projection,
  record: (command: Command, key: string) => CanonEvent): CanonEvent[] {
  const arrival = record(travel, key);
  const events = [arrival];
  if (arrival.type !== "scene_traveled") return events;
  if (!read().sceneWorld?.topology.jobRewards?.length) return events;
  let recorded = 0;
  for (;;) {
    const state = read();
    const knowledge = tableKnowledge(state, arrival.sessionId);
    const rewards = jobRewardCommands(state, arrival, (id) => knowledge.npcLabel(id) ?? id);
    if (!rewards.length) return events;
    for (const command of rewards) events.push(record(command, `${key}-job-reward-${recorded++}`));
  }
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
