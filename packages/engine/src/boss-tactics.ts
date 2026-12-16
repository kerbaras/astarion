import { isDeepStrictEqual } from "node:util";
import { parseAdventurePackage } from "@astarion/package-schema";
import { clearEngagements, engaged, spendAction } from "./action-legality.js";
import type { CanonEvent } from "./events.js";
import type { Projection } from "./projections.js";
import { addConditionToList, combatDistance, isActorIncapacitated } from "./rulesets/d20/combat.js";
import { characterSheetSchema } from "./rulesets/d20/schemas.js";
import { advanceSceneClock } from "./scenes.js";

type TacticEvent = Extract<CanonEvent, { type: "boss_tactic_used" }>;

export function bossTactic(state: Projection, sessionId: string, actorId: string): TacticEvent["payload"] | undefined {
  const session = state.sessions.get(sessionId);
  const combat = session?.combat;
  const sceneId = session?.sceneId;
  const world = state.sceneWorld;
  const local = world?.actions.get(sessionId);
  const monster = local?.monsters.get(actorId);
  const bossId = state.generatedWorld?.bossId;
  if (!bossId || !sceneId || !monster?.isBoss || monster.hp <= 0 || isActorIncapacitated({ actorKind: "monster", sheet: monster })
    || !local?.started || local.actions.has(actorId) || combat?.actor !== actorId
    || !combat.order.some(({ id, active }) => id === actorId && active)) return undefined;
  const campaign = parseAdventurePackage(state.run.campaignPackage);
  const boss = campaign.schemaVersion === 2 && campaign.kit.bosses.find(({ id, npcId }) => id === bossId && npcId === actorId);
  if (!boss) return undefined;
  const { cue, tactic, effect } = boss.tactics[(combat.round - 1) % boss.tactics.length];
  if (!effect) return undefined;
  if (effect.kind === "advance_clock") {
    const clock = world?.scenes.get(sceneId)?.clocks.get(effect.clockId);
    if (!clock || clock.progress === clock.segments) return undefined;
    return { actorId, sceneId, cue, tactic, effect };
  }
  const zone = local.positions.get(actorId) ?? monster.zone;
  const target = combat.order.find(({ id, active }) => {
    if (!active) return false;
    const sheet = characterSheetSchema.safeParse(state.party.get(id)?.sheet).data;
    if (!sheet || sheet.hp <= 0 || sheet.caido) return false;
    const distance = combatDistance(zone, local.positions.get(id) ?? sheet.zone, engaged(local, actorId, id));
    if (effect.kind === "push") return distance === 1;
    const condition = effect.kind === "entangle" ? "derribado" : "asustado";
    return distance <= (effect.kind === "entangle" ? 0 : 1) && !sheet.conditions.some(({ kind }) => kind === condition);
  });
  if (target) return { actorId, sceneId, cue, tactic, effect: { kind: effect.kind, targetId: target.id } };
}

export function applyBossTactic(state: Projection, event: TacticEvent) {
  const { seq, sessionId, actor, payload: { actorId, effect, sceneId } } = event;
  if (event.rng.length || !isDeepStrictEqual(event.payload, bossTactic(state, sessionId, actorId))) {
    throw new Error(`Invalid boss tactic at event ${seq}`);
  }
  const world = state.sceneWorld!;
  const local = world.actions.get(sessionId)!;
  if (effect.kind === "advance_clock") {
    advanceSceneClock(world, world.scenes.get(sceneId)!, effect.clockId, 1, { seq, sessionId, actor, cause: { sourceId: actorId } });
  } else if (effect.kind === "push") {
    clearEngagements(local, effect.targetId);
    local.positions.set(effect.targetId, "lejos");
  } else {
    const player = state.party.get(effect.targetId)!;
    const sheet = characterSheetSchema.parse(player.sheet);
    const kind = effect.kind === "entangle" ? "derribado" : "asustado";
    player.sheet = { ...sheet, conditions: addConditionToList(sheet.conditions, { kind, sourceId: actorId }) };
  }
  spendAction(local, actorId);
  state.seq = seq;
}
