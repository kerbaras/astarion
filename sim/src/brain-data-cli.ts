import { appendFileSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { openai, openaiResponses } from "@astarion/dm-agent/providers";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { BRAIN_SAMPLE_SCHEMA, brainPrompt, checkDraft, replanTurn, replayLivePlan, savedTurns } from "./brain-data.js";
import type { BrainPrompt, DraftCheck } from "./brain-data.js";
import { comparePlans, judgePlan, planCompareFormat, planJudgeFormat } from "./brain-judge.js";

const brain = "gpt-6.2-sol";
const terra = "gpt-6.1-terra";
const usage = `Usage: pnpm sim:brain <command> ...
  prompts --save <game.sqlite> --label <name> [--variants <variants.jsonl>] --out <prompts.jsonl>
      Brain requests of every planned beat, or of synthetic {id, turn, inputs} variants on recorded beats (no model calls)
  live --save <game.sqlite> --label <name> --out <samples.jsonl>       the live Sol plans, executed on the rebuilt beats
  check --save <game.sqlite> --label <name> --drafts <drafts.jsonl> [--variants <variants.jsonl>] --source <tag> --out <samples.jsonl>
  replan --save <game.sqlite> --label <name> --turns 3,7 --cap-usd 2 --out <samples.jsonl>     Sol on the same requests
  judge --prompts <prompts.jsonl> --samples <samples.jsonl> --cap-usd 2 --out <judged.jsonl>   blind Terra grade
  compare --prompts <prompts.jsonl> --a <samples.jsonl> --b <samples.jsonl> --cap-usd 2 --out <pairs.jsonl>`;

type Variant = { id: string; turn: number; inputs: { id: string; seat: string; text: string }[] };

export type BrainSample = {
  schema: typeof BRAIN_SAMPLE_SCHEMA; id: string; promptId: string; source: string; label: string; game: string; turn: number;
  meta?: Record<string, unknown>;
} & DraftCheck;

const readJsonl = <T>(path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);
const writeLine = (path: string, value: unknown) => appendFileSync(path, JSON.stringify(value) + "\n", { mode: 0o600 });
const promptMap = (path: string) => new Map(readJsonl<BrainPrompt>(path).map((prompt) => [prompt.id, prompt]));

function sample(source: string, label: string, game: string, turn: number, check: DraftCheck,
  meta?: Record<string, unknown>, promptId = `${label}:t${turn}`): BrainSample {
  return { schema: BRAIN_SAMPLE_SCHEMA, id: `${source}:${promptId}`, promptId, source, label, game, turn, ...(meta && { meta }), ...check };
}

function budgeted(capUsd: number) {
  if (!(capUsd > 0 && capUsd <= 20)) throw new Error("--cap-usd must be in (0, 20]");
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  return { key, budget: new EvalBudget(capUsd) };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: {
    save: { type: "string" }, label: { type: "string" }, out: { type: "string" }, drafts: { type: "string" },
    source: { type: "string" }, turns: { type: "string" }, "cap-usd": { type: "string" }, prompts: { type: "string" },
    samples: { type: "string" }, a: { type: "string" }, b: { type: "string" }, variants: { type: "string" },
  } });
  const { save, label, out } = values;
  if (!out) throw new Error(usage);
  const variants = values.variants ? readJsonl<Variant>(values.variants) : undefined;
  if (command === "prompts" && save && label) {
    if (variants) for (const { id, turn, inputs } of variants) writeLine(out, await brainPrompt(save, label, turn, { id, inputs }));
    else for (const { turn } of savedTurns(save)) writeLine(out, await brainPrompt(save, label, turn));
  } else if (command === "live" && save && label) {
    for (const { game, turn } of savedTurns(save)) writeLine(out, sample("sol-live", label, game, turn, await replayLivePlan(save, turn)));
  } else if (command === "check" && save && label && values.drafts && values.source) {
    const game = savedTurns(save)[0]?.game ?? "";
    const beats = new Map<string, { turn: number; inputs?: Variant["inputs"] }>(variants?.map(({ id, turn, inputs }) => [id, { turn, inputs }])
      ?? savedTurns(save).map(({ turn }) => [`${label}:t${turn}`, { turn }]));
    for (const { promptId, draft, meta } of readJsonl<{ promptId: string; draft: unknown; meta?: Record<string, unknown> }>(values.drafts)) {
      const beat = beats.get(promptId);
      if (!beat) continue;
      const check = await checkDraft(save, beat.turn, draft, beat.inputs);
      writeLine(out, sample(values.source, label, game, beat.turn, check, meta, promptId));
    }
  } else if (command === "replan" && save && label && values.turns && values["cap-usd"]) {
    const { key, budget } = budgeted(Number(values["cap-usd"]));
    const model = openai(key, brain, "medium", budget.intercept("brain", brain));
    const game = savedTurns(save)[0]?.game ?? "";
    for (const turn of values.turns.split(",").map(Number)) {
      const before = budget.report().estimatedUsd;
      const check = await replanTurn(save, turn, model);
      writeLine(out, sample("sol-replan", label, game, turn, check, { usd: budget.report().estimatedUsd - before }));
    }
    console.log(`Sol replan USD ${budget.report().estimatedUsd.toFixed(4)}`);
  } else if (command === "judge" && values.prompts && values.samples && values["cap-usd"]) {
    const { key, budget } = budgeted(Number(values["cap-usd"]));
    const judge = openaiResponses(key, terra, "medium", "default", budget.intercept("judge", terra), 4096, planJudgeFormat);
    const prompts = promptMap(values.prompts);
    for (const row of readJsonl<BrainSample>(values.samples)) {
      const prompt = prompts.get(row.promptId);
      if (!prompt || !row.plan) continue;
      writeLine(out, { sampleId: row.id, source: row.source, judgment: await judgePlan(judge, prompt, row) });
    }
    console.log(`Terra judge USD ${budget.report().estimatedUsd.toFixed(4)}`);
  } else if (command === "compare" && values.prompts && values.a && values.b && values["cap-usd"]) {
    const { key, budget } = budgeted(Number(values["cap-usd"]));
    const judge = openaiResponses(key, terra, "medium", "default", budget.intercept("judge", terra), 4096, planCompareFormat);
    const prompts = promptMap(values.prompts);
    const others = new Map(readJsonl<BrainSample>(values.b).map((row) => [row.promptId, row]));
    for (const a of readJsonl<BrainSample>(values.a)) {
      const b = others.get(a.promptId);
      const prompt = prompts.get(a.promptId);
      if (!b?.plan || !a.plan || !prompt) continue;
      const swap = Math.random() < 0.5;
      const { preferred, reason } = await comparePlans(judge, prompt, swap ? b : a, swap ? a : b);
      const winner = preferred === "tie" ? "tie" : (preferred === "A") !== swap ? a.source : b.source;
      writeLine(out, { promptId: a.promptId, a: a.id, b: b.id, winner, reason });
    }
    console.log(`Terra compare USD ${budget.report().estimatedUsd.toFixed(4)}`);
  } else {
    throw new Error(usage);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
