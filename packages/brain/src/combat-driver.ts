import { ambushBudget, bossTactic, dangerTier, DEFEATED_DISPOSITION, presentHeroes, projectScene } from "@astarion/engine";
import type { AmbushBudget, CanonEvent, Command, Projection } from "@astarion/engine";
import { combatDistance, createMonster, monsterTier, sizeAmbusher } from "@astarion/engine/rulesets/d20";
import type { MonsterSheet, ZoneId } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { recordTravel } from "./terminal-reward.js";
import { systemTable } from "./system-table.js";
import { projectCharacterSheets, projectPartyCharacters, routeNeed } from "./turn-plan.js";

/** Records one engine command; `key` is stable for the canon head it was decided at, so a retry never applies it twice. */
export type CombatRecorder = (command: Command, key: string) => CanonEvent;

export const DEFEATED = DEFEATED_DISPOSITION;

export function combatRecovery(state: Projection, participants: readonly string[], sources: ReadonlySet<string>,
  ended: boolean): Extract<Command, { type: "set_sheet" }>[] {
  const heroes = projectCharacterSheets(state);
  return participants.flatMap((playerId) => {
    const sheet = heroes.get(playerId);
    if (!sheet) return [];
    const conditions = sheet.conditions.filter(({ kind, sourceId }) =>
      !(ended && kind === "derribado") && (sourceId === null || !sources.has(sourceId)));
    return conditions.length === sheet.conditions.length ? []
      : [{ type: "set_sheet", playerId, sheet: { ...sheet, conditions } }];
  });
}

const REACH: Record<ZoneId, number> = { cuerpo_a_cuerpo: 0, cerca: 1, lejos: 2 };
const cause = { sourceId: "combat" };

/** The NPCs present in the active scene that can still be fought. */
export function hostileTargets(state: Projection, sessionId: string): Map<string, string> {
  const scene = projectScene(state, sessionId);
  return new Map([...scene?.npcs.values() ?? []].filter(({ disposition }) => disposition !== DEFEATED)
    .map(({ id, name }) => [id, name]));
}

/**
 * Kit NPCs fight with the same rank-E stat blocks the legacy demo used, a monster the Game Master spawned at the rank the
 * engine gave it, and authored bosses get the boss template.
 */
export function kitMonster(
  id: string, name: string, boss?: CampaignPackageV2["kit"]["bosses"][number], spawnedRank: MonsterSheet["rank"] = "E",
): MonsterSheet {
  const { rank = spawnedRank, hp: maxHp, ...stats } = boss?.stats ?? {};
  return createMonster(rank, { ...stats, maxHp, id, name, isBoss: boss !== undefined, zone: "cuerpo_a_cuerpo" });
}

export function kitBossForNpc(bosses: CampaignPackageV2["kit"]["bosses"], id: string, selected?: string) {
  return bosses.find((variant) => variant.id === selected && variant.npcId === id)
    ?? bosses.find(({ npcId }) => npcId === id);
}

function kitBosses(state: Projection) {
  const campaign = state.run.campaignPackage === undefined ? undefined : parseAdventurePackage(state.run.campaignPackage);
  return campaign?.schemaVersion === 2 ? campaign.kit.bosses : [];
}

/** The danger tier an NPC fights at in an ambush: its d20 numbers, its bestiary entry's tier, or 1 for a generic stat block. */
export function ambusherTier(state: Projection, npcId: string): number {
  const npc = state.sceneWorld?.npcs.get(npcId);
  const table = systemTable(state.run.ruleset);
  if (table) return table.bestiary?.find(({ id }) => id === (npc?.monsterId ?? npcId))?.tier ?? 1;
  return monsterTier(kitMonster(npcId, npc?.name ?? npcId, kitBossForNpc(kitBosses(state), npcId, state.generatedWorld?.bossId), npc?.rank));
}

/** What an ambush may throw at the heroes standing in this session's scene, at a place of `placeTier` (by default where they are). */
export function partyAmbushBudget(state: Projection, sessionId: string, placeTier?: number): AmbushBudget {
  const here = new Set(presentHeroes(state, sessionId));
  const sceneId = projectScene(state, sessionId)?.id;
  const tier = placeTier ?? (sceneId && state.sceneWorld ? dangerTier(state.sceneWorld, sceneId) : 1);
  return ambushBudget(tier, projectPartyCharacters(state).filter(({ id, hp }) => here.has(id) && hp > 0));
}

/**
 * Rolls initiative for the standing party against present scene NPCs and starts the engine's turn order. An ambush
 * passes its budget, and each ambusher fights sized to it.
 */
