import { ARMORS, combatDistance, CONSUMABLES, JOB_SKILLS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CampaignPackage } from "@astarion/package-schema";
import { z } from "zod";
import { engagedForAttack } from "./d20.js";
import type { d20Canon } from "./d20.js";

type Snapshot = ReturnType<typeof d20Canon>;
type StatusView = {
  hero: Snapshot["party"][number];
  combat: Snapshot["combat"];
  items: ReadonlyMap<string, number>;
  itemDefinitions: CampaignPackage["rules"]["items"];
  itemNames?: ReadonlyMap<string, string>;
};

const list = new Intl.ListFormat("es-UY");
const maxPoints = (value: number, max: number, resource: string) => `${value} de ${max} puntos de ${resource}`;

export const statusReportSchema = z.strictObject({
  heroId: z.string().min(1).describe("ID del héroe que pregunta, no de otro jugador"),
  fields: z.array(z.enum(["hp", "mp", "spells", "items"])).min(1).max(4).optional(),
  target: z.strictObject({
    id: z.string().min(1).optional().describe("ID del adversario visible, si se identifica"),
    detail: z.enum(["hp", "visible", "interrupt"]),
  }).optional(),
});

const visibleStates = {
  derribado: "en el suelo", aturdido: "bajo un efecto de aturdimiento",
  envenenado: "bajo un efecto de veneno", asustado: "bajo un efecto de miedo",
};

function describeInventory({ hero, items, itemDefinitions, itemNames }: StatusView) {
  const { weapons, armors, consumables, coins } = hero.inventory;
  const possessions = [
    ...weapons.map((id) => WEAPONS[id].name),
    ...armors.map((id) => ARMORS[id].name),
    ...Object.values(CONSUMABLES).map(({ id, name }) => `${name} × ${consumables[id]}`),
    ...(coins > 0 ? [`${coins} ${coins === 1 ? "moneda" : "monedas"}`] : []),
    ...[...items].flatMap(([id, quantity]) => {
      if (id === "coins" || quantity <= 0) return [];
      const definition = itemDefinitions[id];
      const name = definition && typeof definition === "object" && "name" in definition && typeof definition.name === "string"
        ? definition.name : itemNames?.get(id) ?? id.replaceAll("_", " ");
      return [`${name} × ${quantity}`];
    }),
  ];
  return `En tu inventario: ${list.format(possessions)}.`;
}

function describeEnemy({ hero, combat }: StatusView, target: NonNullable<z.infer<typeof statusReportSchema>["target"]>) {
  const enemies = combat.active ? combat.monsters.filter(({ id, defeated }) =>
    !defeated && combat.initiative.includes(id) && (!target.id || target.id === id)) : [];
  const matching = target.detail === "interrupt" ? enemies.filter(({ specialReady }) => specialReady) : enemies;
  if (!matching.length) return target.detail === "interrupt"
    ? "No hay un golpe especial anunciado que coincida con esa pregunta."
    : "No hay un enemigo visible en combate que coincida con esa pregunta.";
  if (matching.length > 1) return `¿A qué enemigo te referís: ${list.format(matching.map(({ name }) => name))}?`;
  const [enemy] = matching;
  if (target.detail === "interrupt") {
    return `${enemy.name} tiene preparado «${enemy.telegraphedSpecial}». Si queda fuera de combate antes de atacar, no lo ejecuta. `
      + "Aturdir al enemigo le quita una acción, pero no cancela el especial: todavía puede usarlo en su primer ataque válido.";
  }
  const hp = `${enemy.name} tiene ${maxPoints(enemy.hp, enemy.maxHp, "vida")}.`;
  if (target.detail === "hp") return hp;
  const distance = combatDistance(hero.zone, enemy.zone, engagedForAttack(combat, hero.id, enemy.id));
  const conditions = [...new Set(enemy.conditions.map(({ kind }) => visibleStates[kind]))];
  return [hp, `Está ${["cuerpo a cuerpo con vos", "cerca de vos", "lejos de vos"][distance]}.`,
    conditions.length && `Está ${list.format(conditions)}.`,
    enemy.specialReady ? `Tiene preparado «${enemy.telegraphedSpecial}».` : "No tiene un golpe especial anunciado."].filter(Boolean).join(" ");
}

export function renderStatus(view: StatusView, { fields, target }: z.infer<typeof statusReportSchema>, shared: boolean) {
  const { hero } = view;
  const answers = [...new Set(fields)].map((field) => {
    switch (field) {
      case "hp": return `Tenés ${maxPoints(hero.hp, hero.maxHp, "vida")}.`;
      case "mp": return `Tenés ${maxPoints(hero.mp, hero.maxMp, "maná")}.`;
      case "items": return describeInventory(view);
      case "spells": {
        const known = hero.jobSkills.map((id) => JOB_SKILLS[id]).filter(Boolean);
        return known.length ? `Conocés estas habilidades: ${list.format(known.map(({ name, mpCost }) =>
          `${name} (${mpCost} ${mpCost === 1 ? "punto" : "puntos"} de maná)`))}.` : "No tenés habilidades de profesión anotadas.";
      }
    }
  });
  if (target) answers.push(describeEnemy(view, target));
  if (shared && answers.length) answers[0] = `${hero.name}, ${answers[0][0].toLowerCase()}${answers[0].slice(1)}`;
  return answers.join(" ");
}
