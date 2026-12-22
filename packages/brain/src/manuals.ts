import { parseRulesText, rulesTextFor } from "./rules-index.js";
import type { RulesShelf, RulesText } from "./rules-index.js";
import type { RuleEntry } from "./rules-manual.js";

/** A rules manual one account brought: its tables search and cite it, no other table does. */
export type PrivateManual = { id: string; system: string; title: string; importedAt: string; sections: RuleEntry[] };

/** Every account's manuals, of which a table reads only its owner's. */
export type ManualShelves = { shelf(owner: string): RulesShelf };

const chunkLength = 2_000;

/**
 * Splits a manual into citable sections with ids under `manual.<id>`: by Markdown heading like the SRD when it has
 * headings, otherwise by page (form feeds, as `pdftotext` writes them) and paragraphs of about 2,000 characters.
 */
export function manualSections(id: string, title: string, text: string): RuleEntry[] {
  const prefix = `manual.${id}`;
  const normalized = text.replace(/\r\n?/gu, "\n");
  if (/^#{1,4} \S/mu.test(normalized)) return parseRulesText(normalized, title, { idPrefix: prefix, numberDuplicates: true });
  const pages = normalized.split("\f");
  return pages.flatMap((page, p) => {
    const chunks: string[] = [];
    for (const paragraph of page.split(/\n\s*\n/u).map((part) => part.trim()).filter(Boolean)) {
      const last = chunks.at(-1);
      if (last !== undefined && last.length + paragraph.length < chunkLength) chunks[chunks.length - 1] = `${last}\n\n${paragraph}`;
      else chunks.push(paragraph);
    }
    return chunks.map((chunk, n): RuleEntry => {
      const place = pages.length > 1 ? `p. ${p + 1}${chunks.length > 1 ? ` (${n + 1})` : ""}` : `§${n + 1}`;
      const key = pages.length > 1 ? `p${p + 1}-${n + 1}` : `${n + 1}`;
      return { id: `${prefix}.${key}`, kind: "rule", title: place, text: chunk, source: `${title} › ${place}` };
    });
  });
}

/** What an owner's tables search: their system's public rules text followed by the owner's manuals for that system. */
export function shelfWith(owner: string, manuals: readonly PrivateManual[]): RulesShelf {
  const texts = new Map<string, RulesText | undefined>();
  return (ruleset) => {
    if (!texts.has(ruleset.id)) {
      const base = rulesTextFor(ruleset);
      const own = manuals.filter(({ system }) => system === ruleset.id);
      texts.set(ruleset.id, own.length ? {
        system: ruleset.id, owner,
        source: [...base ? [base.source] : [], ...own.map(({ title }) => title)].join(" + "),
        sections: [...base?.sections ?? [], ...own.flatMap(({ sections }) => sections)],
      } : base);
    }
    return texts.get(ruleset.id);
  };
}
