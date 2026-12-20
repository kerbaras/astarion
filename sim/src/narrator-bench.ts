// Narrator benchmark: every arm voices the same public cases through the hosted Narrator path (Game Master context,
// validator, prose gate) with its own model, reasoning effort, history strategy, Brain direction and prompt. Two blind
// judges then score what the table heard, shuffled, never told which arm, model or strategy wrote it.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { DmModel } from "@astarion/brain";
import { buildNarrationContext, compactScene } from "@astarion/brain/context";
import type { NarrationContext, NarratorContextRequest, NarratorContextResult } from "@astarion/brain/context";
import { tokenCost, tokenRates } from "@astarion/brain/pricing";
import { openai, openaiCompatible, openaiResponses, openrouter } from "@astarion/brain/providers";
import type { OpenRouterReasoning } from "@astarion/brain/providers";
import { EvalBudget, EvalStop } from "@astarion/brain/request-budget";
import { judgeAxes, judgeSystem, voiceCase } from "./narrator-dataset.js";
import type { Generation, JudgeScores } from "./narrator-dataset.js";
import { readCases } from "./plan-dataset.js";
import type { PlanCase } from "./plan-dataset.js";

export type Role = "brain" | "narrator" | "player" | "judge" | "prose-gate";
export type ModelSpec =
  | { provider: "openai"; model: string; effort?: "none" | "low" | "medium" | "high" }
  | { provider: "openrouter"; model: string; reasoning: OpenRouterReasoning; route?: string }
  | { provider: "local"; model: string; url: string };
export type Arm = {
  id: string;
  /** Which case set the arm voices. */
  set: string;
  narrator: ModelSpec;
  /** History the narrator hears: production's scene window, every line verbatim, a compacted summary, or this turn only. */
  history?: "scene" | "full" | "compact" | "none";
  /** The Brain's direction: the plan's narratorCue (production), none, or a Storyteller brief the Brain writes for the turn. */
  direction?: "cue" | "none" | "brief";
  /** An addendum to the narrator's system prompt. */
  prompt?: "default" | "craft" | "terse" | "examples";
};
export type BenchConfig = {
  sets: Record<string, { cases: string[]; take: number }>;
  brain: ModelSpec;
  gate: ModelSpec;
  judges: (ModelSpec & { id: string })[];
  arms: Arm[];
};
type Result = {
  case: string; status: "kept" | "repaired" | "fallback" | "error"; problem?: string; facts?: unknown; heard?: string;
  drafts?: number; firstDraftMs?: number; narratorMs?: number; turnMs?: number;
  outputTokens?: number; reasoningTokens?: number; narratorUsd?: number;
};
type Judgment = { key: string; judge: string; scores: JudgeScores; reason: string };

// The most one call may cost, held against the cap until the provider reports the real price.
const reserveUsd = 0.25;

export const promptAddenda: Record<NonNullable<Arm["prompt"]>, string> = {
  default: "",
  craft: `## Oficio
Contá cada momento como escena y no como resumen: presente, una imagen sensorial precisa anclada en el marco de la escena, la reacción física de quien actúa, PNJ con gesto y voz propios, tensión y ritmo. Cada segmento de narración son dos o tres oraciones con al menos una imagen concreta del lugar o del cuerpo de quien actúa además del hecho; nunca una lista de acciones.`,
  terse: `## Brevedad
Es una intervención hablada: cada segmento de narración en una o dos oraciones, sin adjetivos de relleno ni recapitulaciones. Primero el hecho, después una sola imagen.`,
  examples: "",
};

const briefSystem = `Sos el Game Master de una mesa de rol en español rioplatense. Antes de que el narrador cuente este turno, escribile la dirección pública del Storyteller a partir de lo que ya escuchó la mesa y de lo que acaban de decir los jugadores.
Devolvé solo un JSON {"storyBeat": string, "pacingNote": string, "callbacks": string[], "avoidRepeating": string[]}: storyBeat, el pulso dramático y el tono de este momento (hasta 220 caracteres); pacingNote, el ritmo (hasta 200); callbacks, hasta 3 cosas que la mesa ya escuchó y conviene retomar; avoidRepeating, hasta 4 imágenes o fórmulas ya usadas.
Nada de secretos, resultados, pistas, opciones ni hechos nuevos: solo lo que la mesa ya escuchó.`;

