import { presentHeroes, projectScene, rulesetFor } from "@astarion/engine";
import type { CanonEvent, Command, Projection, RollRequest } from "@astarion/engine";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { CombatRecorder } from "./combat-driver.js";

export const systemTable = (ref: Projection["run"]["ruleset"]) => rulesetFor(ref)?.system?.table;

/** A roll's bonus terms named the way the table says them, such as the 5e "modificador". */
export function publicRollTerms(state: Projection, terms: RollRequest["terms"]): RollRequest["terms"] {
  const table = systemTable(state.run.ruleset);
  return terms.map((term) => ({ ...term, label: table?.rollLabel?.(term.label) ?? term.label }));
}

export function openSystemEncounter(read: () => Projection, sessionId: string, targetId: string, record: CombatRecorder) {
  const state = read();
  const scene = projectScene(state, sessionId);
  const npc = scene?.npcs.get(targetId);
  const kit = state.run.campaignPackage as CampaignPackageV2 | undefined;
  const monsterId = kit?.kit.npcs.find(({ id }) => id === targetId)?.monsterId;
  const table = systemTable(state.run.ruleset)!;
  if (!npc || npc.disposition === "defeated" || !table.turn) throw new Error("El objetivo no tiene una criatura disponible en esta escena.");
  const sheets = table.sheets(state);
  const heroes = presentHeroes(state, sessionId).filter((id) => sheets.some((sheet) => sheet.id === id && sheet.hp > 0));
  if (!heroes.length) throw new Error("El combate requiere un héroe en pie.");
  const events: CanonEvent[] = [];
  if (!sheets.some(({ id }) => id === targetId)) {
    const block = table.creature?.(npc.id, npc.name, monsterId ?? npc.id);
    if (!block) throw new Error("El objetivo no tiene una criatura disponible en esta escena.");
    events.push(record({ type: "resolve_rule", action: "create_character",
      args: block }, "create"));
  }
  events.push(record({ type: "resolve_rule", action: "roll_initiative", args: { actors: [...heroes, targetId] } }, "initiative"));
  const order = table.turn(read().systemState ?? null, sessionId)!.initiative;
  events.push(record({ type: "start_combat", order }, "start"));
  return events;
}

export function advanceSystemCombat(read: () => Projection, sessionId: string, record: CombatRecorder, handOff?: string) {
  const events: CanonEvent[] = [];
  const put = (command: Command) => events.push(record(command, `system-${read().seq}-${command.type}`));
  for (let step = 0; step < 100; step++) {
    const state = read();
    const combat = state.sessions.get(sessionId)?.combat;
    if (!combat) break;
    const table = systemTable(state.run.ruleset)!;
    const sheets = table.sheets(state);
    const turn = table.turn?.(state.systemState ?? null, sessionId);
    const order = sheets.filter(({ id }) => combat.order.some((slot) => slot.active && slot.id === id));
    const foes = order.filter(({ kind }) => kind === "monster");
    const heroes = order.filter(({ kind }) => kind === "character");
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
    const actor = order.find(({ id }) => id === combat.actor);
    if (actor && turn?.pendingAction) {
      put({ type: "resolve_rule", action: turn.pendingAction, args: { actorId: actor.id } });
      continue;
    }
    if (actor?.kind === "character" && actor.hp > 0 && handOff !== actor.id && !turn?.spentAction) {
      break;
    } else if (actor?.kind === "monster" && actor.hp > 0 && !turn?.spentAction) {
      const attack = table.enemyAction?.(actor, standing[0]);
      if (attack) put({ type: "resolve_rule", ...attack });
    }
    put({ type: "next_turn" });
    handOff = undefined;
  }
  return events;
}
