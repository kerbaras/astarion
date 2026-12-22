import { DEATH_SAVE_DC, DIFFICULTIES, JOB_SKILLS, SKILL_LABELS, XP_THRESHOLDS } from "@astarion/engine/rulesets/d20";
import type { d20Canon } from "./d20.js";
import type { SystemSheet } from "@astarion/engine";
import { searchRules } from "./rules-manual.js";
import type { RuleEntry } from "./rules-manual.js";

type Hero = ReturnType<typeof d20Canon>["party"][number];
type QuerySheet = Pick<Hero, "hp" | "maxHp" | "mp" | "maxMp" | "jobSkills" | "trainedSkills" | "abilities">;

const words = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const list = new Intl.ListFormat("es-UY");
const ranges = { self: "solo vos", cuerpo_a_cuerpo: "cuerpo a cuerpo", cerca: "cerca", lejos: "lejos" };
export const QUERY_HELP = "Podés preguntar por tus puntos de vida o maná, tus habilidades y sus alcances, o reglas como las acciones por turno y la ventaja.";
const cost = /\b(?:costos?|cuesta[n]?|gasta[n]?)\b/;
const range = /\b(?:alcance|distancia|rango de ataque)\b/;
const professions = /\b(?:habilidades(?! entrenad[ao]s?\b)|hechizos|conjuros)\b/;
const training = /\b(?:entrenad[oa]s?|entrenamientos?)\b/;
const resource = /\b(?:(mis?) (?:puntos de )?)?(?<!\b(?:0|cero|sin) )(pv|hp|vida|pm|mp|mana|estado|como estoy)\b/g;
const dice = /\b(?:que dado|que (?:tengo que|debo) tirar|dificultad|cd)\b/;
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const checkProcedure = /(?:^|[¿?]\s*)como (?:se )?\p{L}+ (?:una )?(?:prueba|chequeo|tirada)(?: de \p{L}+(?: \p{L}+)?)?(?=\s*\?|$)/u;
const dying = /\b(?:0|cero|sin) (?:pv|hp|vida|puntos de vida)\b|\b(?:caigo|caid[oa]|muer[oe]|morir|muerte)\b/;
const experience = /\b(?:xp|experiencia|subo de nivel|subir de nivel|niveles?)\b/;
const self = /\b(?:tengo|me quedan?|me restan?|yo|mi personaje)\b/;
const anotherCharacter = /\b(?:sus?|(?:aliad|companer|enemig)[oa]s?|otr[oa]s? (?:personajes?|jugador(?:a|es|as)?))\b/;
const thirdPerson = /\b(?:tienen?|le quedan?|le restan?)\b|^(?:de|del) (?!(?:mis?|tus?|me|yo|salud|vida|mana|estado)(?: |$))\p{L}/u;

const mentions = (text: string, name: string) => ` ${text} `.includes(` ${words(name)} `);

function statusAnswers(sheet: Pick<QuerySheet, "hp" | "maxHp"> & Partial<Pick<QuerySheet, "mp" | "maxMp">>,
  question: string, otherNames: readonly string[]): string[] {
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
  if (sheet.mp !== undefined && (general || ["pm", "mp", "mana"].some((field) => ownFields.has(field)))) {
    answers.push(`Tenés ${sheet.mp} de ${sheet.maxMp} puntos de maná.`);
  }
  if (denied) answers.push("No puedo dar los puntos de vida o maná de otro personaje. Preguntame por los tuyos.");
  return answers;
}

function sheetAnswers(sheet: QuerySheet, question: string, otherNames: readonly string[]): string[] {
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
  return answers;
}

function rulesAnswers(question: string) {
  const text = words(question);
  const asks = (pattern: RegExp) => pattern.test(text);
  const answers: string[] = [];
  if (asks(/\b(?:acciones?|movimientos?|mover(?:me|se)?)\b/) && asks(/\b(?:turno|combate)\b/)) {
    answers.push("En combate, por turno podés hacer una acción y moverte un paso entre zonas. El movimiento no gasta la acción.");
  }
  if (asks(/\b(?:ventaja|desventaja)\b/)) {
    answers.push("Con ventaja tirás dos d20 y te quedás con el mayor; con desventaja, con el menor. No se acumulan y una cancela a la otra.");
  }
  if (asks(dice) || checkProcedure.test(fold(question))) {
    answers.push("En una prueba tirás un d20, sumás el modificador del atributo y tu rango si tenés entrenamiento. "
      + "Igualar la dificultad alcanza; un 20 natural siempre acierta y un 1 natural siempre falla.");
    if (asks(/\b(?:dificultad|cd)\b/)) {
      answers.push(`CD por dificultad: fácil ${DIFFICULTIES.facil}, media ${DIFFICULTIES.media}, difícil ${DIFFICULTIES.dificil}, `
        + `muy difícil ${DIFFICULTIES.muy_dificil}, casi imposible ${DIFFICULTIES.casi_imposible}.`);
    }
  }
  if (asks(dying)) {
    answers.push(`A 0 puntos de vida quedás Caído: al empezar cada turno tirás un d20 y con ${DEATH_SAVE_DC} o más sumás un éxito. `
      + "Tres éxitos te estabilizan y tres fallos son la muerte; cualquier curación te vuelve a poner de pie.");
  }
  const hint = asks(experience) ? "Ganás experiencia al vencer monstruos en combate. "
    + `Los umbrales de nivel son ${XP_THRESHOLDS[1]} XP para el 2, ${XP_THRESHOLDS[2]} para el 3 y ${XP_THRESHOLDS[3]} para el 4.` : undefined;
  return { answers, hint };
}

