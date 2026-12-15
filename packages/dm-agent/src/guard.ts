export type NarrationEntity = { id: string; name: string; alive?: boolean; allowLiteral?: boolean };

export function guardNarration(
  draft: string, entities: ReadonlyMap<string, NarrationEntity>, required: ReadonlySet<string>,
  sharedActors?: ReadonlySet<string>,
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
  if (sharedActors) {
    for (const id of sharedActors) {
      if (!mentioned.has(id)) errors.push(`Narrá el resultado de la acción de [[${id}]].`);
    }
    const outsideDialogue = withoutReferences.replace(
      /“[^”]*”|"[^"]*"|«[^»]*»|—[^—\r\n]*—|(?:^|(?<=[:.!?…]))[ \t]*—[^\r\n]*/gm, " ",
    );
    if (/(?<!\p{L})(?:yo|me|mí|mi|mis|conmigo|nosotros|nosotras|nos|nuestros?|nuestras?)(?!\p{L})/iu.test(outsideDialogue)) {
      errors.push("Narrá en tercera persona, sin hablar en nombre de un personaje jugador.");
    }
  }
  if (/[\[\]]/.test(withoutReferences)) errors.push("Hay referencias mal formadas.");
  const literalParts = withoutReferences.split(/\u0000\d+\u0000/g);
  for (const entity of entities.values()) {
    if (entity.allowLiteral) continue;
    for (const alias of [entity.id, entity.name]) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, "iu");
      if (literalParts.some((part) => pattern.test(part))) {
        errors.push(`Usá una referencia en vez del nombre o ID literal: ${alias}`);
      }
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
