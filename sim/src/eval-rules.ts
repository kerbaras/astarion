import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { rulesetFor } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { tableKnowledge } from "@astarion/dm-agent/context";
import type { BrainContextRequest } from "@astarion/dm-agent/context";
import type { DmModel, Message } from "@astarion/dm-agent";
import { loadExternalKit } from "@astarion/dm-agent/kit";
import { openaiResponses } from "@astarion/dm-agent/providers";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { RULEKEEPER_LOOKUP_ADDENDUM, rulekeeperTools, rulesTextAddendum } from "@astarion/dm-agent/rulekeeper";
import { createRulesSearch, keywordRulesSearch, keywordSearch, rulesTextFor } from "@astarion/dm-agent/rules-index";
import type { RulesSearch, RulesText } from "@astarion/dm-agent/rules-index";
import { citesPublicRules } from "@astarion/dm-agent/rules-manual";

export type RulesQuestion = { id: string; question: string; query: string; expected: string[]; reference: string };
type Verdict = "correct" | "incorrect" | "unanswered";
type Arm = "without" | "keyword" | "hybrid";
type AnswerRow = { arm: Arm; id: string; run: number; text: string; citations: string[]; validCitations: boolean;
  citedExpected: boolean; searches: string[]; verdict: Verdict; reason: string; seconds: number };

const brain = "gpt-6.2-sol";
const judgeModel = "gpt-6.1-terra";
const ruleset = { id: "dnd5e", version: "1.0.0" };
const questionsFile = new URL("../../evals/rules/questions.json", import.meta.url);
const kitFile = fileURLToPath(new URL("../../../campaigns/lantern-watch/kit.json", import.meta.url));

export const loadRulesQuestions = (): RulesQuestion[] => JSON.parse(readFileSync(questionsFile, "utf8"));

/** Rank of the first expected section in the results, 1-based, or undefined when none was returned. */
export function firstHit(found: readonly string[], expected: readonly string[]) {
  const index = found.findIndex((id) => expected.includes(id));
  return index < 0 ? undefined : index + 1;
}

