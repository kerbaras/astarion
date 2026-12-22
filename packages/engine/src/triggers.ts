import { isDeepStrictEqual } from "node:util";
import { REACTION_DEPTH_CAP } from "@astarion/package-schema";
import type { CampaignPackageV2, KitTrigger, TriggerAction } from "@astarion/package-schema";
import type { CanonEvent, EventContext } from "./events.js";
import type { Projection } from "./projections.js";
import { draw } from "./rng.js";
import { DEFEATED_DISPOSITION, npcInScene } from "./scenes.js";
import { STAKES_CHECK } from "./stakes-checks.js";
import type { StakesCheckOutcome } from "./stakes-checks.js";
import { canRollTable, partyPlace, takeOwed } from "./tables.js";
import type { OwedTableWork } from "./tables.js";

type Topology = CampaignPackageV2["kit"]["topologies"][number];
type Event<T extends CanonEvent["type"]> = Extract<CanonEvent, { type: T }>;
type Envelope = EventContext & { seq: number; rng: never[] };

/** A trigger the engine watches: kit-preset or added by the Game Master, with the beat period it last counted. */
export type ActiveTrigger = KitTrigger & { subscribedSeq?: number; spentSeq?: number; seenPeriod: number };

/** Replayed trigger state: every trigger and how many table beats have closed. */
export type TriggerBook = { triggers: Map<string, ActiveTrigger>; beat: number };

export function createTriggerBook(topology: Topology): TriggerBook {
  return { beat: 0, triggers: new Map((topology.triggers ?? []).map((trigger) => [trigger.id, { ...trigger, seenPeriod: 0 }])) };
}

function book(state: Projection): TriggerBook {
  const triggers = state.sceneWorld?.triggers;
  if (!triggers) throw new Error("Triggers require an adventure kit");
  return triggers;
}

/** Why the engine would refuse to watch this trigger: a reused id, or a place, feature, table or NPC it does not know. */
export function triggerProblem(state: Projection, { id, when, then }: KitTrigger): string | undefined {
  const world = state.sceneWorld;
  if (!world) return "Triggers require an adventure kit";
  if (world.triggers.triggers.has(id)) return `Trigger ${id} already exists`;
  if (when.on === "beat" && when.locationId && !world.atlas.locations.has(when.locationId)) return `Unknown location: ${when.locationId}`;
  if ((when.on === "scene_entered" || when.on === "feature_transitioned") && !world.scenes.has(when.sceneId)) {
    return `Unknown scene: ${when.sceneId}`;
  }
  if (when.on === "feature_transitioned" && !world.scenes.get(when.sceneId)!.features.has(when.featureId)) {
    return `Unknown feature ${when.featureId} in scene ${when.sceneId}`;
  }
  const tables = [...when.on === "table_rolled" ? [when.tableId] : [], ...then.flatMap((action) => action.do === "roll_table" ? [action.tableId] : [])];
  const table = tables.find((tableId) => !world.tables.tables.has(tableId));
  if (table) return `Unknown table: ${table}`;
  const npc = then.find((action) => action.do === "ambush" && !world.npcs.has(action.npcId));
  return npc?.do === "ambush" ? `Unknown NPC: ${npc.npcId}` : undefined;
}

export function applyTriggerSubscribed(state: Projection, event: Event<"trigger_subscribed">) {
  const { reason: _, ...trigger } = event.payload;
  const problem = triggerProblem(state, trigger);
  if (problem) throw new Error(problem);
  const triggers = book(state);
  const seenPeriod = trigger.when.on === "beat" ? Math.floor(triggers.beat / trigger.when.every) : 0;
  triggers.triggers.set(trigger.id, { ...trigger, subscribedSeq: event.seq, seenPeriod });
  state.seq = event.seq;
}

export function applyBeatClosed(state: Projection, event: Event<"beat_closed">) {
  const triggers = book(state);
  if (event.payload.beat !== triggers.beat + 1) throw new Error(`Beat ${event.payload.beat} does not follow beat ${triggers.beat}`);
  triggers.beat = event.payload.beat;
  state.seq = event.seq;
}

/** How deep in a chain of reactions an event sits: the depth of the owed reaction it settles, or 0 for anything else. */
export function reactionDepth(state: Projection): number {
  const [work] = state.sceneWorld?.tables.owed ?? [];
  return work && "depth" in work ? work.depth : 0;
}

/** The features an event changed: a transition of its own, or the ones an authored check's outcome moved. */
function transitionedFeatures(event: CanonEvent): { sceneId: string; featureId: string }[] {
  if (event.type === "feature_transitioned") return [event.payload];
  if (event.type !== "rule_resolved" || event.payload.action !== STAKES_CHECK) return [];
  const { sceneId } = event.payload.args as { sceneId: string };
  const { effects } = event.payload.outcome as StakesCheckOutcome;
  return effects.flatMap((effect) => effect.type === "feature" ? [{ sceneId, featureId: effect.featureId }] : []);
}

/** How many periods a trigger owes for this event: one when it matches, more for a beat count catching up on arrival. */
function periodsDue(trigger: ActiveTrigger, event: CanonEvent, beat: number, place: ReturnType<typeof partyPlace>,
  before: { locationId?: string; sceneId?: string | null }): number {
  const { when } = trigger;
  switch (when.on) {
    case "beat": {
      if (when.locationId && place.locationId !== when.locationId) return 0;
      const arrived = when.locationId !== undefined && before.locationId !== when.locationId;
      if (event.type !== "beat_closed" && !arrived) return 0;
      const period = Math.floor(beat / when.every);
      const missed = period - trigger.seenPeriod;
      trigger.seenPeriod = period;
      return Math.max(missed, 0);
    }
    case "scene_entered":
      return place.sceneId === when.sceneId && before.sceneId !== when.sceneId ? 1 : 0;
    case "feature_transitioned":
      return transitionedFeatures(event).some(({ sceneId, featureId }) => sceneId === when.sceneId && featureId === when.featureId) ? 1 : 0;
    case "table_rolled":
      return event.type === "kit_table_rolled" && event.payload.tableId === when.tableId ? 1 : 0;
  }
}

