import { DIFFICULTIES, JOB_SKILLS, SKILL_LABELS } from "@astarion/engine/rulesets/d20";
import type { d20Canon } from "./d20.js";

type Hero = ReturnType<typeof d20Canon>["party"][number];
type QuerySheet = Pick<Hero, "hp" | "maxHp" | "mp" | "maxMp" | "jobSkills" | "trainedSkills" | "abilities">;

const words = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const list = new Intl.ListFormat("es-UY");
const ranges = { self: "solo vos", cuerpo_a_cuerpo: "cuerpo a cuerpo", cerca: "cerca", lejos: "lejos" };
const help = "Podés preguntar por tus puntos de vida o maná, tus habilidades y sus alcances, o reglas como las acciones por turno y la ventaja.";

export function answerQuery(sheet: QuerySheet, question: string): string {
  const text = words(question);
  const wantsCost = /\b(?:costos?|cuesta[n]?|gasta[n]?)\b/.test(text);
  const ownStatus = /\b(?:tengo|me quedan?|me restan?|como estoy)\b/.test(text)
    || /\bmis? (?:puntos de )?(?:pv|hp|vida|pm|mp|mana|estado)\b/.test(text)
    || /^(?:pv|hp|vida|pm|mp|mana|estado|pv y pm|vida y mana)$/.test(text);
  const health = /\b(?:pv|hp|vida)\b/.test(text);
  const mana = /\b(?:pm|mp|mana)\b/.test(text);
  const answers: string[] = [];
  if (!wantsCost && (health || mana) && !ownStatus) {
    return "No puedo dar los puntos de vida o maná de otro personaje. Preguntame por los tuyos.";
  }
  if (!wantsCost && ownStatus) {
    const general = /\b(?:estado|como estoy)\b/.test(text);
    if (health || general) answers.push(`Tenés ${sheet.hp} de ${sheet.maxHp} puntos de vida.`);
    if (mana || general) answers.push(`Tenés ${sheet.mp} de ${sheet.maxMp} puntos de maná.`);
  }

  const skillList = /\b(?:habilidades|hechizos|conjuros)\b/.test(text);
  const wantsTraining = /\b(?:entrenad[oa]s?|entrenamientos?)\b/.test(text);
  const wantsRange = /\b(?:alcance|distancia|rango de ataque)\b/.test(text);
  const known = sheet.jobSkills.map((id) => JOB_SKILLS[id]).filter(Boolean);
  const named = known.filter(({ name }) => ` ${text} `.includes(` ${words(name)} `));
  const skillDetail = (skill: (typeof known)[number]) => {
    const range = sheet.abilities.find(({ id }) => id === skill.id)?.range;
    return `${skill.name}: ${skill.mpCost} PM${range ? `, alcance ${ranges[range]}` : ""}. ${skill.summary}`;
  };
  if (named.length) answers.push(...named.map(skillDetail));
  else if (skillList && !wantsTraining) {
    answers.push(known.length ? `Conocés estas habilidades de profesión: ${list.format(known.map(({ name }) => name))}.`
      : "No tenés habilidades de profesión anotadas.");
    if (wantsRange || wantsCost) answers.push(...known.map(skillDetail));
  } else if (wantsRange && /\b(?:arma|ataque)\b/.test(text)) {
    const attack = sheet.abilities.find(({ id }) => id === "atacar");
    if (attack?.range) answers.push(`${attack.name} tiene alcance ${ranges[attack.range]}.`);
  }
  if (wantsTraining || (skillList && !named.length && sheet.trainedSkills.length)) {
    answers.push(sheet.trainedSkills.length
      ? `Tenés entrenamiento en ${list.format(sheet.trainedSkills.map((skill) => SKILL_LABELS[skill]))}.`
      : "No tenés habilidades entrenadas anotadas.");
  }

  if (/\b(?:acciones?|movimientos?|mover(?:me|se)?)\b/.test(text) && /\b(?:turno|combate)\b/.test(text)) {
    answers.push("En combate, por turno podés hacer una acción y moverte un paso entre zonas. El movimiento no gasta la acción.");
  }
  if (/\b(?:ventaja|desventaja)\b/.test(text)) {
    answers.push("Con ventaja tirás dos d20 y te quedás con el mayor; con desventaja, con el menor. No se acumulan y una cancela a la otra.");
  }
  if (/\b(?:pruebas?|dificultad|cd)\b/.test(text)) {
    answers.push("Para una prueba, tirás un d20, sumás el modificador del atributo y, si estás entrenado en la habilidad, tu rango. "
      + `Igualar o superar la dificultad alcanza: fácil ${DIFFICULTIES.facil}, media ${DIFFICULTIES.media}, difícil ${DIFFICULTIES.dificil}, `
      + `muy difícil ${DIFFICULTIES.muy_dificil}, casi imposible ${DIFFICULTIES.casi_imposible}. `
      + "En una prueba válida, un 20 natural tiene éxito y un 1 natural falla, sin importar el total.");
  }
  return answers.join(" ") || help;
}