export const benchJudgeSystem = `${judgeSystem}
Si viene mesaAntes, es lo que la mesa escuchó antes de este turno: tomalo como contexto de continuidad, no como hechos de este turno.
Formato exacto: {"scores": {"fidelity": n, "voice": n, "craft": n, "agency": n, "economy": n}, "reason": "..."}.`;

export const readJsonl = <T>(path: string): T[] => existsSync(path)
  ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : [];
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** `take` cases spread evenly across the set's files, the same ones on every run. */
export function pickCases(files: readonly string[], take: number): PlanCase[] {
  const all = files.flatMap((file) => readCases(file));
  if (take >= all.length) return all;
  return Array.from({ length: take }, (_, i) => all[Math.floor((i * all.length) / take)]);
}

/** The narration lines the judges may hear as context: the case's own history beats, never the engine's private state. */
function tableBefore(planCase: PlanCase) {
  const names = new Map(planCase.situation.party.map(({ id, name }) => [id, name]));
  return (planCase.history ?? []).flatMap(({ inputs, narration }) => [
    ...inputs.map(({ seat, text }) => `${names.get(seat) ?? seat}: ${text}`),
    ...narration ? [`DM: ${narration}`] : [],
  ]);
}

/** Replaces production's scene window with another history strategy; the turn is the last `turnInputs` player lines. */
export async function historyContext(
  strategy: NonNullable<Arm["history"]>, built: NarratorContextResult, request: NarratorContextRequest, compactor: DmModel,
  turnInputs: number,
): Promise<NarratorContextResult> {
  if (strategy === "scene" || !request.transcript) return built;
  const visible = request.knowledge.isPublicTranscriptText;
  const all = buildNarrationContext({ ...request.transcript, enteredAt: 0, publishedSummary: undefined }, visible);
  if (strategy === "full") return { ...built, narrationContext: all };
  const lines = all.currentSceneMessages;
  // Earlier beats without narration leave their player lines unseparated from this turn's.
  let told = lines.length;
  while (told > 0 && lines[told - 1].speaker !== "DM" && told > lines.length - turnInputs) told--;
  const turn = lines.slice(told);
  const before: NarrationContext = { ...all, currentSceneMessages: lines.slice(0, told) };
  const summary = strategy === "compact" && told ? await compactScene(compactor, undefined, before, visible) : undefined;
  return { ...built, narrationContext: {
    previousScenesSummary: summary ?? [], currentSceneMessages: turn, currentSceneRolls: strategy === "none" ? [] : all.currentSceneRolls,
  } };
}

function parseJson(text: string | undefined) {
  const body = text?.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(body || "null") as unknown;
}

export function percentile(values: number[], p: number) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/** A model for `spec`, metered against `budget`: OpenAI token rates, OpenRouter's reported cost, or free when local. */
export function specModel(budget: EvalBudget, spec: ModelSpec, role: Role): DmModel {
  if (spec.provider === "openai") {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY is required");
    const intercept = budget.intercept(role, spec.model);
    return role === "prose-gate"
      ? openaiResponses(key, spec.model, spec.effort, "default", intercept, 1024)
      : openai(key, spec.model, spec.effort, intercept);
  }
  if (spec.provider === "local") return openaiCompatible(spec.url, spec.model, undefined, budget.local(role, spec.model), 600_000);
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is required");
  const routed = openrouter(key, spec.model, undefined, spec.route, spec.reasoning);
  return { generate: (system, messages, tools) => budget.meter(role, spec.model, reserveUsd, async () => {
    const value = await routed.generate(system, messages, tools);
    return { value, usd: value.usage?.costUsd ?? reserveUsd };
  }) };
}

