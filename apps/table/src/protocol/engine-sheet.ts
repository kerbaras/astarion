// Thin read-only adapter from the engine's d20 character sheet to the table
// protocol. It reads rule tables; it never resolves rules.
import { ARMORS, CONSUMABLES, calcDefense, JOBS, JOB_SKILLS, rangoForLevel, SKILL_LABELS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import type { SystemSheet } from "@astarion/engine";
import type { Sheet } from "./table.ts";

const dice = ({ count, sides }: { count: number; sides: number }) => `${count}d${sides}`;

export function tableSystemSheet(hero: SystemSheet & { systemLabel: string }): Sheet {
  return {
    id: hero.id, name: hero.name, job: hero.job, level: hero.level, xp: 0, hp: hero.hp, maxHp: hero.maxHp, mp: 0, maxMp: 0,
    defense: hero.defense, stats: { FUE: 0, AGI: 0, PER: 0, VIT: 0, INT: 0 },
    skills: [],
    abilities: [], inventory: { weapons: [], armor: [], consumables: [], coins: 0 },
    conditions: hero.conditions, down: hero.showVitals !== false && hero.hp === 0,
    system: { label: hero.systemLabel, defenseLabel: hero.defenseLabel, showVitals: hero.showVitals,
      attributes: hero.attributes, facts: hero.facts, resources: hero.resources },
  };
}

type StoryItem = { id: string; name: string; quantity: number };

export function tableSheet(hero: Omit<CharacterSheet, "abilities"> & { items?: readonly StoryItem[] }): Sheet {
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
      items: hero.items?.map(({ id, name, quantity }) => ({ id, name, count: quantity })) ?? [],
      coins: hero.inventory.coins,
    },
    conditions: hero.conditions.map(({ kind }) => kind),
    down: hero.caido,
  };
}