export function openEncounter(
  read: () => Projection, sessionId: string, npcIds: readonly string[], record: CombatRecorder, ambush?: AmbushBudget,
) {
  const state = read();
  if (state.sessions.get(sessionId)?.combat) throw new Error("Ya hay un combate en curso");
  const present = hostileTargets(state, sessionId);
  const bosses = kitBosses(state);
  const monsters = npcIds.map((id) => {
    const name = present.get(id);
    if (!name) throw new Error(`Ese PNJ no está presente para pelear: ${id}`);
    const monster = kitMonster(id, name, kitBossForNpc(bosses, id, state.generatedWorld?.bossId), state.sceneWorld?.npcs.get(id)?.rank);
    return ambush ? sizeAmbusher(monster, ambush) : monster;
  });
  const withTable = new Set(presentHeroes(state, sessionId));
  const heroes = [...projectCharacterSheets(state).values()].filter(({ id, hp, caido }) => withTable.has(id) && hp > 0 && !caido);
  if (!monsters.length || !heroes.length) throw new Error("El combate requiere al menos un héroe en pie y un adversario");
  const key = `open-${state.seq}`;
  const rolled = record({
    type: "resolve_rule",
    action: "roll_initiative",
    args: {
      combatants: [
        ...heroes.map(({ id, stats }) => ({ id, isPlayer: true, agi: stats.AGI })),
        ...monsters.map((monster) => ({ id: monster.id, isPlayer: false, agi: monster.agi, monster })),
      ],
    },
  }, key);
  const outcome = rolled.type === "rule_resolved" ? rolled.payload.outcome as { kind?: string; entries?: { id: string; total: number }[] } : {};
  if (outcome.kind !== "initiative_rolled" || !outcome.entries) throw new Error("Se esperaba la iniciativa");
  const started = record({ type: "start_combat", order: outcome.entries.map(({ id, total }) => ({ id, initiative: total })) }, `${key}-order`);
  return [rolled, started];
}

/**
 * Runs the engine's turn order until a standing hero can act or the fight ends: resolves turn starts,
 * plays monster turns, takes out the dead, and on victory grants XP and marks beaten NPCs.
 */
export function advanceCombat(
  read: () => Projection, sessionId: string, record: CombatRecorder,
  { handOff, allowSpecial = true }: { handOff?: string; allowSpecial?: boolean } = {},
): CanonEvent[] {
  const events: CanonEvent[] = [];
  const apply = (command: Command, key = `c${read().seq}`) => {
    if (command.type === "next_turn") handOff = undefined;
    const event = record(command, key);
    events.push(event);
    return event;
  };
  for (let step = 0; step < 200; step++) {
    const state = read();
    const combat = state.sessions.get(sessionId)?.combat;
    const local = state.sceneWorld?.actions.get(sessionId);
    if (!combat || !local) return events;
    const heroes = projectCharacterSheets(state);
    const active = combat.order.filter(({ active }) => active).map(({ id }) => id);
    const foes = combat.order.filter(({ id }) => local.monsters.has(id));
    const party = active.filter((id) => heroes.has(id));
    const participants = combat.order.map(({ id }) => id);
    const noFoes = !foes.some(({ id, active }) => active && local.monsters.get(id)!.hp > 0);
    const noParty = party.every((id) => heroes.get(id)!.hp <= 0);
    const ended = noFoes || noParty;
    const sources = new Set(ended ? participants : participants.filter((id) =>
      (local.monsters.get(id)?.hp ?? Infinity) <= 0 || heroes.get(id)?.deathSaves.dead));
    for (const command of combatRecovery(state, participants, sources, ended)) {
      apply(command, `recover-${state.seq}-${command.playerId}`);
    }
    if (noFoes) {
      if (combat.order.some(({ truce }) => truce)) apply({ type: "end_combat", reason: "truce" }, "truce-end");
      else if (foes.every(({ id }) => local.monsters.get(id)!.hp <= 0)) finish(state, sessionId, foes.map(({ id }) => id), party, apply);
      else apply({ type: "end_combat", reason: "ended" }, "no-foes-end");
      return events;
    }
    if (noParty) {
      const escaped = state.sessions.get(sessionId)?.escapePositions;
      const survivors = participants.filter((id) => escaped?.has(id) && (heroes.get(id)?.hp ?? 0) > 0 && !heroes.get(id)?.caido);
      const fallen = participants.filter((id) => !escaped?.has(id) && (heroes.get(id)?.hp ?? Infinity) <= 0);
      apply(survivors.length
        ? { type: "end_combat", reason: "partial_retreat", survivors, fallen }
        : { type: "end_combat", reason: "party_defeated" }, "loss-end");
      const travel = survivors.length ? retreatTravel(read(), sessionId, survivors[0]) : undefined;
      if (travel) recordTravel(travel, "retreat-travel", read, apply);
      return events;
    }
    const actor = combat.actor;
    if (!actor || !active.includes(actor)) {
      apply({ type: "next_turn" });
      continue;
    }
    const monster = local.monsters.get(actor);
    const hero = heroes.get(actor);
    if (!local.started) {
      if ((monster && monster.hp <= 0) || hero?.deathSaves.dead) apply({ type: "leave_combat", id: actor, reason: "dead" });
      else apply({ type: "resolve_rule", action: "start_turn", args: { actorId: actor } });
      continue;
    }
    if (monster) {
      playMonster(read, sessionId, actor, allowSpecial, (command) => apply(command));
      apply({ type: "next_turn" });
      continue;
    }
    const spent = actor === handOff || (local.actions.get(actor)?.used ?? 0) > 0 || local.deferredStuns.has(actor);
    if (hero && hero.hp > 0 && !hero.caido && !spent) return events;
    apply({ type: "next_turn" });
  }
  throw new Error("El combate no avanzó a un turno jugable");
}

