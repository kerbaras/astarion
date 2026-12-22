import { parseRulesText, rulesTextFor } from "./rules-index.js";
import type { RulesShelf, RulesText } from "./rules-index.js";
import type { RuleEntry } from "./rules-manual.js";

/** A rules manual one account brought: its tables search and cite it, no other table does. */
export type PrivateManual = { id: string; system: string; title: string; importedAt: string; sections: RuleEntry[] };

/** Every account's manuals, of which a table reads only its owner's. */
export type ManualShelves = { shelf(owner: string): RulesShelf };

const chunkLength = 2_000;

/** Paragraphs joined up to about 2,000 characters; a longer paragraph is cut at the last space before the limit. */
function chunked(text: string): string[] {
  const chunks: string[] = [];
  for (let paragraph of text.split(/\n\s*\n/u).map((part) => part.trim()).filter(Boolean)) {
    while (paragraph.length > chunkLength) {
      const cut = paragraph.lastIndexOf(" ", chunkLength);
      const at = cut > 0 ? cut : chunkLength;
      chunks.push(paragraph.slice(0, at).trim());
      paragraph = paragraph.slice(at).trim();
    }
    const last = chunks.at(-1);
    if (last !== undefined && last.length + paragraph.length < chunkLength) chunks[chunks.length - 1] = `${last}\n\n${paragraph}`;
    else chunks.push(paragraph);
  }
  return chunks;
}

/**
 * Splits a manual into citable sections of about 2,000 characters at most, with ids under `manual.<id>`: Markdown by
 * heading like the SRD, a longer section in parts `~2`, `~3`… (a character no heading id has); plain text, and
 * Markdown without headings, by page (form feeds, as `pdftotext` writes them) and paragraph.
 */
export function manualSections(id: string, title: string, text: string, format: "markdown" | "plain"): RuleEntry[] {
  const prefix = `manual.${id}`;
  const normalized = text.replace(/\r\n?/gu, "\n");
  const headed = format === "markdown" ? parseRulesText(normalized, title, { idPrefix: prefix, numberDuplicates: true }) : [];
  if (headed.length) {
    return headed.flatMap((entry) => {
      const parts = entry.text.length > chunkLength ? chunked(entry.text) : [entry.text];
      return parts.length < 2 ? [entry] : parts.map((part, n) => n ? {
        ...entry, id: `${entry.id}~${n + 1}`, title: `${entry.title} (${n + 1})`, text: part, source: `${entry.source} (${n + 1})`,
      } : { ...entry, text: part });
    });
  }
  const pages = normalized.split("\f");
  return pages.flatMap((page, p) => {
    const chunks = chunked(page);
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
