import type { Dice } from "../../dice.js";
import type { Ability, Character, Condition, DamageType } from "./schemas.js";

export const abilityModifier = (score: number) => Math.floor((score - 10) / 2);
export const proficiencyBonus = (level: number) => 2 + Math.floor((level - 1) / 4);
export const modifier = (actor: Character, ability: Ability) => abilityModifier(actor.abilities[ability]);
export const proficiency = (actor: Character) => actor.proficiency ?? proficiencyBonus(actor.level);
export const maxHp = (actor: Character) => actor.exhaustion >= 4 ? Math.max(1, Math.floor(actor.maxHp / 2)) : actor.maxHp;
export const freshDeath = () => ({ successes: 0, failures: 0, stable: false, dead: false });

export function has(actor: Character, ...conditions: Condition[]): boolean {
  return conditions.some((condition) =>
    (condition === "unconscious" && actor.hp === 0 && !conditionImmune(actor, condition))
    || (actor.conditions.includes(condition) && !(condition === "poisoned" && actor.conditions.includes("petrified"))));
}

export function conditionImmune(actor: Character, condition: Condition): boolean {
  return actor.conditionImmunities.includes(condition) || (condition === "poisoned" && actor.conditions.includes("petrified"));
}

export function incapacitated(actor: Character): boolean {
  return actor.hp === 0 || actor.death.dead || has(actor, "incapacitated", "paralyzed", "petrified", "stunned", "unconscious");
}

export function d20(
  dice: Dice, roller: string, label: string, bonus: number, advantage?: boolean, disadvantage?: boolean,
) {
  const keep = advantage === disadvantage ? undefined : advantage ? "highest" : disadvantage ? "lowest" : undefined;
  const { faces, total } = dice.roll({
    roller, label, count: keep ? 2 : 1, sides: 20, ...(keep && { keep }), terms: [{ label: "modifier", value: bonus }],
  });
  if (keep && !faces) throw new Error("Advantage or disadvantage requires individual dice");
  const face = keep === "highest" ? Math.max(...faces!) : keep === "lowest" ? Math.min(...faces!) : total;
  return { faces, face, total: face + bonus, mode: keep === "highest" ? "advantage" : keep === "lowest" ? "disadvantage" : "normal" };
}

type Damage = { type: DamageType; amount: number };

export function applyDamage(actor: Character, components: Damage[], magical: boolean, critical: boolean) {
  const groups = new Map<DamageType, number>();
  for (const { type, amount } of components) groups.set(type, (groups.get(type) ?? 0) + amount);
  const applies = (entries: Character["resistances"], type: DamageType) =>
    entries.some((entry) => entry.type === type && !(entry.nonmagical && magical));
  const petrified = has(actor, "petrified");
  const damage = Array.from(groups, ([type, raw]) => {
    const immune = (petrified && type === "poison") || applies(actor.immunities, type);
    const resistant = petrified || applies(actor.resistances, type);
    const vulnerable = applies(actor.vulnerabilities, type);
    return { type, raw, amount: immune ? 0 : (resistant ? Math.floor(raw / 2) : raw) * (vulnerable ? 2 : 1) };
  });
  const total = damage.reduce((sum, entry) => sum + entry.amount, 0);
  const absorbed = Math.min(actor.tempHp, total);
  const injury = total - absorbed;
  const target = { ...actor, death: { ...actor.death }, tempHp: actor.tempHp - absorbed, hp: Math.max(0, actor.hp - injury) };
  if (!actor.death.dead && total > 0 && target.hp === 0) {
    if (injury - actor.hp >= maxHp(actor) || !(actor.deathSaves ?? actor.kind === "character")) {
      target.death.dead = true;
      target.death.stable = false;
    } else if (actor.hp === 0) {
      target.death.stable = false;
      target.death.failures = Math.min(3, target.death.failures + (critical ? 2 : 1));
      target.death.dead = target.death.failures === 3;
    } else if (has(target, "unconscious") && !has(target, "prone") && !conditionImmune(target, "prone")) {
      target.conditions = [...target.conditions, "prone"];
    }
  }
  return { damage, total, absorbed, target };
}

export function heal(actor: Character, amount: number): Character {
  if (actor.death.dead || amount === 0) return actor;
  return { ...actor, hp: Math.min(maxHp(actor), actor.hp + amount), death: freshDeath() };
}
