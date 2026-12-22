import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadExternalKit } from "@astarion/brain/kit";
import { llamaCppQwen, openai, openaiCompatible, openaiResponses } from "@astarion/brain/providers";
import { EvalBudget } from "@astarion/brain/request-budget";
import { resolveEvalArm } from "./eval-arms.js";
import { judgeQuality, qualityEvidence, qualityFormat, qualityRubric, qualityValues, summarizeMetrics } from "./eval-judge.js";
import { judgeLong, longEvidence, longFormatFor } from "./eval-long-judge.js";
import { harborFair } from "./eval-long-fair.js";
import { tideRegister } from "./eval-long-scene.js";
import { qualityScenes } from "./eval-scenes.js";
import { evalIssue, playTable } from "./eval-table.js";
import { externalBrain } from "./external-brain.js";
import type { TableResult } from "./eval-table.js";

const brain = "gpt-6.2-sol";
const terra = "gpt-6.1-terra";
const budgetMaximum = 100;
export const longFixtures = Object.fromEntries([tideRegister, harborFair].map((fixture) => [fixture.scene.id, fixture]));

export async function runQuality(
  dir: string, options: {
    arm: string; kit?: string; longHorizon?: boolean;
    /** Long-horizon fixture id (`longFixtures`), defaulting to `tide-register`. */
    longScene?: string; plays: number; judges: number; capUsd: number; timeoutMs: number;
    sessions?: boolean; longContextTokens?: number;
    /**
     * Self-hosted brain and/or narrator served by an OpenAI-compatible endpoint (e.g. Ollama) at `url`. With
     * `brainCompletion`, the brain is a Qwen3 fine-tune on llama-server, prompted through its raw `/completion`.
     */
    local?: { url: string; brain?: string; narrator?: string; brainCompletion?: boolean };
    /** Directory where an outside agent answers each play's turn plans (see `externalBrain`). */
    externalBrain?: string;
  },
) {
  const { arm, kit, longHorizon, longScene = tideRegister.scene.id, plays, judges, capUsd, timeoutMs, sessions, longContextTokens, local, externalBrain: externalBrainDir } = options;
  if (sessions && !longHorizon) throw new Error("--sessions requires --long-horizon");
  const fixture = longFixtures[longScene];
  if (!fixture) throw new Error(`Unknown long-horizon scene ${longScene}; expected one of ${Object.keys(longFixtures).join(", ")}`);
  if (longContextTokens !== undefined && (arm !== "gm-long-qdrant"
    || !Number.isSafeInteger(longContextTokens) || longContextTokens < 1_000 || longContextTokens > 128_000)) {
    throw new Error("--long-context-tokens requires --arm gm-long-qdrant and a whole number in [1000, 128000]");
  }
  if (!Number.isSafeInteger(plays) || plays < 2 || plays > 20
    || !Number.isSafeInteger(judges) || judges < 2 || judges > 10
    || !(capUsd > 0 && capUsd <= budgetMaximum)) {
    throw new Error("Quality eval requires 2–20 plays, 2–10 judges, and a cap in (0, 100].");
  }
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  const budget = new EvalBudget(capUsd);
  const retrievalCounts = () => ({ brain: 0, narrator: 0, storyteller: 0, citations: 0 });
  let retrievals = retrievalCounts();
  const contextSystem = resolveEvalArm(arm, {
    apiKey: key, budget, contextWindowTokens: longContextTokens,
    onRetrieval(role, cites) {
      retrievals[role]++;
      retrievals.citations += cites;
    },
  });
  if (!longHorizon && !kit) throw new Error("Missing quality eval kit");
  const kitCampaign = longHorizon ? fixture.campaign : loadExternalKit(kit!, "--kit / ASTARION_KIT_PATH");
  if (kitCampaign.schemaVersion !== 2) throw new Error("Quality eval requires runtime 2");
  const scenes = longHorizon ? [fixture.scene] : qualityScenes;
  for (const scene of scenes) {
    if (!kitCampaign.kit.topologies.some(({ id }) => id === scene.topologyId)) {
      throw new Error(`External kit does not support fixture ${scene.id}`);
    }
  }
  const kitSha256 = createHash("sha256").update(longHorizon ? JSON.stringify(kitCampaign) : readFileSync(kit!)).digest("hex");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  mkdirSync(dir, { mode: 0o700 });
  const dmModel = (role: "brain" | "narrator", localModel: string | undefined, model: string) => !localModel
    ? openai(key, model, "medium", budget.intercept(role, model))
    : role === "brain" && local!.brainCompletion
      ? llamaCppQwen(local!.url, localModel, budget.local(role, localModel), timeoutMs)
      : openaiCompatible(local!.url, localModel, "medium", budget.local(role, localModel), timeoutMs);
  const models = {
    dm: {
      ...dmModel("brain", local?.brain, brain),
      narrator: dmModel("narrator", local?.narrator, terra),
    },
    player: openai(key, terra, "medium", budget.intercept("player", terra)),
  };
  const format = longHorizon ? longFormatFor(fixture) : qualityFormat;
  const judge = openaiResponses(key, terra, "medium", "default", budget.intercept("judge", terra), longHorizon ? 4096 : 8192, format, timeoutMs);
  const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  const results = [];
  let interrupted = false;
  let stopped = false;
  for (const scene of scenes) {
    const runs = [];
    for (let play = 1; play <= plays && !stopped; play++) {
      const runDir = join(dir, `${scene.id}-${play}`);
      mkdirSync(runDir, { mode: 0o700 });
      const startSpend = budget.report().estimatedUsd;
      retrievals = retrievalCounts();
      const dm = externalBrainDir ? externalBrain(join(externalBrainDir, `${scene.id}-${play}`), models.dm, { timeoutMs }) : models.dm;
      const table = await playTable({ ...models, dm }, budget, {
        ...scene, path: join(runDir, "game.sqlite"), timeoutMs, kitCampaign, contextSystem, http: true, captureReplyLedger: longHorizon,
        sessionBreaks: sessions ? fixture.sessionBreaks : undefined,
      });
      const playEndSpend = budget.report().estimatedUsd;
      const reviews: Awaited<ReturnType<typeof judgeQuality | typeof judgeLong>>[] = [];
      const issues = [...table.issues];
      if (longHorizon && table.outcome !== "interrupted" && table.timings.length !== scene.turns) {
        issues.push(evalIssue(new Error("Long-horizon play ended before the final checkpoint"), table.timings.at(-1)?.turn ?? 0, "play"));
      }
      if (table.outcome !== "interrupted" && !issues.length) {
        try {
          const assess: () => Promise<Awaited<ReturnType<typeof judgeQuality | typeof judgeLong>>> = longHorizon
            ? judgeLong.bind(null, judge, longEvidence(table, fixture), fixture)
            : judgeQuality.bind(null, judge, qualityEvidence(table));
          budget.signal = AbortSignal.timeout(timeoutMs);
          const samples = await Promise.allSettled(Array.from({ length: judges }, assess));
          for (const sample of samples) {
            if (sample.status === "fulfilled") reviews.push(sample.value);
            else issues.push(evalIssue(sample.reason, table.timings.at(-1)?.turn ?? 0, "review"));
          }
        } catch (error) {
          issues.push(evalIssue(error, table.timings.at(-1)?.turn ?? 0, "review"));
        } finally {
          budget.signal = undefined;
        }
      }
      save(join(runDir, "details.json"), { table, reviews, issues });
      if (issues.length || reviews.length !== judges) interrupted = true;
      try { budget.check(); } catch { stopped = true; }
      runs.push({
        play, outcome: table.outcome, turns: table.timings.length,
        ...(sessions && { sessions: table.sessions, transcriptBytes: transcriptBytes(table.transcript) }),
        reviews: reviews.length, judgeModels: [...new Set(reviews.map(({ model }) => model).filter(Boolean))],
        issues: issues.map(({ kind, phase }) => ({ kind, phase })),
        ...(arm === "gm-long-qdrant" && { retrievals }),
        ...(longHorizon && { playEstimatedUsd: playEndSpend - startSpend,
          judgeEstimatedUsd: budget.report().estimatedUsd - playEndSpend }),
        values: reviews.map((review) => "values" in review ? review.values : qualityValues(review.judgment)),
        firstWordsMs: table.timings.flatMap(({ firstRecapMs }) => firstRecapMs === null ? [] : [firstRecapMs]),
      });
      process.stdout.write(`${scene.id} play ${play}: ${table.outcome}, ${reviews.length}/${judges} judgments, ${issues.length} issue(s)\n`);
    }
    const complete = runs.filter(({ reviews }) => reviews === judges);
    results.push({
      scene: scene.id, provenance: scene.provenance, seed: scene.seed, targetTurns: scene.turns,
      completePlays: complete.length,
      runs: runs.map(({ values: _values, firstWordsMs: _firstWords, ...run }) => run),
      metrics: summarizeMetrics(complete.map(({ values }) => values)),
      firstWords: firstWordsLatency(runs.flatMap(({ firstWordsMs }) => firstWordsMs)),
    });
  }
  const spend = budget.report();
  const modelPolicy = { brain: externalBrainDir ? `external agent (${brain} for intent checks)` : local?.brain ?? brain, narrator: local?.narrator ?? terra, player: terra, judge: terra,
    reasoning: "medium", provider: "OpenAI direct, default tier",
    ...((local?.brain || local?.narrator) && { localProvider: `OpenAI-compatible server at ${local.url}${local.brainCompletion ? " (brain on raw /completion)" : ""}` }), judgeSampling: "Reasoning API defaults; no temperature or seed control" };
  const summary = { arm, revision, kitSha256, plays, judges, modelPolicy, rubricVersion: format.name,
    ...(sessions && { sessionBreaks: fixture.sessionBreaks }), ...(longContextTokens !== undefined && { longContextTokens }), results, spend };
  save(join(dir, "summary.json"), summary);
  const f = (n: number | null) => n === null ? "—" : n.toFixed(2);
  const markdown = [
    `# DM quality: ${arm}`, "",
    `Source revision: \`${revision}\` · Kit SHA-256: \`${kitSha256}\``,
    `Models: brain ${modelPolicy.brain}, narrator ${modelPolicy.narrator}${modelPolicy.localProvider ? ` (${modelPolicy.localProvider})` : ""}; player and judge ${terra}.`,
    `Budget: $ ${spend.estimatedUsd.toFixed(6)} estimated, $ ${spend.unconfirmedUsd.toFixed(6)} unconfirmed reserved, $ ${capUsd} cap.`,
    `Requested: ${plays} plays per scene × ${judges} judgments per play.`,
    ...sessions ? [`Sessions: the host restarts from SQLite after beats ${fixture.sessionBreaks.join(" and ")}.`] : [],
    ...longContextTokens !== undefined ? [`Long-context window: ${longContextTokens} tokens.`] : [], "",
    "Means weight plays equally. Play SD is the sample SD of play means; judge SD is the pooled within-play sample SD. Only fully judged plays are included.", "",
    "| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...results.flatMap(({ scene, metrics, completePlays }) => Object.entries(metrics).map(([metric, stats]) =>
      `| ${scene} | ${metric}${Object.hasOwn(qualityRubric, metric) || metric === "coherence" ? " (1–5)" : metric === "turnsToAnswer" ? " (turns)" : " (count)"} | ${f(stats.mean)} | ${f(stats.playSd)} | ${f(stats.judgeSd)} | ${completePlays}/${plays} |`)),
    "", "Time to the narrator's first words: from the first player message of a beat to the first DM narration, every beat of every play.", "",
    "| Scene | Beats | p50 (s) | p90 (s) | Mean (s) |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...results.map(({ scene, firstWords: { beats, p50Ms, p90Ms, meanMs } }) =>
      `| ${scene} | ${beats} | ${f(p50Ms && p50Ms / 1000)} | ${f(p90Ms && p90Ms / 1000)} | ${f(meanMs && meanMs / 1000)} |`),
  ].join("\n") + "\n";
  writeFileSync(join(dir, "summary.md"), markdown, { mode: 0o600 });
  console.log(`${dir}/summary.md: ${results.reduce((n, scene) => n + scene.completePlays, 0)}/${plays * scenes.length} complete plays; estimated USD ${spend.estimatedUsd.toFixed(6)}`);
  if (interrupted || stopped) process.exitCode = 1;
}

/** Bytes of the shared lines a long-context arm would replay, to show when a play outgrows its window. */
export function transcriptBytes(transcript: TableResult["transcript"]) {
  return transcript.filter(({ audience }) => !audience)
    .reduce((sum, { speaker, text }) => sum + Buffer.byteLength(JSON.stringify({ speaker, text })) + 1, 0);
}

/** Nearest-rank percentiles of the beats' time to the narrator's first words. */
export function firstWordsLatency(samples: readonly number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p: number) => sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null;
  return {
    beats: sorted.length, p50Ms: rank(0.5), p90Ms: rank(0.9),
    meanMs: sorted.length ? sorted.reduce((sum, ms) => sum + ms, 0) / sorted.length : null,
  };
}
