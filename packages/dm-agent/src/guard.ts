import { JOB_LABELS } from "@astarion/engine/rulesets/d20";
import type { Gender, JobId } from "@astarion/engine/rulesets/d20";

export type NarrationEntity = {
  id: string;
  name: string;
  alive?: boolean;
  allowLiteral?: boolean;
  allowLiteralName?: boolean;
  job?: JobId;
  gender?: Gender;
};

export function guardNarration(
  draft: string, entities: ReadonlyMap<string, NarrationEntity>, required: ReadonlySet<string>,
) {
  if (!draft.trim() || draft.includes("\u0000")) return { error: "Falta una narración válida." } as const;
  const errors: string[] = [];
  const references: string[] = [];
  const mentioned = new Set<string>();
  const withoutReferences = draft.trim().replace(/\[\[([a-z][a-z0-9_-]*)\]\]/g, (_match, id: string) => {
    const entity = entities.get(id);
    if (!entity || entity.alive === false) errors.push(`Referencia desconocida o muerta: ${id}`);
    else mentioned.add(id);
    return `\u0000${references.push(entity?.name ?? id) - 1}\u0000`;
  });
  for (const id of required) {
    if (!mentioned.has(id)) errors.push(`Mencioná el hecho recién declarado como [[${id}]].`);
  }
  if (/[\[\]]/.test(withoutReferences)) errors.push("Hay referencias mal formadas.");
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
    const wrong = gender === "femenino"
      ? { articles: "el|un|al|del|este|ese|aquel", label: JOB_LABELS[job].masculino, expected: JOB_LABELS[job].femenino }
      : gender === "masculino"
        ? { articles: "la|una|esta|esa|aquella", label: JOB_LABELS[job].femenino, expected: JOB_LABELS[job].masculino }
        : null;
    if (!wrong) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${wrong.articles})\\s+${wrong.label}(?![\\p{L}\\p{N}_-])`, "iu");
    const match = literalParts.map((part) => pattern.exec(part)?.[0]).find(Boolean);
    if (match) {
      const refs = members.map(({ id }) => `[[${id}]]`).join(", ");
      errors.push(`Género incorrecto para ${refs}: usá "${wrong.expected}" en lugar de "${match}".`);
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
  return { text } as const;
}
