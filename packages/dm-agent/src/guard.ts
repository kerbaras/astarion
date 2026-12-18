import { JOB_LABELS } from "@astarion/engine/rulesets/d20";
import type { Gender, JobId } from "@astarion/engine/rulesets/d20";
import { filterCombatProse } from "./combat-guard.js";
import type { CombatNarrationContext } from "./combat-guard.js";

export type NarrationEntity = {
  id: string;
  name: string;
  alive?: boolean;
  allowLiteral?: boolean;
  allowLiteralName?: boolean;
  job?: JobId;
  gender?: Gender;
};

export type GuardedNarration = { text?: string; error?: string; removed?: number; covered?: ReadonlySet<number> };

const MASC_ARTICLES = "el|un|al|del|este|ese|aquel";
const MASC_DEFINITE = "el|al|del|este|ese|aquel";
const FEM_ARTICLES = "la|una|esta|esa|aquella";
const FEM_DEFINITE = "la|esta|esa|aquella";

const markdownHeading = /^\s*#{1,6}\s+\S/m;
const boldHeadingLine = /^\s*(?:\*\*|__)[^*\n_]+(?:\*\*|__)\s*:?\s*$/m;
const sectionHeadingPrefix = /^\s*(?:resultados?(?:\s+de\s+(?:las?\s+)?acciones?)?|acciones?(?:\s+del?\s+(?:grupo|turno|ronda))?|resumen(?:\s+de\s+(?:la\s+)?(?:ronda|escena|turno))?|escena|narraci[oó]n|di[aá]logo|desenlace|consecuencias?|resoluci[oó]n(?:\s+de\s+(?:las?\s+)?acciones?)?|estado(?:\s+actual)?|situaci[oó]n(?:\s+actual)?|turno(?:\s+\d+)?|ronda(?:\s+\d+)?|combate|exploraci[oó]n)\s*:/imu;
const dialogueLineStart = /^\s*[«“"—"]/u;

function hasLeakedHeading(text: string): boolean {
  if (markdownHeading.test(text) || boldHeadingLine.test(text) || sectionHeadingPrefix.test(text)) return true;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.endsWith(":")) continue;
    const next = lines.slice(i + 1).find((line) => line.trim().length > 0);
    if (trimmed.split(/\s+/).length >= 2 && next !== undefined && dialogueLineStart.test(next)) continue;
    return true;
  }
  return false;
}

const normalizeProse = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/gu, " ").trim();

const proseSentences = (text: string) => text.split(/(?<=[.!?…])\s+/u)
  .map((sentence) => normalizeProse(sentence).replace(/[¡!]/gu, "").replace(/[\s.…]+$/u, "")).filter(Boolean);

const onAirRetraction = /\b(?:fue|era) (?:un error|una equivocaci[oó]n)\b|\b(?:me|nos) equivoqu[eé](?!\p{L})|\bnos equivocamos\b|\bla narraci[oó]n\b|\b(?:pido|mis) disculpas\b|\bperd[oó]n(?:en)? (?:por|la confusi[oó]n)\b|\b(?:corrijo|retiro) lo (?:que dije|anterior)\b/iu;

/** Whether table-facing text retracts or apologizes for earlier narration instead of staying in the fiction. */
export function retractsOnAir(text: string): boolean {
  return onAirRetraction.test(text);
}

export const IN_FICTION_CORRECTION = "No te retractes ni pidas disculpas ante la mesa ni hables de la narración o de errores: decí dentro de la ficción solo lo que sí es cierto ahora (por ejemplo, que no hay nadie así a la vista o que no lo encuentra entre sus cosas).";

/** Whether every sentence of an answer is one the table already heard, word for word. */
export function retellsHeard(answer: string, heard: readonly string[] = []): boolean {
  const told = new Set(heard.flatMap(proseSentences));
  const sentences = proseSentences(answer);
  return sentences.length > 0 && sentences.every((sentence) => told.has(sentence));
}

