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
const resource = /\b(?:(mis?) (?:puntos de )?)?(pv|hp|vida|pm|mp|mana|estado|como estoy)\b/g;
const self = /\b(?:tengo|me quedan?|me restan?|yo|mi personaje)\b/;
const anotherCharacter = /\b(?:sus?|(?:aliad|companer|enemig)[oa]s?|otr[oa]s? (?:personajes?|jugador(?:a|es|as)?))\b/;
const thirdPerson = /\b(?:tienen?|le quedan?|le restan?)\b|^(?:de|del) (?!(?:mis?|tus?|me|yo|salud|vida|mana|estado)(?: |$))\p{L}/u;

const mentions = (text: string, name: string) => ` ${text} `.includes(` ${words(name)} `);

function statusAnswers(sheet: QuerySheet, question: string, otherNames: readonly string[]): string[] {
  const names = otherNames.map(words).filter(Boolean);
  const other = names.length ? new RegExp(`${anotherCharacter.source}|(?<!\\S)(?:${names.join("|")})(?!\\S)`, "u") : anotherCharacter;
  const cues = [["self", self], ["other", other], ["cost", cost]] as const;
  const targetIn = (context: string) => {
    const text = context.trim();
    let first: (typeof cues)[number][0] | undefined;
    let offset = Infinity;
    for (const [kind, pattern] of cues) {
      const index = text.search(pattern);
      if (index >= 0 && index < offset) {
        first = kind;
        offset = index;
      }
    }
    const thirdPersonOffset = text.search(thirdPerson);
    return first !== "self" && thirdPersonOffset >= 0 && thirdPersonOffset < offset ? "other" : first;
  };
  const ownFields = new Set<string>();
  let denied = false;
  for (const sentence of question.split(/[?!.\n]+/u)) {
    const text = words(sentence);
    const requests = [...text.matchAll(resource)];
    if (!requests.length) continue;
    const targets = requests.map(([match, possessive, field], i) => possessive || field === "como estoy"
      ? "self" : targetIn(text.slice(requests[i].index + match.length, requests[i + 1]?.index)));
    const sharedTarget = targetIn(text.slice(0, requests[0].index));
    let previousTarget: (typeof targets)[number];
    for (const [i, [, , field]] of requests.entries()) {
      const target = targets[i] ?? sharedTarget ?? targets.slice(i + 1).find(Boolean) ?? previousTarget;
      if (target === "other") denied = true;
      else if (target !== "cost") ownFields.add(field);
      previousTarget = targets[i] ?? previousTarget;
    }
  }
  const answers: string[] = [];
  const general = ownFields.has("estado") || ownFields.has("como estoy");
  if (general || ["pv", "hp", "vida"].some((field) => ownFields.has(field))) {
    answers.push(`Tenés ${sheet.hp} de ${sheet.maxHp} puntos de vida.`);
  }
  if (general || ["pm", "mp", "mana"].some((field) => ownFields.has(field))) {
    answers.push(`Tenés ${sheet.mp} de ${sheet.maxMp} puntos de maná.`);
  }
  if (denied) answers.push("No puedo dar los puntos de vida o maná de otro personaje. Preguntame por los tuyos.");
  return answers;
}

export function answerQuery(sheet: QuerySheet, question: string, otherNames: readonly string[] = []): string {
  const text = words(question);
  const asks = (pattern: RegExp) => pattern.test(text);
  const answers = statusAnswers(sheet, question, otherNames);
  const skillList = asks(professions);
  const known = sheet.jobSkills.map((id) => JOB_SKILLS[id]).filter(Boolean);
  const detailsForList = skillList && (asks(range) || asks(cost));
  const skillDetail = (skill: (typeof known)[number]) => {
    const reach = sheet.abilities.find(({ id }) => id === skill.id)?.range;
    return `${skill.name}: ${skill.mpCost} PM${reach ? `, alcance ${ranges[reach]}` : ""}. ${skill.summary}`;
  };
  if (skillList) {
    answers.push(known.length ? `Conocés estas habilidades de profesión: ${list.format(known.map(({ name }) => name))}.`
      : "No tenés habilidades de profesión anotadas.");
  }
  answers.push(...known.filter(({ name }) => detailsForList || mentions(text, name)).map(skillDetail));
  if (asks(range) && asks(/\b(?:arma|ataque)\b/)) {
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
