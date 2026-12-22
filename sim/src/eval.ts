import { randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadExternalKit } from "@astarion/brain/kit";
import { openai } from "@astarion/brain/providers";
import { EvalBudget } from "@astarion/brain/request-budget";
import { fixtureModels } from "./eval-fixture.js";
import { runQuality } from "./eval-quality.js";
import { externalBrain } from "./external-brain.js";
import { markdown } from "./eval-report.js";
import type { EvalReport } from "./eval-report.js";
import { reviewTable } from "./eval-review.js";
import { personaStyles, playTable } from "./eval-table.js";
import type { Persona } from "./eval-table.js";

const brain = "gpt-6.2-sol";
const terra = "gpt-6.1-terra";

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: "boolean" }, "out-dir": { type: "string" }, "cap-usd": { type: "string", default: "10" },
    turns: { type: "string" }, seed: { type: "string" }, personas: { type: "string" }, "timeout-ms": { type: "string" },
    runtime: { type: "string", default: "2" }, kit: { type: "string" },
    quality: { type: "boolean" }, "long-horizon": { type: "boolean" }, "long-scene": { type: "string" }, arm: { type: "string" }, "play-repeats": { type: "string" }, "judge-repeats": { type: "string" },
    sessions: { type: "boolean" }, "long-context-tokens": { type: "string" },
    "local-brain": { type: "string" }, "local-narrator": { type: "string" }, "local-url": { type: "string" },
    "local-brain-completion": { type: "boolean" },
    "external-brain": { type: "string" },
  } });
  const live = values.live === true;
  const dir = values["out-dir"];
  const turns = Number(values.turns ?? (live ? "6" : "1"));
  const runtime = values.runtime === "1" ? 1 : 2;
  const seed = values.seed === undefined ? (live ? randomInt(2 ** 48 - 1) : runtime === 1 ? 42 : 43) : Number(values.seed);
  const timeoutMs = Number(values["timeout-ms"] ?? "180000");
  // An outside agent or a self-hosted model may take many minutes per plan, and the round deadline must outlast it.
  const maxTimeoutMs = values["external-brain"] ? 7_200_000 : values["local-brain"] || values["local-narrator"] ? 3_600_000 : 600_000;
  if (values.quality) {
    const kit = values.kit ?? process.env.ASTARION_KIT_PATH;
    const externalBrain = values["external-brain"];
    if (!live || !dir || (!kit && !values["long-horizon"]) || (values["long-horizon"] && values.kit !== undefined)
      || (values["long-scene"] !== undefined && !values["long-horizon"])
      || values.runtime !== "2" || values.turns !== undefined
      || values.personas !== undefined || values.seed !== undefined
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs
      || [values["local-brain"], values["local-narrator"], externalBrain].some((name) => name === "")
      || (externalBrain !== undefined && values["local-brain"] !== undefined)
      || (values["local-url"] !== undefined && !values["local-brain"] && !values["local-narrator"])
      || (values["local-brain-completion"] && !values["local-brain"])) {
      throw new Error("Usage: pnpm sim:eval --quality --live --out-dir <new dir> [--long-horizon [--long-scene tide-register|harbor-fair] | --kit <absolute path> or ASTARION_KIT_PATH] [--sessions] [--arm main] [--long-context-tokens N] [--play-repeats 3] [--judge-repeats 3] [--cap-usd 10] [--local-brain <model> [--local-brain-completion]] [--local-narrator <model>] [--local-url http://127.0.0.1:11434/v1] [--external-brain <dir>]");
    }
    const local = values["local-brain"] || values["local-narrator"] ? {
      url: values["local-url"] ?? "http://127.0.0.1:11434/v1", brain: values["local-brain"], narrator: values["local-narrator"],
      brainCompletion: values["local-brain-completion"],
    } : undefined;
    await runQuality(dir, { arm: values.arm ?? "main", kit, longHorizon: values["long-horizon"], longScene: values["long-scene"], plays: Number(values["play-repeats"] ?? "3"),
      judges: Number(values["judge-repeats"] ?? "3"), capUsd: Number(values["cap-usd"]), timeoutMs, sessions: values.sessions,
      longContextTokens: values["long-context-tokens"] === undefined ? undefined : Number(values["long-context-tokens"]), local, externalBrain });
    return;
  }
  if (values.arm !== undefined || values["play-repeats"] !== undefined || values["judge-repeats"] !== undefined || values["long-horizon"] || values["long-scene"] !== undefined
    || values.sessions || values["long-context-tokens"] !== undefined
    || values["local-brain"] !== undefined || values["local-narrator"] !== undefined || values["local-url"] !== undefined
    || values["local-brain-completion"] !== undefined) {
    throw new Error("--arm, --play-repeats, --judge-repeats, --long-horizon, --long-scene, --sessions, --long-context-tokens and --local-* require --quality");
  }
  const personas = (values.personas ?? "cautious,social,beginner").split(",");
  if (!dir || !["1", "2"].includes(values.runtime) || !Number.isSafeInteger(turns) || turns < 1 || turns > 30
    || !Number.isSafeInteger(seed) || seed < 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs
    || personas.length < 2 || personas.length > 4 || personas.some((name) => !Object.hasOwn(personaStyles, name))
    || (!live && (values.personas !== undefined || values.turns !== undefined || values.seed !== undefined))) {
    throw new Error("Usage: pnpm sim:eval --out-dir <new dir> [--runtime 1|2] [--live [--kit <absolute path>] [--cap-usd 10] [--turns 6] [--seed N] [--personas cautious,social,beginner] [--timeout-ms 180000] [--external-brain <dir>]]");
  }
  if (values.kit !== undefined && (!live || runtime !== 2)) throw new Error("--kit requires --live and runtime 2.");
  const externalBrainDir = values["external-brain"];
  if (externalBrainDir !== undefined && (!live || runtime !== 2 || !externalBrainDir)) throw new Error("--external-brain requires --live and runtime 2.");
  const kitCampaign = values.kit === undefined ? undefined : loadExternalKit(values.kit, "--kit");
  const budget = new EvalBudget(Number(values["cap-usd"]));
  const key = process.env.OPENAI_API_KEY;
  if (live && !key) throw new Error("Missing OPENAI_API_KEY");
  const modelPolicy: EvalReport["modelPolicy"] = live
    ? { brain: externalBrainDir ? `external agent (OpenAI ${brain} medium for intent checks)` : `OpenAI ${brain} medium`, narrator: `OpenAI ${terra} medium`, player: `OpenAI ${terra} medium`, judge: `OpenAI ${terra} medium` }
    : { all: "offline recorded responses" };
  const dm = live ? {
    ...openai(key!, brain, "medium", budget.intercept("brain", brain)),
    narrator: openai(key!, terra, "medium", budget.intercept("narrator", terra)),
  } : undefined;
  const models = live ? {
    dm: externalBrainDir ? externalBrain(externalBrainDir, dm!, { timeoutMs }) : dm!,
    player: openai(key!, terra, "medium", budget.intercept("player", terra)),
    judge: openai(key!, terra, "medium", budget.intercept("judge", terra)),
  } : fixtureModels(runtime);
  mkdirSync(dir, { mode: 0o700 });
  let tick = 0;
  const table = await playTable(models, budget, {
    path: join(dir, "game.sqlite"), seed, runtime, turns, personas: personas as Persona[], timeoutMs, kitCampaign,
    ...(live ? {} : { now: () => tick++ }),
  });
  const review = await reviewTable(table, models.judge, models.player, budget, timeoutMs);
  const report: EvalReport = {
    mode: live ? "live" : "fixture", seed, runtime: table.runtime, modelPolicy, outcome: table.outcome, seats: table.seats,
    canon: table.canon, timings: table.timings, transcript: table.transcript, review, spend: budget.report(),
  };
  writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(join(dir, "report.md"), markdown(report), { mode: 0o600 });
  console.log(`${dir}/report.md: ${report.outcome}; ${review.comparisons.length}/${review.sceneCount} scenes reviewed; `
    + `estimated USD ${report.spend.estimatedUsd.toFixed(6)}; ${review.issues.length} harness issue(s)`);
  if (review.issues.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
