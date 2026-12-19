/** Whole-word, case-insensitive matching of table names and terms in public text. */
const phrase = (text: string) => new RegExp(
  `(?<![\\p{L}\\p{N}])${text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\p{L}\\p{N}])`, "giu",
);
export const mentionsTableTerm = (text: string, term: string) => phrase(term).test(text);

export function tableTermPattern(terms: readonly string[]) {
  return new RegExp([...terms].sort((a, b) => b.length - a.length).map((term) => phrase(term).source).join("|"), "giu");
}
