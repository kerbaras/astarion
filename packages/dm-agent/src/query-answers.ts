import { DIFFICULTIES, JOB_SKILLS, SKILL_LABELS } from "@astarion/engine/rulesets/d20";
import type { d20Canon } from "./d20.js";

type Hero = ReturnType<typeof d20Canon>["party"][number];
type QuerySheet = Pick<Hero, "hp" | "maxHp" | "mp" | "maxMp" | "jobSkills" | "trainedSkills" | "abilities">;

const words = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const list = new Intl.ListFormat("es-UY");
const ranges = { self: "solo vos", cuerpo_a_cuerpo: "cuerpo a cuerpo", cerca: "cerca", lejos: "lejos" };
const help = "Podés preguntar por tus puntos de vida o maná, tus habilidades y sus alcances, o reglas como las acciones por turno y la ventaja.";
const cost = /\b(?:costos?|cuesta[n]?|gasta[n]?)\b/;
const range = /\b(?:alcance|distancia|rango de ataque)\b/;
const professions = /\b(?:habilidades(?! entrenad[ao]s?\b)|hechizos|conjuros)\b/;
const training = /\b(?:entrenad[oa]s?|entrenamientos?)\b/;
const nextQuestion = /\b(?:y(?: tambien)?|tambien) (?=(?:(?:en|de|a|por|con) )?(?:que|cuant[oa]s?|cual(?:es)?|como|quien(?:es)?|donde)\b)/;

function statusAnswers(sheet: QuerySheet, text: string): string[] {
  const ownStatus = /\b(?:tengo|me quedan?|me restan?|como estoy|yo|mi personaje)\b/.test(text)
    || /\bmis? (?:puntos de )?(?:pv|hp|vida|pm|mp|mana|estado)\b/.test(text)
    || /^(?:pv|hp|vida|pm|mp|mana|estado|pv y pm|vida y mana)$/.test(text);
  const health = /\b(?:pv|hp|vida)\b/.test(text);
  const mana = /\b(?:pm|mp|mana)\b/.test(text);
  if (!ownStatus) {
    return !cost.test(text) && (health || mana)
      ? ["No puedo dar los puntos de vida o maná de otro personaje. Preguntame por los tuyos."] : [];
  }
  const answers: string[] = [];
  const general = /\b(?:estado|como estoy)\b/.test(text);
  if (!cost.test(text) || /\b(?:tengo|tiene|me quedan?|le quedan?|me restan?|le restan?)\b/.test(text)) {
    if (health || general) answers.push(`Tenés ${sheet.hp} de ${sheet.maxHp} puntos de vida.`);
    if (mana || general) answers.push(`Tenés ${sheet.mp} de ${sheet.maxMp} puntos de maná.`);
  }
  return answers;
}

export function answerQuery(sheet: QuerySheet, question: string): string {
  const parts = question.split(/[¿?!;\n]/u).flatMap((part) => words(part).split(nextQuestion))
    .map((part) => part.trim()).filter(Boolean);
  const asks = (pattern: RegExp) => parts.some((part) => pattern.test(part));
  const answers = parts.flatMap((part) => statusAnswers(sheet, part));
  const skillList = asks(professions);
  const known = sheet.jobSkills.map((id) => JOB_SKILLS[id]).filter(Boolean);
  const mentions = (part: string, name: string) => ` ${part} `.includes(` ${words(name)} `);
  const detailsForList = skillList && parts.some((part) => (range.test(part) || cost.test(part))
    && (professions.test(part) || !known.some(({ name }) => mentions(part, name))));
  const skillDetail = (skill: (typeof known)[number]) => {
    const reach = sheet.abilities.find(({ id }) => id === skill.id)?.range;
    return `${skill.name}: ${skill.mpCost} PM${reach ? `, alcance ${ranges[reach]}` : ""}. ${skill.summary}`;
  };
  if (skillList) {
    answers.push(known.length ? `Conocés estas habilidades de profesión: ${list.format(known.map(({ name }) => name))}.`
      : "No tenés habilidades de profesión anotadas.");
  }
  answers.push(...known.filter(({ name }) => detailsForList || parts.some((part) => mentions(part, name))).map(skillDetail));
  if (parts.some((part) => range.test(part) && /\b(?:arma|ataque)\b/.test(part))) {
    const attack = sheet.abilities.find(({ id }) => id === "atacar");
    if (attack?.range) answers.push(`${attack.name} tiene alcance ${ranges[attack.range]}.`);
  }
  if (asks(training) || (skillList && sheet.trainedSkills.length && !asks(/\bde profesion\b/))) {
    answers.push(sheet.trainedSkills.length
      ? `Tenés entrenamiento en ${list.format(sheet.trainedSkills.map((skill) => SKILL_LABELS[skill]))}.`
      : "No tenés habilidades entrenadas anotadas.");
  }

  if (asks(/\b(?:acciones?|movimientos?|mover(?:me|se)?)\b/) && asks(/\b(?:turno|combate)\b/)) {
    answers.push("En combate, por turno podés hacer una acción y moverte un paso entre zonas. El movimiento no gasta la acción.");
  }
  if (asks(/\b(?:ventaja|desventaja)\b/)) {
    answers.push("Con ventaja tirás dos d20 y te quedás con el mayor; con desventaja, con el menor. No se acumulan y una cancela a la otra.");
  }
  if (asks(/\b(?:pruebas?|dificultad|cd)\b/)) {
    answers.push("Para una prueba, tirás un d20, sumás el modificador del atributo y, si estás entrenado en la habilidad, tu rango. "
      + `Igualar o superar la dificultad alcanza: fácil ${DIFFICULTIES.facil}, media ${DIFFICULTIES.media}, difícil ${DIFFICULTIES.dificil}, `
      + `muy difícil ${DIFFICULTIES.muy_dificil}, casi imposible ${DIFFICULTIES.casi_imposible}. `
      + "En una prueba válida, un 20 natural tiene éxito y un 1 natural falla, sin importar el total.");
  }
  return [...new Set(answers)].join(" ") || help;
}