class Bench {
  readonly budget: EvalBudget;
  readonly spendPath: string;
  readonly priorUsd: number;

  constructor(readonly config: BenchConfig, readonly out: string, cap: number) {
    mkdirSync(out, { recursive: true });
    this.spendPath = join(out, "spend.json");
    // The cap covers every run against this output directory, not just this one.
    this.priorUsd = existsSync(this.spendPath) ? (JSON.parse(readFileSync(this.spendPath, "utf8")) as { usd: number }).usd : 0;
    if (this.priorUsd >= cap) throw new Error(`Already spent $${this.priorUsd.toFixed(2)} of the $${cap} cap`);
    this.budget = new EvalBudget(cap - this.priorUsd);
  }

  saveSpend() {
    const { estimatedUsd, unconfirmedUsd } = this.budget.report();
    writeFileSync(this.spendPath, JSON.stringify({ usd: this.priorUsd + estimatedUsd + unconfirmedUsd }) + "\n");
  }

  model(spec: ModelSpec, role: Role): DmModel {
    return specModel(this.budget, spec, role);
  }

  cases(set: string) {
    const entry = this.config.sets[set];
    if (!entry) throw new Error(`Unknown case set ${set}`);
    return pickCases(entry.cases, entry.take);
  }

  async voice(arm: Arm, planCase: PlanCase, narrator: DmModel, brain: DmModel, gate: DmModel, examples: string): Promise<Result> {
    const { history = "scene", direction = "cue", prompt = "default" } = arm;
    const addendum = prompt === "examples" ? examples : promptAddenda[prompt];
    const voiced = await voiceCase(planCase, { brain, narrator, proseGate: gate }, {
      ...(direction !== "none" && { cue: planCase.plan.narratorCue }),
      context: async (built, request) => {
        const context = await historyContext(history, built, request, { generate: narrator.generate }, planCase.inputs.length);
        const messages = [...context.messages ?? []];
        if (direction === "brief") {
          const lines = buildNarrationContext({ ...request.transcript!, enteredAt: 0, publishedSummary: undefined },
            request.knowledge.isPublicTranscriptText).currentSceneMessages;
          const reply = await brain.generate(briefSystem, [{ role: "user", text: JSON.stringify({ mesa: lines }) }], []);
          const brief = JSON.stringify({ storytellerDirection: parseJson(reply.text) });
          if (request.isPublicText(brief)) messages.push({ role: "user", text: brief });
        }
        return {
          ...context,
          ...(messages.length && { messages }),
          ...(addendum && { systemAddendum: [context.systemAddendum, addendum].filter(Boolean).join("\n\n") }),
        };
      },
    });
    if (typeof voiced === "string") return { case: planCase.id, status: "error", problem: voiced };
    const { narration, generations, narratorMs, turnMs } = voiced;
    const final = generations.at(-1);
    // Tool rounds continue a draft; any other call on the draft's system prompt starts a new one.
    const calls = generations.filter(({ system }) => system === final?.system);
    const starts = calls.flatMap((call, i) => call.messages.at(-1)?.role === "tool" ? [] : [i]);
    const firstDraft = calls.slice(0, starts[1] ?? calls.length);
    const facts = calls[0]?.messages.find((message) => message.role === "user");
    const sum = (pick: (generation: Generation) => number | undefined) => calls.reduce((total, call) => total + (pick(call) ?? 0), 0);
    return {
      case: planCase.id,
      status: narration.fallback ? "fallback" : starts.length > 1 ? "repaired" : "kept",
      facts: facts?.role === "user" ? JSON.parse(facts.text) as unknown : null,
      heard: narration.text, drafts: starts.length,
      firstDraftMs: Math.round(firstDraft.reduce((total, { ms }) => total + ms, 0)),
      narratorMs: Math.round(narratorMs), turnMs: Math.round(turnMs),
      outputTokens: sum(({ reply }) => reply.usage?.outputTokens),
      reasoningTokens: sum(({ reply }) => reply.usage?.reasoningTokens),
      narratorUsd: sum(({ reply }) => {
        const usage = reply.usage;
        if (!usage || arm.narrator.provider === "local") return 0;
        if (usage.costUsd !== undefined) return usage.costUsd;
        const rates = tokenRates("OpenAI", arm.narrator.model);
        return rates ? tokenCost(rates, usage.inputTokens, usage.outputTokens, usage.cachedTokens).total : undefined;
      }),
    };
  }