export function repeatsPreviousNarration(text: string, previous?: string): boolean {
  if (!previous?.trim()) return false;
  const current = normalizeProse(text);
  for (const paragraph of previous.split(/\r?\n+/)) {
    const normParagraph = normalizeProse(paragraph);
    if (normParagraph.length >= 60 && normParagraph.split(" ").length >= 10 && current.includes(normParagraph)) {
      return true;
    }
    for (const sentence of paragraph.split(/(?<=[.!?…])\s+/u)) {
      const normSentence = normalizeProse(sentence);
      if (normSentence.length >= 80 && normSentence.split(" ").length >= 12 && current.includes(normSentence)) {
        return true;
      }
    }
  }
  return false;
}

const unresolvedResult = /\b(?:no|ni|sin)\b[^.!?;]{0,40}\bconfirmad[oa]s?\b|\bsin confirmar\b|\b(?:queda|sigue|esta)n?\s+pendientes?\b|\b(?:todavia|aun) no se sabe\b/u;

export function leavesCheckUnresolved(text: string, passed: readonly string[], failed: readonly string[]): boolean {
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/u).map((sentence) => ({
    sentence,
    named: [...sentence.matchAll(/\[\[([^\]]+)\]\]/gu)].map(([, id]) => id!)
      .filter((id) => passed.includes(id) || failed.includes(id)),
  }));
  let subjects = failed.length || sentences.some(({ named }) => named.length) ? [] : passed;
  return sentences.some(({ sentence, named }) => {
    if (named.length) subjects = named;
    return subjects.some((id) => passed.includes(id)) && unresolvedResult.test(normalizeProse(sentence));
  });
}

function wrongJobPhrases(job: JobId, gender: Gender, definiteOnly: boolean): { phrases: string[]; expected: string } {
  const masc = `(?:${definiteOnly ? MASC_DEFINITE : MASC_ARTICLES})\\s+${JOB_LABELS[job].masculino}`;
  const fem = `(?:${definiteOnly ? FEM_DEFINITE : FEM_ARTICLES})\\s+${JOB_LABELS[job].femenino}`;
  if (gender === "femenino") return { phrases: [masc], expected: JOB_LABELS[job].femenino };
  if (gender === "masculino") return { phrases: [fem], expected: JOB_LABELS[job].masculino };
  return { phrases: [masc, fem], expected: JOB_LABELS[job].neutro };
}

