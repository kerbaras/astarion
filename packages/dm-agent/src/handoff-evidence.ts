import { presentHeroes } from "@astarion/engine";
import type { CanonEvent, Projection } from "@astarion/engine";
import { declarationContains } from "./turn-plan.js";

export const handoffItem = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .match(/\b(?:una?|el|la)\s+(\p{L}+)/u)?.[1];

export const crossingHandoff = (crossing: string | undefined) => {
  const clause = crossing?.match(/^([^«]+):\s*«([^»]+)»/u);
  const action = clause?.[1].match(/\b(?:les (?:pone en la mano|da|entrega|pasa)) ((?:un|una|el|la) ([^.!?;]+))$/iu);
  const item = action && handoffItem(action[1]);
  if (clause && action && item) return { prefix: clause[0], lead: clause[1], gist: clause[2], item, propName: action[2] };
};

export function crossingHandoffEvidence(
  state: Projection, events: readonly CanonEvent[], sessionId: string, sceneId: string,
  handoff: NonNullable<ReturnType<typeof crossingHandoff>>,
) {
  const entered = state.sceneWorld?.visits.get(sessionId)?.at(-1)?.entered.seq ?? 0;
  const dialogue = events.find((event) =>
    event.seq > entered && event.seq <= state.seq && event.sessionId === sessionId && event.type === "npc_utterance"
    && event.payload.sceneId === sceneId && event.payload.narrativeHandoff?.lead === handoff.lead
    && event.payload.gist === handoff.gist);
  const heroes = new Set(presentHeroes(state, sessionId));
  const propIds = new Set<string>();
  let transferSeq = 0;
  for (const [id, { definition, handoffs }] of state.sceneWorld?.clues ?? []) {
    if (!definition.prop || !declarationContains(definition.prop.name, handoff.propName)) continue;
    propIds.add(id);
    const transfer = handoffs?.filter((event) => event.sessionId === sessionId).at(-1);
    if (transfer && heroes.has(transfer.toId)) transferSeq = Math.max(transferSeq, transfer.seq);
  }
  return { deliverySeq: Math.max(dialogue?.seq ?? 0, transferSeq), dialogueSeq: dialogue?.seq, propIds };
}
