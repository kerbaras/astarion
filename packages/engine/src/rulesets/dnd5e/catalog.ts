import { dnd5eCatalogSchema } from "@astarion/package-schema";
import type { Dnd5eClass, Dnd5eMonster } from "@astarion/package-schema";
import type { z } from "zod";
import { classes } from "./catalog-classes.js";
import { monsters } from "./catalog-monsters.js";
import { spells } from "./catalog-spells.js";
import { abilityModifier } from "./mechanics.js";
import { characterSchema, CONDITIONS, SKILL_ABILITIES } from "./schemas.js";
import type { Ability, Condition } from "./schemas.js";

export const dnd5eCatalog = dnd5eCatalogSchema.parse({ classes, monsters, spells });
type CharacterInput = z.input<typeof characterSchema>;

export function withDnd5eClass(entry: Dnd5eClass,
  character: Omit<CharacterInput, "kind" | "saves" | "hitDice" | "spellSlots" | "pactSlots">) {
  const level = character.level ?? 1;
  const row = entry.levels[level - 1];
  if (!row) throw new Error(`Invalid class level: ${level}`);
  const slots = Object.fromEntries((row.slots ?? []).flatMap((max, i) => max ? [[String(i + 1), { max, remaining: max }]] : []));
  return characterSchema.parse({
    ...character, kind: "character", saves: entry.saves,
    hitDice: [{ sides: entry.hitDie, max: level, remaining: level }],
    ...(entry.spellcasting?.progression === "pact" ? { pactSlots: slots } : { spellSlots: slots }),
  });
}

export function fromDnd5eMonster(entry: Dnd5eMonster, id = entry.id, name = entry.name) {
  const affinities = (types: Dnd5eMonster["immunities"]) => types.map((type) => ({ type }));
  const saves = Object.keys(entry.proficiencies).flatMap((key) => key.startsWith("saving-throw-")
    ? [key.slice("saving-throw-".length) as Ability] : []);
  const skills = Object.fromEntries(Object.entries(SKILL_ABILITIES).flatMap(([skill, ability]) => {
    const bonus = entry.proficiencies[`skill-${skill.replaceAll("_", "-")}`];
    if (bonus === undefined) return [];
    const trained = bonus - abilityModifier(entry.abilities[ability]);
    return [[skill, trained === 2 * entry.proficiency ? 2 : 1]];
  }));
  const attacks = Object.fromEntries(entry.attacks.flatMap(({ id, bonus, reach, range, damage }) => {
    const data = {
      ability: "str" as const, bonus: bonus - abilityModifier(entry.abilities.str),
      damage: damage.map(({ type, count, sides, flat }) => ({ type, dice: { count, sides }, ...(flat !== undefined && { flat }) })),
    };
    return [
      ...(reach ? [[id, { ...data, kind: "melee", reach }]] : []),
      ...(range ? [[reach ? `${id}-ranged` : id, { ...data, kind: "ranged", range }]] : []),
    ];
  }));
  return characterSchema.parse({
    id, name, kind: "monster", abilities: entry.abilities, ac: entry.ac, maxHp: entry.hp, proficiency: entry.proficiency,
    saves, skills, attacks,
    vulnerabilities: affinities(entry.vulnerabilities), resistances: affinities(entry.resistances), immunities: affinities(entry.immunities),
    conditionImmunities: entry.conditionImmunities.filter((condition): condition is Condition =>
      CONDITIONS.some((known) => condition === known)),
  });
}
