import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Projection } from "@astarion/engine";
import { dimensions, embeddingModel, openaiEmbedder, QdrantError, qdrantOrigin } from "./qdrant-context.js";
import type { Embed } from "./qdrant-context.js";
import { EvalStop } from "./request-budget.js";
import type { EvalBudget } from "./request-budget.js";
import type { RuleEntry } from "./rules-manual.js";

/**
 * A system's rules text, one entry per rules section: its openly licensed text, plus, with `owner`, the manuals that
 * account brought, which only its tables may read.
 */
export type RulesText = { system: string; source: string; sections: readonly RuleEntry[]; owner?: string };
/** The rules text a table may search for its run's system. */
export type RulesShelf = (ruleset: Projection["run"]["ruleset"]) => RulesText | undefined;

export type RulesSearchMode = "hybrid" | "dense" | "keyword";
export type RulesSearchResult = { sections: RuleEntry[]; mode: RulesSearchMode };
export type RulesSearch = (text: RulesText, query: string, limit: number) => Promise<RulesSearchResult>;

export type RulesSearchOptions = {
  url: string | undefined;
  apiKey?: string;
  budget?: EvalBudget;
  embed?: Embed;
  /** `dense` drops the keyword half; only for measuring what keywords add. */
  using?: "hybrid" | "dense";
};

const rulesTexts: Record<string, { file: URL; source: string }> = {
  dnd5e: { file: new URL("../../../../docs/v2/srd/dnd5e-5.1.md", import.meta.url), source: "SRD 5.1" },
};
const loaded = new Map<string, RulesText>();

const slug = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "");

/**
 * Splits a rules text into one entry per heading from `#` (chapter) to `####`; deeper headings stay inside their
 * entry. A section with subsections keeps its lead text as its own entry. Ids start with `idPrefix`; a repeated
 * heading path throws unless `numberDuplicates` gives it a `-2`, `-3`… suffix.
 */
export function parseRulesText(markdown: string, source: string,
  { idPrefix = "srd", numberDuplicates = false }: { idPrefix?: string; numberDuplicates?: boolean } = {}): RuleEntry[] {
  const sections: RuleEntry[] = [];
  const ids = new Set<string>();
  const nextNumber = new Map<string, number>();
  const trail: string[] = [];
  let body: string[] = [];
  const flush = () => {
    const text = body.join("\n").trim();
    body = [];
    if (!text || !trail.length) return;
    const path = `${idPrefix}.${trail.map(slug).join(".")}`;
    let id = path;
    if (ids.has(id)) {
      if (!numberDuplicates) throw new Error(`Duplicate rules section ${id}`);
      let n = nextNumber.get(path) ?? 2;
      while (ids.has(`${path}-${n}`)) n++;
      nextNumber.set(path, n + 1);
      id = `${path}-${n}`;
    }
    ids.add(id);
    sections.push({ id, kind: "rule", title: trail.slice(1).join(" › ") || trail[0], text, source: `${source} › ${trail.join(" › ")}` });
  };
  for (const line of markdown.split("\n")) {
    const heading = /^(#{1,4}) (.+)$/u.exec(line);
    if (!heading) {
      body.push(line);
      continue;
    }
    flush();
    trail.splice(heading[1].length - 1, Infinity, heading[2].trim());
  }
  flush();
  return sections;
}

/** The rules text of a run's system, when the system ships one. */
export function rulesTextFor(ruleset: Projection["run"]["ruleset"]): RulesText | undefined {
  const config = rulesTexts[ruleset.id];
  if (!config) return undefined;
  let text = loaded.get(ruleset.id);
  if (!text) {
    text = { system: ruleset.id, source: config.source, sections: parseRulesText(readFileSync(config.file, "utf8"), config.source) };
    loaded.set(ruleset.id, text);
  }
  return text;
}

const stopWords = new Set(("a an and are as at be but by can do does for from has have how i if in into is it its may "
  + "my not of on or so than that the their them then there these they this to was what when where which while who "
  + "will with you your").split(" "));

/** Folded, lightly stemmed English terms, so "Prone" and "prone" meet and "grappled" finds "Grappling". */
export function rulesTerms(text: string): string[] {
  return (text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+/gu) ?? [])
    .filter((word) => word.length > 1 && !stopWords.has(word))
    .map((word) => word.length > 4 ? word.replace(/(?:ing|ed|es|e|s)$/u, "") : word);
}

const k1 = 1.2;
const b = 0.75;
const titleWeight = 3;

/** BM25 term frequencies per section; the section title counts three times. */
function termWeights(sections: readonly RuleEntry[]) {
  const counts = sections.map(({ title, text }) => {
    const terms = new Map<string, number>();
    for (const term of rulesTerms(text)) terms.set(term, (terms.get(term) ?? 0) + 1);
    for (const term of rulesTerms(title)) terms.set(term, (terms.get(term) ?? 0) + titleWeight);
    return terms;
  });
  const lengths = counts.map((terms) => [...terms.values()].reduce((sum, count) => sum + count, 0));
  const average = lengths.reduce((sum, length) => sum + length, 0) / Math.max(lengths.length, 1);
  return counts.map((terms, i) => new Map([...terms].map(([term, count]) =>
    [term, count * (k1 + 1) / (count + k1 * (1 - b + b * lengths[i] / average))])));
}

const keywordIndexes = new WeakMap<RulesText, { weights: Map<string, number>[]; idf: Map<string, number> }>();