export function retrievalSummary(ranks: readonly (number | undefined)[]) {
  const share = (k: number) => ranks.filter((rank) => rank !== undefined && rank <= k).length / ranks.length;
  return { hitAt1: share(1), hitAt3: share(3), mrr: ranks.reduce<number>((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / ranks.length };
}

/** A 5e table on the public lantern-watch kit, as a hosted game sees it on its first turn. */
function rulesRequest(): BrainContextRequest {
  const kit = loadExternalKit(kitFile, "lantern-watch kit");
  const store = new SqliteCanonLog(":memory:");
  const sessionId = "rules-eval";
  const ctx = { sessionId, actor: "dm" };
  store.initialize({ ...kit, ruleset }, 42, ctx, { topologyId: "mill" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "resolve_rule", action: "create_character", args: rulesetFor(ruleset)!.system!.table!.starter("hero_1", "Ada", "guerrero") }, ctx);
  store.record({ type: "set_sheet", playerId: "hero_1", sheet: { id: "hero_1", name: "Ada", job: "guerrero" } }, ctx);
  const state = store.project();
  const request = { state, sessionId, knowledge: tableKnowledge(state, sessionId), events: store.read(), turn: 1, inputs: [],
    planContext: {} as BrainContextRequest["planContext"] };
  store.close();
  return request;
}

const answerTool = {
  name: "answer",
  description: "Entrega la respuesta final a la pregunta de reglas.",
  parameters: { type: "object", additionalProperties: false, required: ["text", "citations"], properties: {
    text: { type: "string", description: "Respuesta en castellano rioplatense, sustentada solo por lo citado. Vacía si no tenés cita." },
    citations: { type: "array", items: { type: "string" }, description: "id de las entradas que la sustentan." },
  } },
};

/** One Rulekeeper consult: the Brain model with the production rules tools and brief, answering through `answer`; without a search it gets main's `rules_lookup` alone. */
async function answer(model: DmModel, request: BrainContextRequest, search: RulesSearch | undefined, question: string) {
  const tools = rulekeeperTools(model, request, search ?? keywordSearch)
    .filter(({ tool }) => tool.name === "rules_lookup" || (search && tool.name === "rules_search"));
  const system = `Sos el Brain de Astarion respondiendo la pregunta de reglas de un jugador en una mesa de D&D 5e.\n${RULEKEEPER_LOOKUP_ADDENDUM}${search ? rulesTextAddendum(request.state) : ""}\nRespondé con la herramienta answer.`;
  const messages: Message[] = [{ role: "user", text: JSON.stringify({ jugador: "Ada", pregunta: question }) }];
  const searches: string[] = [];
  for (let round = 0; round < 4; round++) {
    const reply = await model.generate(system, messages, [...tools.map(({ tool }) => tool), answerTool]);
    messages.push({ role: "assistant", reply });
    if (!reply.calls?.length) return { text: reply.text ?? "", citations: [], searches };
    for (const call of reply.calls) {
      if (call.name === "answer") {
        const { text, citations } = call.args as { text?: unknown; citations?: unknown };
        return { text: typeof text === "string" ? text : "", citations: Array.isArray(citations) ? citations.map(String) : [], searches };
      }
      const tool = tools.find(({ tool }) => tool.name === call.name);
      if (call.name === "rules_search") searches.push(String((call.args as { query?: unknown }).query));
      messages.push({ role: "tool", call, result: tool ? await tool.execute(call.args) : { error: "Herramienta desconocida" } });
    }
  }
  return { text: "", citations: [], searches };
}

const judgeFormat = {
  name: "astarion_rules_answer_v1",
  schema: { type: "object", additionalProperties: false, required: ["verdict", "reason"], properties: {
    verdict: { type: "string", enum: ["correct", "incorrect", "unanswered"] }, reason: { type: "string" },
  } },
};

async function judge(model: DmModel, question: RulesQuestion, text: string) {
  const reply = await model.generate(
    "You grade a tabletop Game Master's answer to a D&D 5e (SRD 5.1) rules question against the reference ruling. "
    + "correct: it gives the reference ruling's key outcome and states nothing that contradicts it. incorrect: it misses or contradicts "
    + "the key outcome. unanswered: it declines or says it has no rule to cite. The answer is in Spanish; judge the substance.",
    [{ role: "user", text: JSON.stringify({ question: question.question, reference: question.reference, answer: text }) }], []);
  const parsed = JSON.parse(reply.text ?? "") as { verdict: Verdict; reason: string };
  return parsed;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

async function main() {
  const { values } = parseArgs({ options: {
    out: { type: "string" }, runs: { type: "string", default: "1" }, "cap-usd": { type: "string", default: "6" },
    "retrieval-only": { type: "boolean", default: false },
  } });
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  if (!values.out) throw new Error("Usage: pnpm sim:rules --out <dir> [--runs n] [--cap-usd n] [--retrieval-only]");
  const runs = Number(values.runs);
  const capUsd = Number(values["cap-usd"]);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 5 || !(capUsd > 0 && capUsd <= 20)) {
    throw new Error("--runs must be 1–5 and --cap-usd in (0, 20].");
  }
  mkdirSync(values.out, { recursive: true, mode: 0o700 });
  const budget = new EvalBudget(capUsd);
  const url = process.env.ASTARION_QDRANT_URL;
  const hybrid = createRulesSearch({ url, apiKey: key, budget });
  const dense = createRulesSearch({ url, apiKey: key, budget, using: "dense" });
  const text: RulesText = rulesTextFor(ruleset)!;
  const questions = loadRulesQuestions();

  const retrieval: Record<string, Record<string, (number | undefined)[]>> = {};
  for (const phrasing of ["query", "question"] as const) {
    const ranks: Record<string, (number | undefined)[]> = { keyword: [], dense: [], hybrid: [] };
    for (const question of questions) {
      const asked = question[phrasing];
      ranks.keyword.push(firstHit(keywordRulesSearch(text, asked, 3).map(({ id }) => id), question.expected));
      for (const [arm, search] of [["dense", dense], ["hybrid", hybrid]] as const) {
        const { sections, mode } = await search(text, asked, 3);
        if (mode !== arm) throw new Error(`Qdrant unavailable: ${arm} search fell back to ${mode}`);
        ranks[arm].push(firstHit(sections.map(({ id }) => id), question.expected));
      }
    }
    retrieval[phrasing] = ranks;
  }

  const rows: AnswerRow[] = [];
  if (!values["retrieval-only"]) {
    const model = openaiResponses(key, brain, "medium", "default", budget.intercept("brain", brain));
    const grader = openaiResponses(key, judgeModel, "medium", "default", budget.intercept("judge", judgeModel), 2048, judgeFormat);
    const request = rulesRequest();
    for (let run = 1; run <= runs; run++) {
      for (const question of questions) {
        for (const [arm, search] of [["without", undefined], ["keyword", keywordSearch], ["hybrid", hybrid]] as const) {
          const started = performance.now();
          const result = await answer(model, request, search, question.question);
          const seconds = (performance.now() - started) / 1000;
          const grade = result.text.trim() ? await judge(grader, question, result.text) : { verdict: "unanswered" as const, reason: "No answer" };
          rows.push({ arm, id: question.id, run, ...result, seconds, verdict: grade.verdict, reason: grade.reason,
            validCitations: result.citations.length > 0 && citesPublicRules(result.citations, ruleset),
            citedExpected: result.citations.some((id) => question.expected.includes(id)) });
          console.log(`${run} ${question.id} ${arm}: ${grade.verdict}`);
        }
      }
    }
  }

  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const spend = budget.report();
  const report = { revision, brain: `${brain} (medium)`, judge: `${judgeModel} (medium)`, questions: questions.length, runs,
    sections: text.sections.length, retrieval: Object.fromEntries(Object.entries(retrieval).map(([phrasing, ranks]) =>
      [phrasing, Object.fromEntries(Object.entries(ranks).map(([arm, list]) => [arm, retrievalSummary(list)]))])),
    answers: rows, spendUsd: spend.estimatedUsd };
  writeFileSync(`${values.out}/report.json`, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });

  const lines = [
    `# Rulekeeper rules index eval`, "",
    `${questions.length} tricky 5e rules questions ([questions.json](questions.json)) on the ${text.sections.length}-section SRD 5.1 index; revision \`${revision.slice(0, 7)}\`.`, "",
    "## Retrieval (top 3, no model)", "",
    "| Query | Search | Hit@1 | Hit@3 | MRR |", "| --- | --- | --- | --- | --- |",
    ...Object.entries(report.retrieval).flatMap(([phrasing, arms]) => Object.entries(arms).map(([arm, { hitAt1, hitAt3, mrr }]) =>
      `| ${phrasing === "query" ? "English search" : "Player's Spanish question"} | ${arm} | ${percent(hitAt1)} | ${percent(hitAt3)} | ${mrr.toFixed(2)} |`)),
  ];
  if (rows.length) {
    lines.push("", `## Answers (${brain} medium, judged by ${judgeModel} medium, ${runs} run${runs > 1 ? "s" : ""})`, "",
      "| Rulekeeper | Correct | Incorrect | Unanswered | Cites a valid entry | Cites the right section | Mean seconds |",
      "| --- | --- | --- | --- | --- | --- | --- |");
    for (const arm of ["without", "keyword", "hybrid"] as const) {
      const armRows = rows.filter((row) => row.arm === arm);
      const share = (test: (row: AnswerRow) => boolean) => percent(armRows.filter(test).length / armRows.length);
      lines.push(`| ${{ without: "Without index (main)", keyword: "SRD index, keyword only (no Qdrant)", hybrid: "SRD index, hybrid (Qdrant)" }[arm]} | ${share(({ verdict }) => verdict === "correct")} | `
        + `${share(({ verdict }) => verdict === "incorrect")} | ${share(({ verdict }) => verdict === "unanswered")} | `
        + `${share(({ validCitations }) => validCitations)} | ${share(({ citedExpected }) => citedExpected)} | `
        + `${(armRows.reduce((sum, { seconds }) => sum + seconds, 0) / armRows.length).toFixed(1)} |`);
    }
    lines.push("", "| Question | Without | Keyword | Hybrid | Sections cited with the hybrid index |", "| --- | --- | --- | --- | --- |",
      ...questions.map(({ id }) => {
        const verdicts = (arm: string) => rows.filter((row) => row.id === id && row.arm === arm).map(({ verdict }) => verdict).join(", ");
        const cited = [...new Set(rows.filter((row) => row.id === id && row.arm === "hybrid").flatMap(({ citations }) => citations))];
        return `| ${id} | ${verdicts("without")} | ${verdicts("keyword")} | ${verdicts("hybrid")} | ${cited.map((cite) => `\`${cite}\``).join(", ")} |`;
      }));
  }
  lines.push("", `Estimated spend: USD ${spend.estimatedUsd.toFixed(2)}.`, "");
  writeFileSync(`${values.out}/report.md`, lines.join("\n"), { mode: 0o600 });
  console.log(lines.join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
