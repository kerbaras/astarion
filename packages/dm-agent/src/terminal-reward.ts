import { objectiveOutcome, presentHeroes, projectScene } from "@astarion/engine";
import type { CanonEvent, Command, Projection } from "@astarion/engine";
import { z } from "zod";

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
});

export function terminalRewardText(event: Extract<CanonEvent, { type: "quest_set" }>) {
  if (!event.payload.questId.startsWith("terminal_reward_")) return;
  const flag = paidReward.safeParse(event.payload.flag);
  if (!flag.success) return;
  const { presenter, recipient, amount, share, remainder } = flag.data;
  const to = recipient.startsWith("el ") ? `al ${recipient.slice(3)}` : `a ${recipient}`;
  return `${presenter} le entrega la nota firmada ${to}, que la recibe como constancia y paga ${amount} po: ${share} po para cada integrante${remainder ? ` y ${remainder} po más para ${presenter}` : ""}.`;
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
  const presenter = state.party.get(config.presenterId)?.sheet.name;
  if (!outcome.achieved || !proof || !recipient || !party.includes(config.presenterId) || typeof presenter !== "string") {
    throw new Error("La recompensa configurada no coincide con la constancia, el alguacil o quienes llegaron.");
  }
  const share = Math.floor(config.amount / party.length);
  const remainder = config.amount % party.length;
  return [
    ...party.map((playerId): Command => ({ type: "set_inventory", playerId, itemId: "coins",
      quantity: (state.party.get(playerId)?.inventory.get("coins") ?? 0) + share
        + (playerId === config.presenterId ? remainder : 0) })),
    { type: "set_quest", questId, flag: { presenter, recipient, amount: config.amount, share, remainder } },
  ];
}