/**
 * Takes the heroes who escaped through one exit, carried allies included, to where they fled; anyone who did not
 * escape stays behind in the room. Undefined when the escapes split across exits or that route is closed.
 */
export function retreatTravel(state: Projection, sessionId: string, sourceId: string): Extract<Command, { type: "travel" }> | undefined {
  const escapes = state.sessions.get(sessionId)?.escapePositions;
  const escaped = presentHeroes(state, sessionId).filter((id) => escapes?.has(id));
  const positions = escaped.map((id) => escapes!.get(id)!);
  const scene = projectScene(state, sessionId);
  const [position] = positions;
  if (!position || !scene || positions.some(({ exitId, sceneId }) => exitId !== position.exitId || sceneId !== scene.id)) {
    return undefined;
  }
  const route = scene.reachableExits.find(({ id }) => id === position.exitId);
  if (!route || routeNeed(state, sessionId, route)) return undefined;
  return { type: "travel", sceneId: scene.id, routeId: route.id, actorIds: escaped, cause: { sourceId } };
}

function finish(
  state: Projection, sessionId: string, foes: readonly string[], party: readonly string[],
  apply: (command: Command, key: string) => CanonEvent,
) {
  const local = state.sceneWorld!.actions.get(sessionId)!;
  const xp = foes.reduce((sum, id) => sum + local.monsters.get(id)!.xp, 0);
  // Fixed keys: these grants change nothing the next decision reads, so a retried victory must find its receipts.
  if (xp > 0) for (const playerId of party) apply({ type: "grant_xp", playerId, amount: xp }, `win-xp-${playerId}`);
  const scene = projectScene(state, sessionId);
  for (const npcId of foes) {
    if (scene?.npcs.has(npcId)) {
      apply({ type: "change_npc_disposition", sceneId: scene.id, npcId, disposition: DEFEATED, cause }, `win-npc-${npcId}`);
    }
  }
  apply({ type: "end_combat", reason: "party_won" }, "win-end");
}

/** A monster closes on the nearest standing hero it can reach and strikes with each of its actions, preferring fresh targets. */
function playMonster(read: () => Projection, sessionId: string, id: string, allowSpecial: boolean, apply: (command: Command) => CanonEvent) {
  const attacked = new Set<string>();
  let moved = false;
  for (;;) {
    const state = read();
    const local = state.sceneWorld!.actions.get(sessionId)!;
    const monster = local.monsters.get(id)!;
    if (monster.hp <= 0 || (local.actions.get(id)?.used ?? 0) >= monster.actionsPerRound) return;
    if (bossTactic(state, sessionId, id)) {
      apply({ type: "use_boss_tactic", actorId: id });
      continue;
    }
    const combat = state.sessions.get(sessionId)!.combat!;
    const scene = projectScene(state, sessionId)!;
    const heroes = projectCharacterSheets(state);
    const zone = local.positions.get(id) ?? monster.zone;
    const targets = combat.order.flatMap(({ id: heroId, active }) => {
      const hero = heroes.get(heroId);
      if (!active || !hero || hero.hp <= 0 || hero.caido) return [];
      const engaged = local.engagements.get(id) === heroId || local.engagements.get(heroId) === id;
      const heroZone = scene.positions.get(heroId) ?? hero.zone;
      return [{ id: heroId, zone: heroZone, engaged, inReach: combatDistance(zone, heroZone, engaged) <= REACH[monster.attackRange ?? "cuerpo_a_cuerpo"] }];
    });
    if (!targets.length) return;
    const inReach = targets.filter(({ inReach }) => inReach);
    if (!inReach.length) {
      if (moved || local.moved) return;
      moved = true;
      const target = targets.find(({ zone: z }) => z !== "lejos");
      const derribado = monster.conditions.some(({ kind }) => kind === "derribado");
      try {
        apply(derribado
          ? { type: "move_local", sceneId: scene.id, actorId: id, action: "stand_up", cause }
          : target
            ? { type: "move_local", sceneId: scene.id, actorId: id, action: "step", targetZone: "cuerpo_a_cuerpo", targetId: target.id, cause }
            : { type: "move_local", sceneId: scene.id, actorId: id, action: "step", targetZone: "cerca", cause });
      } catch {
        return;
      }
      continue;
    }
    const target = inReach.find(({ engaged, id: heroId }) => engaged && !attacked.has(heroId))
      ?? inReach.find(({ id: heroId }) => !attacked.has(heroId)) ?? inReach[0];
    attacked.add(target.id);
    try {
      const special = allowSpecial && combat.round >= 2 && monster.isBoss && monster.telegraphedSpecial;
      apply({ type: "resolve_rule", action: "act",
        args: { actorId: id, targetId: target.id, presetId: "atacar", ...(special && { special: true }) } });
    } catch {
      return;
    }
  }
}