export function guardNarration(
  draft: string, entities: ReadonlyMap<string, NarrationEntity>, required: ReadonlySet<string>,
  sharedActors?: ReadonlySet<string>, combat?: CombatNarrationContext,
): GuardedNarration {
  if (!draft.trim() || draft.includes("\u0000")) return { error: "Falta una narración válida." } as const;
  const filtered = combat ? filterCombatProse(draft, combat) : { text: draft, removed: 0, covered: undefined };
  if (!filtered.text.trim()) return { error: "Narrá solo efectos confirmados y no uses códigos de distancia.", removed: filtered.removed } as const;
  const errors: string[] = [];
  const references: string[] = [];
  const referencedEntities: (NarrationEntity | undefined)[] = [];
  const mentioned = new Set<string>();
  const withoutReferences = filtered.text.trim().replace(/\[\[([a-z][a-z0-9_-]*)\]\]/g, (_match, id: string) => {
    const entity = entities.get(id);
    if (!entity || entity.alive === false) errors.push(`Referencia desconocida o muerta: ${id}`);
    else mentioned.add(id);
    referencedEntities.push(entity);
    return `\u0000${references.push(entity?.name ?? id) - 1}\u0000`;
  });
  for (const id of required) {
    if (!mentioned.has(id)) errors.push(`Mencioná el hecho recién declarado como [[${id}]].`);
  }
  if (sharedActors) {
    for (const id of sharedActors) {
      if (!mentioned.has(id) && !(filtered.removed && draft.includes(`[[${id}]]`))) {
        errors.push(`Narrá el resultado de la acción de [[${id}]].`);
      }
    }
    const outsideDialogue = withoutReferences.replace(
      /“[^”]*”|"[^"]*"|«[^»]*»|—[^—\r\n]*—|(?:^|(?<=[:.!?…]))[ \t]*—[^\r\n]*/gm, " ",
    );
    if (/(?<!\p{L})(?:yo|me|mí|mi|mis|conmigo|nosotros|nosotras|nos|nuestros?|nuestras?)(?!\p{L})/iu.test(outsideDialogue)) {
      errors.push("Narrá en tercera persona, sin hablar en nombre de un personaje jugador.");
    }
  }
  if (/[\[\]]/.test(withoutReferences)) errors.push("Hay referencias mal formadas.");
  if (hasLeakedHeading(draft) || hasLeakedHeading(withoutReferences)) errors.push("No incluyas encabezados ni etiquetas de sección en la narración.");
  const literalParts = withoutReferences.split(/\u0000\d+\u0000/g);
  for (const entity of entities.values()) {
    if (entity.allowLiteral) continue;
    const aliases = entity.allowLiteralName ? [entity.id] : [entity.id, entity.name];
    for (const alias of aliases) {
      if (entity.allowLiteralName && alias.toLowerCase() === entity.name.toLowerCase()) continue;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, "iu");
      if (literalParts.some((part) => pattern.test(part))) {
        errors.push(`Usá una referencia en vez del nombre o ID literal: ${alias}`);
      }
    }
  }
  for (let index = 0; index < referencedEntities.length; index++) {
    const entity = referencedEntities[index];
    if (!entity?.job || !entity.gender || entity.alive === false) continue;
    const { phrases, expected } = wrongJobPhrases(entity.job, entity.gender, false);
    const union = phrases.join("|");
    const before = new RegExp(`(?<![\\p{L}\\p{N}_-])(${union})\\s+\\u0000${index}\\u0000`, "iu");
    const after = new RegExp(`\\u0000${index}\\u0000(?:,\\s*|\\s+)(${union})(?![\\p{L}\\p{N}_-])`, "iu");
    const match = before.exec(withoutReferences)?.[1] ?? after.exec(withoutReferences)?.[1];
    if (match) {
      errors.push(`Género incorrecto para [[${entity.id}]]: usá "${expected}" en lugar de "${match}".`);
    }
  }
  const allJobForms = Object.values(JOB_LABELS).flatMap(({ masculino, femenino }) => [
    `(?:${MASC_ARTICLES})\\s+${masculino}`,
    `(?:${FEM_ARTICLES})\\s+${femenino}`,
  ]).join("|");
  const unpaired = withoutReferences
    .replace(new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${allJobForms})\\s+\\u0000\\d+\\u0000`, "giu"), " ")
    .replace(new RegExp(`\\u0000\\d+\\u0000(?:,\\s*|\\s+)(?:${allJobForms})(?![\\p{L}\\p{N}_-])`, "giu"), " ");
  const byJob = new Map<JobId, NarrationEntity[]>();
  for (const entity of entities.values()) {
    if (entity.job && entity.alive !== false) {
      byJob.set(entity.job, [...(byJob.get(entity.job) ?? []), entity]);
    }
  }
  for (const [job, members] of byJob) {
    if (!members.every((member) => member.gender)) continue;
    const genders = new Set(members.map((member) => member.gender!));
    if (genders.size !== 1) continue;
    const [gender] = genders;
    const { phrases, expected } = wrongJobPhrases(job, gender, true);
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${phrases.join("|")})(?![\\p{L}\\p{N}_-])`, "iu");
    const match = pattern.exec(unpaired)?.[0];
    if (match) {
      const refs = members.map(({ id }) => `[[${id}]]`).join(", ");
      errors.push(`Género incorrecto para ${refs}: usá "${expected}" en lugar de "${match}".`);
    }
  }
  for (const match of withoutReferences.matchAll(/\p{Lu}[\p{L}\p{M}\p{N}]*/gu)) {
    errors.push(`Mayúscula fuera de una referencia: ${match[0]}`);
  }
  if (errors.length) return { error: [...new Set(errors)].join(" ") } as const;
  const text = withoutReferences
    .replace(/(^|[.!?…]\s+|\n)([¿¡«“"—\s]*)(\p{Ll})/gu,
      (_match, start: string, punctuation: string, letter: string) => start + punctuation + letter.toUpperCase())
    .replace(/\u0000(\d+)\u0000/g, (_match, i: string) => references[Number(i)]);
  return { text, ...(filtered.removed ? { removed: filtered.removed } : {}), ...(filtered.covered && { covered: filtered.covered }) } as const;
}