/**
 * Out-of-character answers to a player's question, one line per topic: `sheet` lines are about the asker's own
 * character, `rules` lines are the same for the whole table and may include a generic hint.
 */
export function queryAnswers(sheet: QuerySheet, question: string, otherNames: readonly string[] = []) {
  const own = [...new Set(sheetAnswers(sheet, question, otherNames))];
  const { answers, hint } = rulesAnswers(question);
  return { sheet: own, rules: hint ? [...answers, hint] : answers,
    answersQuestion: !hint && (own.length > 0 || answers.length > 0) };
}

export function answerQuery(sheet: QuerySheet, question: string, otherNames: readonly string[] = []): string {
  const { sheet: own, rules } = queryAnswers(sheet, question, otherNames);
  return [...own, ...rules].join(" ");
}

export function answerSystemQuery(
  sheet: SystemSheet, question: string, otherSubjects: readonly string[], rules: readonly RuleEntry[],
  actionLabel: (action: string) => string | undefined = () => undefined,
): string {
  const text = words(question);
  const namedRule = rules.filter(({ kind }) => kind !== "creature")
    .flatMap((entry) => [entry.title, entry.id, ...entry.aliases ?? []].map((label) => ({ entry, label: words(label) })))
    .filter(({ label }) => label && mentions(text, label))
    .sort((a, b) => Number(b.entry.kind === "spell") - Number(a.entry.kind === "spell") || b.label.length - a.label.length)[0]?.entry;
  const formatRule = ({ title, text }: RuleEntry) => `${title}: ${text}`;
  if (namedRule) return formatRule(namedRule);
  const searched = () => searchRules(rules.filter(({ kind }) => kind !== "spell" && kind !== "creature"),
    question, { limit: 1 }).map(formatRule).join(" ");
  const procedure = checkProcedure.test(fold(question)) ? searched() : "";
  // A rule answers the how-to-roll clauses, so only the rest of the question asks about the sheet.
  const sheetText = procedure ? words(fold(question).replace(new RegExp(checkProcedure, "gu"), " ")) : text;

  const bare = (name: string) => words(name).replace(/^(?:el|la|los|las) /, "");
  const own = bare(sheet.name);
  const namesAnotherSubject = otherSubjects.map(bare).some((name) => name && name !== own && mentions(text, name));
  const asks = (labels: string[]) => labels.some((label) => label && mentions(sheetText, label));
  const statusLabels = ["como estoy", "estado"];
  const healthLabels = ["pv", "pg", "hp", "puntos de vida", "puntos de golpe", "vida"];
  const defenseLabels = ["defensa", "clase de armadura", sheet.defenseLabel];
  const attributeLabels = ["atributos", "caracteristicas"];
  const resourceLabels = ["recursos", "espacios", "slots"];
  const actionLabels = ["acciones", "habilidades"];
  const labels = [...statusLabels, ...healthLabels, ...defenseLabels, ...attributeLabels, ...resourceLabels, ...actionLabels,
    ...[...sheet.attributes, ...sheet.facts, ...sheet.resources].map(({ label }) => label),
    ...sheet.attributes.flatMap(({ id }) => id ?? [])];
  if (!namesAnotherSubject) {
    const answers: string[] = [];
    const status = asks(statusLabels);
    if (sheet.showVitals !== false && (status || asks(healthLabels))) {
      answers.push(`Tenés ${sheet.hp} de ${sheet.maxHp} puntos de vida.`);
    }
    if (sheet.showVitals !== false && (status || asks(defenseLabels))) {
      answers.push(`${sheet.defenseLabel}: ${sheet.defense}.`);
    }
    const attributes = asks(attributeLabels);
    for (const { id, label, value, detail } of sheet.attributes) {
      if (attributes || asks([label, id ?? ""])) answers.push(`${label}: ${value}${detail ? ` (${detail})` : ""}.`);
    }
    for (const { label, value } of sheet.facts) {
      if (asks([label])) answers.push(`${label}: ${value}.`);
    }
    const resources = asks(resourceLabels);
    for (const { label, remaining, max } of sheet.resources) {
      if (resources || asks([label])) answers.push(`${label}: ${remaining}/${max}.`);
    }
    const actionName = (action: string) => sheet.attributes.find(({ id }) => id === action)?.label ?? actionLabel(action) ?? action;
    if (asks(actionLabels) && sheet.actions.length) answers.push(`Acciones: ${list.format(sheet.actions.map(actionName))}.`);
    if (answers.length) return [`${sheet.name}: ${answers.join(" ")}`, procedure].filter(Boolean).join(" ");
  }
  return procedure || (asks(labels) ? "" : searched());
}
