// Thin read-only adapter from the engine's d20 character sheet to the table
// protocol. It reads rule tables; it never resolves rules.
import { ARMORS, CONSUMABLES, calcDefense, JOBS, JOB_SKILLS, rangoForLevel, SKILL_LABELS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import type { Sheet } from "../src/protocol/table.ts";

const dice = ({ count, sides }: { count: number; sides: number }) => `${count}d${sides}`;

export function tableSheet(hero: CharacterSheet): Sheet {
  const job = JOBS[hero.job];
  const tierSkills = Object.values(job.tierSkills).flat();
  const abilityIds = [...new Set([job.signatureSkill, ...hero.jobSkills, ...tierSkills])];
  return {
    id: hero.id,
    name: hero.name,
    job: job.name,
    gender: hero.gender,
    level: hero.level,
    xp: hero.xp,
    hp: hero.hp,
    maxHp: hero.maxHp,
    mp: hero.mp,
    maxMp: hero.maxMp,
    defense: calcDefense(hero.stats.AGI, hero.armor),
    rank: rangoForLevel(hero.level),
    stats: hero.stats,
    skills: hero.trainedSkills.map((id) => ({ id, label: SKILL_LABELS[id] })),
    abilities: abilityIds.flatMap((id) => {
      const skill = JOB_SKILLS[id];
      return skill
        ? [{ id, name: skill.name, cost: skill.mpCost, summary: skill.summary, tier: skill.tier, learned: hero.jobSkills.includes(id) }]
        : [];
    }),
    inventory: {
      weapons: hero.inventory.weapons.map((id) => {
        const weapon = WEAPONS[id];
        return {
          id, name: weapon.name, detail: `${dice(weapon.damage)} · ${weapon.stats.join("/")}`, equipped: hero.weapon === id,
          damage: dice(weapon.damage), stats: [...weapon.stats],
        };
      }),
      armor: hero.inventory.armors.map((id) => ({
        id, name: ARMORS[id].name, detail: `+${ARMORS[id].defBonus} DEF`, equipped: hero.armor === id,
      })),
      consumables: Object.values(CONSUMABLES).map(({ id, name, dice: heal, bonus, resource }) => ({
        id, name, count: hero.inventory.consumables[id] ?? 0,
        detail: `Recupera ${dice(heal)} + ${bonus} ${resource === "hp" ? "PV" : "PM"}`,
      })),
      coins: hero.inventory.coins,
    },
    conditions: hero.conditions.map(({ kind }) => kind),
    down: hero.caido,
  };
}