/** Owes a firing for every live trigger the event sets off, one level deeper than the event, up to the depth cap. */
export function oweReactions(state: Projection, event: CanonEvent, depth: number,
  before: { locationId?: string; sceneId?: string | null }) {
  const world = state.sceneWorld;
  if (!world?.triggers.triggers.size || depth >= REACTION_DEPTH_CAP || !state.sessions.has(event.sessionId)) return;
  const place = partyPlace(state, event.sessionId);
  for (const trigger of world.triggers.triggers.values()) {
    if (trigger.spentSeq !== undefined) continue;
    const periods = periodsDue(trigger, event, world.triggers.beat, place, before);
    if (periods) world.tables.owed.push({ kind: "fire", triggerId: trigger.id, eventSeq: event.seq, periods, depth: depth + 1 });
  }
}

/** The trigger's chance roll, when it has one: missed periods compound, so a catch-up is likelier than one beat. */
function chanceRoll(state: Projection, trigger: ActiveTrigger, periods: number) {
  if (trigger.chance === undefined) return undefined;
  const odds = 100 - Math.round(100 * (1 - trigger.chance / 100) ** periods);
  const rng = draw(state.run.seed, state.nextDrawIndex, 100);
  return { rng, passed: rng.value <= odds };
}

export function triggerFiredEvent(state: Projection, envelope: Envelope, work: Extract<OwedTableWork, { kind: "fire" }>) {
  const roll = chanceRoll(state, book(state).triggers.get(work.triggerId)!, work.periods);
  return {
    ...envelope, type: "trigger_fired" as const, rng: roll ? [roll.rng] : [],
    payload: { triggerId: work.triggerId, eventSeq: work.eventSeq, periods: work.periods, passed: roll?.passed ?? true },
  };
}

function actionPossible(state: Projection, sessionId: string, action: TriggerAction) {
  if (action.do === "roll_table") return canRollTable(state, action.tableId);
  const npc = state.sceneWorld!.npcs.get(action.npcId);
  return partyPlace(state, sessionId).sceneId !== undefined && !state.sessions.get(sessionId)?.combat
    && npc !== undefined && npc.disposition !== DEFEATED_DISPOSITION;
}

export function applyTriggerFired(state: Projection, event: Event<"trigger_fired">) {
  const { triggerId, eventSeq, periods, passed } = event.payload;
  const work = state.sceneWorld!.tables.owed[0];
  takeOwed(state, event.seq, (owed) => owed.kind === "fire" && owed.triggerId === triggerId && owed.eventSeq === eventSeq
    && owed.periods === periods);
  const trigger = book(state).triggers.get(triggerId)!;
  const expected = chanceRoll(state, trigger, periods);
  if (!isDeepStrictEqual(event.rng, expected ? [expected.rng] : []) || passed !== (expected?.passed ?? true)) {
    throw new Error(`Trigger replay mismatch at event ${event.seq}`);
  }
  if (expected) state.nextDrawIndex += 1;
  if (passed) {
    if (!trigger.repeat) trigger.spentSeq = event.seq;
    const depth = work.kind === "fire" ? work.depth : 0;
    for (const action of trigger.then) {
      if (!actionPossible(state, event.sessionId, action)) continue;
      state.sceneWorld!.tables.owed.push(action.do === "roll_table"
        ? { kind: "reaction_roll", tableId: action.tableId, triggerId, firedSeq: event.seq, depth }
        : { kind: "ambush", npcId: action.npcId, triggerId, firedSeq: event.seq, depth });
    }
  }
  state.seq = event.seq;
}

export function ambushEvent(state: Projection, envelope: Envelope, work: Extract<OwedTableWork, { kind: "ambush" }>) {
  const { sceneId } = partyPlace(state, envelope.sessionId);
  return {
    ...envelope, type: "npc_ambushed" as const,
    payload: { npcId: work.npcId, sceneId: sceneId!, triggerId: work.triggerId, firedSeq: work.firedSeq },
  };
}

/** The NPC bursts into the party's scene as a hostile, so the next step opens the fight against it. */
export function applyNpcAmbushed(state: Projection, event: Event<"npc_ambushed">) {
  const { npcId, sceneId, triggerId, firedSeq } = event.payload;
  takeOwed(state, event.seq, (owed) => owed.kind === "ambush" && owed.npcId === npcId && owed.triggerId === triggerId
    && owed.firedSeq === firedSeq);
  const world = state.sceneWorld!;
  if (partyPlace(state, event.sessionId).sceneId !== sceneId) throw new Error(`The party is not in scene ${sceneId}`);
  const npc = world.npcs.get(npcId);
  if (!npc || npc.disposition === DEFEATED_DISPOSITION) throw new Error(`NPC ${npcId} cannot ambush`);
  const provenance = { seq: event.seq, sessionId: event.sessionId, actor: event.actor, cause: { sourceId: triggerId, eventSeq: firedSeq } };
  if (!npcInScene(world, event.sessionId, sceneId, npcId)) {
    (npc.relocations ??= []).push({ ...provenance, location: { kind: "scene", id: sceneId } });
  }
  npc.disposition = "hostile";
  npc.changedBy = { ...provenance, sceneId };
  world.scenes.get(sceneId)!.progressSeq = event.seq;
  state.seq = event.seq;
}