  /** A few short narrations the table liked from the training set, as voice examples. */
  examples() {
    const dir = "datasets/narrator/narrations";
    const files = ["puerto-gris", "feria-ceniza", "ballenero-tormenta"].map((kit) => join(dir, `${kit}.jsonl`));
    const picked = files.flatMap((file) => readJsonl<{ heard: string; judge?: { scores: JudgeScores } }>(file)
      .filter(({ heard }) => heard.length >= 250 && heard.length <= 600)
      .sort((a, b) => total(b.judge?.scores) - total(a.judge?.scores) || a.heard.localeCompare(b.heard)).slice(0, 1));
    return `## Ejemplos de cómo suena una buena intervención
Son de otras mesas: tomá el oficio, nunca sus hechos, nombres ni frases.
${picked.map(({ heard }) => `- «${heard}»`).join("\n")}`;
  }

  async narrate(arms: readonly Arm[], concurrency: number) {
    const brain = this.model(this.config.brain, "brain");
    const gate = this.model(this.config.gate, "prose-gate");
    const examples = this.examples();
    const tasks = arms.flatMap((arm) => {
      const path = join(this.out, `${arm.id}.jsonl`);
      const done = new Set(readJsonl<Result>(path).map(({ case: id }) => id));
      const narrator = this.model(arm.narrator, "narrator");
      return this.cases(arm.set).filter(({ id }) => !done.has(id)).map((planCase) => ({ arm, planCase, path, narrator }));
    });
    let next = 0;
    let stopped: string | undefined;
    const worker = async () => {
      while (!stopped && next < tasks.length) {
        const { arm, planCase, path, narrator } = tasks[next++];
        try {
          const result = await this.voice(arm, planCase, narrator, brain, gate, examples);
          appendFileSync(path, JSON.stringify(result) + "\n");
          console.log(`${arm.id} ${planCase.id}: ${result.status}${result.problem ? ` ${result.problem}` : ""}`);
        } catch (error) {
          // The budget's stop is sticky; the case stays unrecorded so a rerun picks it up.
          if (error instanceof EvalStop) stopped = error.message;
          else console.error(`${arm.id} ${planCase.id}: ${error instanceof Error ? error.message : error}`);
        } finally {
          this.saveSpend();
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    if (stopped) console.error(`Stopped: ${stopped}`);
  }

  /** Each distinct narration is judged once per judge, in an order that mixes arms, with no arm or model named. */
  async judge(arms: readonly Arm[], concurrency: number) {
    const path = join(this.out, "judgments.jsonl");
    const seen = new Set(readJsonl<Judgment>(path).map(({ key, judge }) => `${judge} ${key}`));
    const byId = new Map(Object.keys(this.config.sets).flatMap((set) => this.cases(set)).map((planCase) => [planCase.id, planCase]));
    const items = new Map<string, { planCase: PlanCase; facts: unknown; heard: string }>();
    for (const arm of arms) {
      for (const result of readJsonl<Result>(join(this.out, `${arm.id}.jsonl`))) {
        const planCase = byId.get(result.case);
        if (result.heard === undefined || !planCase) continue;
        items.set(judgmentKey(result), { planCase, facts: result.facts, heard: result.heard });
      }
    }
    const tasks = this.config.judges.flatMap((spec) => {
      const judge = this.model(spec, "judge");
      return [...items].filter(([key]) => !seen.has(`${spec.id} ${key}`)).map(([key, item]) => ({ spec, judge, key, ...item }));
    }).sort((a, b) => hash(`${a.spec.id} ${a.key}`).localeCompare(hash(`${b.spec.id} ${b.key}`)));
    let next = 0;
    let stopped: string | undefined;
    const worker = async () => {
      while (!stopped && next < tasks.length) {
        const { spec, judge, key, planCase, facts, heard } = tasks[next++];
        const before = tableBefore(planCase);
        const asked = JSON.stringify({ hechos: facts, ...(before.length && { mesaAntes: before }), narracion: heard });
        try {
          for (let attempt = 1; ; attempt++) {
            const reply = await judge.generate(benchJudgeSystem, [{ role: "user", text: asked }], []);
            const judged = parseJudgment(reply.text);
            if (judged) {
              appendFileSync(path, JSON.stringify({ key, judge: spec.id, ...judged }) + "\n");
              break;
            }
            if (attempt >= 3) throw new Error(`unreadable judgment: ${reply.text?.slice(0, 200)}`);
          }
        } catch (error) {
          if (error instanceof EvalStop) stopped = error.message;
          else console.error(`${spec.id} ${planCase.id}: ${error instanceof Error ? error.message : error}`);
        } finally {
          this.saveSpend();
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    if (stopped) console.error(`Stopped: ${stopped}`);
    console.log(`${tasks.length - (stopped ? tasks.length - next : 0)} judgments over ${items.size} narrations`);
  }
}

const judgmentKey = (result: Result) => hash(`${result.case}\n${JSON.stringify(result.facts)}\n${result.heard}`);

function total(scores: JudgeScores | undefined) {
  return scores ? judgeAxes.reduce((sum, axis) => sum + scores[axis], 0) : 0;
}

export function parseJudgment(text: string | undefined) {
  try {
    const value = parseJson(text) as { scores?: Record<string, unknown>; reason?: unknown; razon?: unknown } | null;
    // Judges without a response schema sometimes drop the `scores` wrapper.
    const scores = value?.scores ?? value as Record<string, unknown> | null;
    if (!scores || !judgeAxes.every((axis) => Number.isInteger(scores[axis]) && Number(scores[axis]) >= 1 && Number(scores[axis]) <= 5)) {
      return undefined;
    }
    return { scores: Object.fromEntries(judgeAxes.map((axis) => [axis, scores[axis]])) as JudgeScores, reason: String(value?.reason ?? value?.razon ?? "") };
  } catch {
    return undefined;
  }
}

/** One row per arm: how often the first draft held, what the judges scored, how long and how much it took. */
export function summarize(config: BenchConfig, out: string) {
  const judgments = readJsonl<Judgment>(join(out, "judgments.jsonl"));
  const byKey = new Map<string, Judgment[]>();
  for (const judgment of judgments) byKey.set(judgment.key, [...byKey.get(judgment.key) ?? [], judgment]);
  const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
  return config.arms.map((arm) => {
    const results = readJsonl<Result>(join(out, `${arm.id}.jsonl`));
    const heard = results.filter(({ heard }) => heard !== undefined);
    // Only narrations every judge scored, so a run the cap cut short never mixes one-judge and two-judge totals.
    const scored = heard.map((result) => byKey.get(judgmentKey(result)) ?? [])
      .filter((list) => config.judges.every(({ id }) => list.some(({ judge }) => judge === id)));
    const axis = (name: keyof JudgeScores) => mean(scored.map((list) => mean(list.map(({ scores }) => scores[name]))!));
    const byJudge = Object.fromEntries(config.judges.map(({ id }) =>
      [id, mean(scored.flatMap((list) => list.filter(({ judge }) => judge === id).map(({ scores }) => total(scores))))]));
    const count = (status: Result["status"]) => results.filter((result) => result.status === status).length;
    const voiced = results.filter(({ status }) => status !== "error");
    return {
      arm: arm.id, set: arm.set, n: results.length, judged: scored.length,
      kept: count("kept"), repaired: count("repaired"), fallback: count("fallback"), error: count("error"),
      axes: Object.fromEntries(judgeAxes.map((name) => [name, axis(name)])) as Record<keyof JudgeScores, number | undefined>,
      total: mean(scored.map((list) => mean(list.map(({ scores }) => total(scores)))!)), byJudge,
      firstDraftP50: percentile(voiced.map(({ firstDraftMs }) => firstDraftMs ?? 0), 0.5),
      firstDraftP90: percentile(voiced.map(({ firstDraftMs }) => firstDraftMs ?? 0), 0.9),
      turnP50: percentile(voiced.map(({ turnMs }) => turnMs ?? 0), 0.5),
      reasoningTokens: mean(voiced.map(({ reasoningTokens }) => reasoningTokens ?? 0)),
      outputTokens: mean(voiced.map(({ outputTokens }) => outputTokens ?? 0)),
      usdPerTurn: mean(voiced.map(({ narratorUsd }) => narratorUsd ?? 0)),
    };
  });
}

function markdown(rows: ReturnType<typeof summarize>, judges: readonly string[]) {
  const f = (value: number | undefined, digits = 2) => value === undefined ? "–" : value.toFixed(digits);
  const s = (ms: number | undefined) => ms === undefined ? "–" : `${(ms / 1000).toFixed(1)} s`;
  const head = ["arm", "n", "judged", "kept", "repaired", "fallback", ...judgeAxes, "total /25", ...judges, "first draft p50", "p90", "turn p50",
    "reasoning tok", "$/turn"];
  const sets = [...new Set(rows.map(({ set }) => set))];
  return sets.map((set) => [`### ${set}`, "", `| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`,
    ...rows.filter((row) => row.set === set).sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).map((row) => `| ${[
      row.arm, row.n, row.judged, row.kept, row.repaired, row.fallback, ...judgeAxes.map((axis) => f(row.axes[axis])), f(row.total),
      ...judges.map((id) => f(row.byJudge[id])), s(row.firstDraftP50), s(row.firstDraftP90), s(row.turnP50),
      f(row.reasoningTokens, 0), f(row.usdPerTurn, 4),
    ].join(" | ")} |`), ""].join("\n")).join("\n");
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "cap-usd": { type: "string" }, arms: { type: "string" }, concurrency: { type: "string", default: "6" } },
  });
  const [command, configPath, out] = positionals;
  const cap = Number(values["cap-usd"]);
  if (!["narrate", "judge", "report"].includes(command) || !configPath || !out || (command !== "report" && !(cap > 0))) {
    console.error("Usage: narrator-bench narrate|judge <bench.json> <out-dir> --cap-usd <n> [--arms id,id] [--concurrency 6]");
    console.error("       narrator-bench report <bench.json> <out-dir>   (OPENAI_API_KEY, OPENROUTER_API_KEY)");
    process.exitCode = 2;
    return;
  }
  const config = JSON.parse(readFileSync(configPath, "utf8")) as BenchConfig;
  const wanted = values.arms?.split(",");
  const arms = config.arms.filter(({ id }) => !wanted || wanted.includes(id));
  if (command === "report") {
    const rows = summarize(config, out);
    writeFileSync(join(out, "report.json"), JSON.stringify(rows, null, 2) + "\n");
    const text = markdown(rows, config.judges.map(({ id }) => id));
    writeFileSync(join(out, "report.md"), text);
    console.log(text);
    return;
  }
  const bench = new Bench(config, out, cap);
  // In-flight calls are already billed; keep their reservations in the spend a rerun starts from.
  process.once("SIGINT", () => {
    bench.saveSpend();
    process.exit(130);
  });
  if (command === "narrate") await bench.narrate(arms, Number(values.concurrency));
  else await bench.judge(arms, Number(values.concurrency));
  bench.saveSpend();
  console.log(`spent $${(JSON.parse(readFileSync(bench.spendPath, "utf8")) as { usd: number }).usd.toFixed(2)} in ${basename(out)}`);
}

if (process.argv[1]?.endsWith("narrator-bench.js")) await main();
