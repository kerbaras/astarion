import type { CanonEvent, Projection, StakesCheckOutcome } from "@astarion/engine";
import type { tableKnowledge } from "./table-knowledge.js";

export const recallPresetPrefix = "recall_";

export function recallFinding(state: Projection, event: Extract<CanonEvent, { type: "rule_resolved" }>) {
  const { action, args, outcome } = event.payload;
  const result = outcome as { kind?: string; check?: { success?: boolean } | null };
  const preset = args.improvisation as { id?: string } | undefined;
  if (action !== "improvise" || result.kind !== "acted" || !result.check?.success
    || !preset?.id?.startsWith(recallPresetPrefix)) return undefined;
  const world = state.sceneWorld;
  const visit = world?.visits.get(event.sessionId)?.find(({ entered, exited }) =>
    entered.seq < event.seq && (!exited || exited.seq > event.seq));
  const recall = visit && world?.scenes.get(visit.sceneId)?.definition.recalls
    ?.find(({ id }) => preset.id === recallPresetPrefix + id);
  return recall?.finding;
}

/** The fact a passed improvised information check revealed, as the planner committed it before the roll. */
export function checkFinding({ action, args, outcome }: Extract<CanonEvent, { type: "rule_resolved" }>["payload"]) {
  const result = outcome as { kind?: string; check?: { success?: boolean } | null };
  return action === "improvise" && result.kind === "acted" && result.check?.success && typeof args.finding === "string"
    ? args.finding : undefined;
}

export function transitionFinding(state: Projection, sceneId: string, featureId: string, transitionId: string) {
  return state.sceneWorld?.scenes.get(sceneId)?.definition.features.find(({ id }) => id === featureId)
    ?.transitions?.find(({ id }) => id === transitionId)?.finding;
}

type Finding = { ref: string; seq: number; fact: string; sceneId?: string; featureId?: string; transitionId?: string; checkId?: string };

export function committedFindings(state: Projection, events: readonly CanonEvent[], sessionId: string, through: number): Finding[] {
  return events.flatMap((event) => {
    if (event.sessionId !== sessionId || event.seq > through) return [];
    const transition = (sceneId: string, featureId: string, transitionId: string, checkId?: string) => {
      const fact = transitionFinding(state, sceneId, featureId, transitionId);
      return fact ? [{ ref: `${event.seq}:${featureId}:${transitionId}`, seq: event.seq, fact, sceneId, featureId, transitionId, checkId }] : [];
    };
    if (event.type === "feature_transitioned") {
      const { sceneId, featureId, transitionId } = event.payload;
      return transition(sceneId, featureId, transitionId);
    }
    if (event.type !== "rule_resolved") return [];
    const outcome = event.payload.outcome as StakesCheckOutcome;
    if (outcome.kind === "stakes_check_resolved") {
      const { sceneId } = event.payload.args as { sceneId: string };
      return outcome.effects.flatMap((effect) => effect.type === "feature"
        ? transition(sceneId, effect.featureId, effect.transitionId, outcome.checkId) : []);
    }
    const recalled = recallFinding(state, event);
    if (recalled) return [{ ref: `${event.seq}:recall`, seq: event.seq, fact: recalled }];
    const found = checkFinding(event.payload);
    return found ? [{ ref: `${event.seq}:finding`, seq: event.seq, fact: found }] : [];
  });
}

/** The NPC a passed Investigar or Saber check identified: the planner named it in the finding before the roll. */
export function identifiedNpc(rule: Extract<CanonEvent, { type: "rule_resolved" }>["payload"]) {
  const { targetId, improvisation } = rule.args as { targetId?: unknown; improvisation?: { roll?: { skill?: unknown } } };
  const skill = improvisation?.roll?.skill;
  const identifies = skill === "investigar" || (typeof skill === "string" && skill.startsWith("saber_"));
  const finding = checkFinding(rule);
  return identifies && finding && typeof targetId === "string" ? { npcId: targetId, finding } : undefined;
}

export function publicFinding(fact: string | undefined, knowledge: ReturnType<typeof tableKnowledge>) {
  if (!fact) return undefined;
  const safe = knowledge.authoredText(fact);
  return knowledge.isPublicFactText(safe) ? safe : undefined;
}
