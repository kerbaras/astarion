import { presentHeroes, projectScene } from "@astarion/engine";
import type { CanonEvent, Command, Projection } from "@astarion/engine";
import { dnd5eCatalog, dnd5eRuleset, dnd5eState, fromDnd5eMonster, withDnd5eClass } from "@astarion/engine/rulesets/dnd5e";
import type { JobId } from "@astarion/engine/rulesets/d20";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { CombatRecorder } from "./combat-driver.js";

export const uses5e = (ref: Projection["run"]["ruleset"]) =>
  ref.id === dnd5eRuleset.id && ref.version === dnd5eRuleset.version;

export const actors5e = (state: Projection) => dnd5eState(state.systemState ?? null).actors;

const classes = { guerrero: "fighter", asesino: "rogue", mago: "wizard", sanador: "cleric" } as const;
export const className5e = (job: JobId) => dnd5eCatalog.classes.find(({ id }) => id === classes[job])!.name;
export const spells5e = (job: JobId) => dnd5eCatalog.spells.filter(({ id }) =>
  (job === "mago" && ["fire-bolt", "magic-missile"].includes(id)) || (job === "sanador" && ["sacred-flame", "inflict-wounds"].includes(id)));
export function casting5e(state: Projection, actorId: string) {
  const job = (state.party.get(actorId)?.sheet as { job?: JobId } | undefined)?.job;
  if (job === "mago") return { ability: "int", spells: spells5e(job) } as const;
  if (job === "sanador") return { ability: "wis", spells: spells5e(job) } as const;
}

export function starter5e(id: string, name: string, job: JobId) {
  const entry = dnd5eCatalog.classes.find(({ id }) => id === classes[job])!;
  const caster = job === "mago" || job === "sanador";
  const ability = job === "asesino" ? "dex" : "str";
  const attackId = job === "asesino" ? "dagger" : caster ? "quarterstaff" : "longsword";
  return withDnd5eClass(entry, {
    id, name, abilities: { str: job === "guerrero" ? 16 : 10, dex: job === "asesino" ? 16 : 14, con: 14,
      int: job === "mago" ? 16 : 10, wis: job === "sanador" ? 16 : 12, cha: 8 },
    ac: job === "guerrero" ? 16 : job === "sanador" ? 14 : job === "asesino" ? 14 : 12,
    maxHp: entry.hitDie + 2,
    attacks: { [attackId]: { ability, kind: "melee", proficient: true,
      damage: [{ type: caster ? "bludgeoning" : job === "asesino" ? "piercing" : "slashing",
        dice: { count: 1, sides: caster ? 6 : job === "asesino" ? 4 : 8 }, addAbility: true }] } },
  });
}

export function encounter5e(read: () => Projection, sessionId: string, targetId: string, record: CombatRecorder) {
  const state = read();
  const scene = projectScene(state, sessionId);
  const npc = scene?.npcs.get(targetId);
  const kit = state.run.campaignPackage as CampaignPackageV2 | undefined;
  const monsterId = kit?.kit.npcs.find(({ id }) => id === targetId)?.monsterId;
  const block = dnd5eCatalog.monsters.find(({ id }) => id === monsterId);
  if (!npc || npc.disposition === "defeated" || !block) throw new Error("El objetivo no tiene una criatura 5e disponible en esta escena.");
  const heroes = presentHeroes(state, sessionId).filter((id) => actors5e(state)[id]?.hp > 0);
  if (!heroes.length) throw new Error("El combate requiere un héroe en pie.");
  const events: CanonEvent[] = [];
  if (!Object.hasOwn(actors5e(state), targetId)) {
    events.push(record({ type: "resolve_rule", action: "create_character",
      args: { character: fromDnd5eMonster(block, npc.id, npc.name) } }, "create"));
  }
  events.push(record({ type: "resolve_rule", action: "roll_initiative", args: { actors: [...heroes, targetId] } }, "initiative"));
  const order = dnd5eState(read().systemState ?? null).turns[sessionId].initiative;
  events.push(record({ type: "start_combat", order }, "start"));
  return events;
}

export function advance5e(read: () => Projection, sessionId: string, record: CombatRecorder, handOff?: string) {
  const events: CanonEvent[] = [];
  const put = (command: Command) => events.push(record(command, `5e-${read().seq}-${command.type}`));
  for (let step = 0; step < 100; step++) {
    const state = read();
    const combat = state.sessions.get(sessionId)?.combat;
    if (!combat) break;
    const { actors, turns } = dnd5eState(state.systemState ?? null);
    const order = combat.order.filter(({ active }) => active).map(({ id }) => actors[id]);
    const foes = order.filter(({ kind }) => kind === "monster");
    const heroes = order.filter(({ kind, death }) => kind === "character" && !death.dead);
    const standing = heroes.filter(({ hp }) => hp > 0);
    if (!foes.some(({ hp }) => hp > 0) || !standing.length) {
      const won = !foes.some(({ hp }) => hp > 0);
      const scene = projectScene(state, sessionId);
      if (won && scene) for (const foe of foes.filter(({ hp }) => hp === 0)) {
        put({ type: "change_npc_disposition", sceneId: scene.id, npcId: foe.id, disposition: "defeated", cause: { sourceId: "combat" } });
      }
      put({ type: "end_combat", reason: won ? "party_won" : "party_defeated" });
      break;
    }
    const actor = combat.actor ? actors[combat.actor] : undefined;
    if (actor && turns[sessionId]?.pendingDeathSave) {
      put({ type: "resolve_rule", action: "death_save", args: { actorId: actor.id } });
      continue;
    }
    if (actor && actor.death.dead && combat.order.some(({ id, active }) => id === actor.id && active)) {
      put({ type: "leave_combat", id: actor.id, reason: "dead" });
    } else if (actor?.kind === "character" && actor.hp > 0 && handOff !== actor.id && !turns[sessionId]?.spentAction) {
      break;
    } else if (actor?.kind === "monster" && !turns[sessionId]?.spentAction) {
      const attackId = Object.keys(actor.attacks)[0];
      if (attackId) put({ type: "resolve_rule", action: "attack", args: {
        actorId: actor.id, targetId: standing[0].id, attackId, distance: actor.attacks[attackId].kind === "ranged" ? 10 : 5,
      } });
    }
    put({ type: "next_turn" });
    handOff = undefined;
  }
  return events;
}