function keywordIndex(text: RulesText) {
  let index = keywordIndexes.get(text);
  if (!index) {
    const weights = termWeights(text.sections);
    const frequency = new Map<string, number>();
    for (const terms of weights) for (const term of terms.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    const idf = new Map([...frequency].map(([term, n]) => [term, Math.log(1 + (weights.length - n + 0.5) / (n + 0.5))]));
    index = { weights, idf };
    keywordIndexes.set(text, index);
  }
  return index;
}

/** BM25 keyword search over a rules text, with no index server. */
export function keywordRulesSearch(text: RulesText, query: string, limit: number): RuleEntry[] {
  const { weights, idf } = keywordIndex(text);
  const wanted = [...new Set(rulesTerms(query))];
  return weights
    .map((terms, order) => ({ order, score: wanted.reduce((sum, term) => sum + (terms.get(term) ?? 0) * (idf.get(term) ?? 0), 0) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ order }) => text.sections[order]);
}

/** FNV-1a, so a term maps to the same sparse dimension in every process. */
function termIndex(term: string) {
  let hash = 0x811c9dc5;
  for (const char of term) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash;
}

const sparse = (terms: ReadonlyMap<string, number>) => {
  const merged = new Map<number, number>();
  for (const [term, weight] of terms) merged.set(termIndex(term), (merged.get(termIndex(term)) ?? 0) + weight);
  return { indices: [...merged.keys()], values: [...merged.values()] };
};

const batchSize = 32;
const candidates = 20;

/**
 * Hybrid rules search on Qdrant: dense embeddings for meaning and BM25 sparse vectors for exact terms, fused by
 * reciprocal rank. Each system's text lives in a collection named after its content, built once and reused across
 * games; a text with an owner's manuals gets a collection of its own, named after that owner too, so no other
 * table's query ever reaches it. Searches fall back to keywords alone while Qdrant or embeddings are unavailable.
 */
export function createRulesSearch(options: RulesSearchOptions): RulesSearch {
  const url = qdrantOrigin(options.url);
  if (!options.embed && !options.apiKey) throw new Error("Rules search requires OPENAI_API_KEY");
  const embed = options.embed ?? openaiEmbedder(options.apiKey!, options.budget);
  const using = options.using ?? "hybrid";
  const ready = new WeakMap<RulesText, Promise<string>>();
  let warned = false;

  async function qdrant(method: string, path: string, value?: unknown) {
    const response = await fetch(url.origin + path, {
      method,
      redirect: "error",
      ...(value !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new QdrantError(method, response.status);
    return (await response.json()).result as unknown;
  }

  async function build(text: RulesText) {
    const digest = createHash("sha256").update(JSON.stringify([embeddingModel, k1, b, titleWeight,
      text.sections.map(({ id, title, text }) => [id, title, text])])).digest("hex").slice(0, 16);
    const owner = text.owner === undefined ? "" : `_owner_${createHash("sha256").update(text.owner).digest("hex").slice(0, 16)}`;
    const collection = `/collections/astarion_rules_${slug(text.system).replaceAll("-", "_")}${owner}_${digest}`;
    let count: number | undefined;
    try {
      count = (await qdrant("GET", collection) as { points_count?: number }).points_count;
    } catch (error) {
      if (!(error instanceof QdrantError) || error.status !== 404) throw error;
      try {
        await qdrant("PUT", collection, {
          vectors: { dense: { size: dimensions, distance: "Cosine" } },
          sparse_vectors: { keywords: { modifier: "idf" } },
        });
      } catch (error) {
        if (!(error instanceof QdrantError) || error.status !== 409) throw error;
      }
    }
    if (count === text.sections.length) return collection;
    const weights = termWeights(text.sections);
    for (let i = 0; i < text.sections.length; i += batchSize) {
      const batch = text.sections.slice(i, i + batchSize);
      const vectors = await embed(batch.map(({ source, text }) => `${source}\n${text}`));
      await qdrant("PUT", `${collection}/points?wait=true`, {
        points: batch.map((section, j) => ({
          id: i + j, vector: { dense: vectors[j], keywords: sparse(weights[i + j]) }, payload: { id: section.id },
        })),
      });
    }
    return collection;
  }

  async function search(text: RulesText, query: string, limit: number): Promise<RulesSearchResult> {
    let collection = ready.get(text);
    if (!collection) {
      collection = build(text);
      ready.set(text, collection);
      collection.catch(() => ready.delete(text));
    }
    const name = await collection;
    const [dense] = await embed([query]);
    const keywords = sparse(new Map(rulesTerms(query).map((term) => [term, 1])));
    const body = using === "dense" || !keywords.indices.length
      ? { query: dense, using: "dense", limit, with_payload: true }
      : {
        prefetch: [
          { query: dense, using: "dense", limit: candidates },
          { query: keywords, using: "keywords", limit: candidates },
        ],
        query: { fusion: "rrf" }, limit, with_payload: true,
      };
    const { points } = await qdrant("POST", `${name}/points/query`, body) as { points: { payload: { id: string } }[] };
    const byId = new Map(text.sections.map((section) => [section.id, section]));
    return { sections: points.flatMap(({ payload }) => byId.get(payload.id) ?? []), mode: using };
  }

  return async (text, query, limit) => {
    try {
      return await search(text, query, limit);
    } catch (error) {
      if (error instanceof EvalStop) throw error;
      if (error instanceof QdrantError && error.status === 404) ready.delete(text);
      if (!warned) console.warn(`Rules search: ${error instanceof Error ? error.message : error}; using keywords only.`);
      warned = true;
      return { sections: keywordRulesSearch(text, query, limit), mode: "keyword" };
    }
  };
}

/** Keyword-only rules search, used when no Qdrant server is configured. */
export const keywordSearch: RulesSearch = async (text, query, limit) =>
  ({ sections: keywordRulesSearch(text, query, limit), mode: "keyword" });
