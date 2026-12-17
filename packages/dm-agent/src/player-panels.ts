import { projectScene } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import { ARMORS, CONSUMABLES, JOBS, JOB_SKILLS, SKILL_LABELS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import type { CampaignPackage } from "@astarion/package-schema";
import { explorationContext } from "./exploration.js";
import { tableKnowledge } from "./table-knowledge.js";
import type { HeardLine } from "./table-knowledge.js";
import { routeNeed } from "./turn-plan.js";

export function playerScene(state: Projection, sessionId: string, playerId: string, campaign?: CampaignPackage,
  narration: readonly HeardLine[] = []) {
  const knowledge = tableKnowledge(state, sessionId, undefined, narration);
  const travelOption = (id: string) => {
    const name = knowledge.sceneName(id);
    return name ? `Ir a ${name}` : "Seguir por el camino";
  };
  const scene = projectScene(state, sessionId);
  if (scene) {
    const { authoredText } = tableKnowledge(state, sessionId, [playerId]);
    return {
      name: scene.name,
      frame: scene.sensoryFrame === undefined ? undefined : authoredText(scene.sensoryFrame),
      clues: [...scene.clues.values()].filter(({ discoveries }) =>
        discoveries.some(({ recipients }) => recipients.includes(playerId))).map(({ fact }) => authoredText(fact)),
      options: [...new Set(scene.reachableExits.flatMap((route) => {
        return routeNeed(state, sessionId, route) ? [] : [travelOption(route.to)];
      }))],
    };
  }
  const location = state.world.locations.get(state.world.partyLocationId ?? "");
  if (!campaign || state.sceneWorld || !location) return null;
  const context = explorationContext(campaign, state, sessionId, true);
  return {
    name: location.name,
    frame: location.description,
    clues: [],
    options: [...new Set([
      ...(context?.exits.map(({ id }) => travelOption(id)) ?? []),
      ...(context?.encounterTargets.map(({ name }) => `Atacar a ${name}`) ?? []),
    ])],
  };
}

export function playerSheet(hero: CharacterSheet, inspiration = 0) {
  const { name, job, level, xp, hp, maxHp, mp, maxMp, stats, trainedSkills, jobSkills, inventory } = hero;
  return {
    name, job: JOBS[job].name, level, xp, hp, maxHp, mp, maxMp, inspiration,
    stats: Object.entries(stats).map(([stat, value]) => `${stat} ${value >= 0 ? "+" : ""}${value}`),
    skills: [
      ...trainedSkills.map((skill) => SKILL_LABELS[skill]),
      ...jobSkills.flatMap((id) => {
        const skill = JOB_SKILLS[id];
        return skill ? [`${skill.name} (${skill.mpCost} PM)`] : [];
      }),
    ],
    inventory: [
      ...inventory.weapons.map((id) => WEAPONS[id].name),
      ...inventory.armors.map((id) => ARMORS[id].name),
      ...Object.values(CONSUMABLES).flatMap(({ id, name }) =>
        inventory.consumables[id] > 0 ? [`${name} × ${inventory.consumables[id]}`] : []),
      ...(inventory.coins > 0 ? [`Monedas × ${inventory.coins}`] : []),
    ],
  };
}
