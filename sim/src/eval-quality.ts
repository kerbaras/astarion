import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createChromaContextSystem } from "@astarion/dm-agent/chroma-context";
import { loadExternalKit } from "@astarion/dm-agent/kit";
import { openai, openaiResponses } from "@astarion/dm-agent/providers";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { judgeQuality, qualityEvidence, qualityFormat, qualityRubric, summarizeQuality } from "./eval-judge.js";
import { qualityScenes } from "./eval-scenes.js";
import { evalIssue, playTable } from "./eval-table.js";

const brain = "gpt-6.2-sol";
const terra = "gpt-6.1-terra";
const budgetMaximum = 100;

export async function runQuality(
  dir: string, options: {
    arm: string; contextArm: "default" | "chroma"; kit: string; plays: number; judges: number; capUsd: number; timeoutMs: number;
  },
) {
  const { arm, contextArm, kit, plays, judges, capUsd, timeoutMs } = options;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(arm)
    || !Number.isSafeInteger(plays) || plays < 2 || plays > 20
    || !Number.isSafeInteger(judges) || judges < 2 || judges > 10
    || !(capUsd > 0 && capUsd <= budgetMaximum)) {
    throw new Error("Quality eval requires a valid arm, 2–20 plays, 2–10 judges, and a cap in (0, 100].");
  }
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  const kitCampaign = loadExternalKit(kit, "--kit / ASTARION_KIT_PATH");
  for (const scene of qualityScenes) {
    if (!kitCampaign.kit.topologies.some(({ id }) => id === scene.topologyId)) {
      throw new Error(`External kit does not support fixture ${scene.id}`);
    }
  }
  const kitSha256 = createHash("sha256").update(readFileSync(kit)).digest("hex");
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  mkdirSync(dir, { mode: 0o700 });
  const budget = new EvalBudget(capUsd);
  let contextFallbackWarnings = 0;
  const contextSystem = contextArm === "chroma" ? createChromaContextSystem({
    onError() {
      contextFallbackWarnings++;
      console.warn("Chroma memory unavailable; using default DM context.");
    },
  }) : undefined;
  const models = {
    dm: {
      ...openai(key, brain, "medium", budget.intercept("brain", brain)),
      narrator: openai(key, terra, "medium", budget.intercept("narrator", terra)),
    },
    player: openai(key, terra, "medium", budget.intercept("player", terra)),
  };
  const judge = openaiResponses(key, terra, "medium", "default", budget.intercept("judge", terra), 8192, qualityFormat, timeoutMs);
  const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  const results = [];
  let interrupted = false;
  let stopped = false;
  for (const scene of qualityScenes) {
    const runs = [];
    for (let play = 1; play <= plays && !stopped; play++) {
      const runDir = join(dir, `${scene.id}-${play}`);
      mkdirSync(runDir, { mode: 0o700 });
      const table = await playTable(models, budget, {
        ...scene, path: join(runDir, "game.sqlite"), timeoutMs, kitCampaign, http: true, contextSystem,
      });
      const reviews: Awaited<ReturnType<typeof judgeQuality>>[] = [];
      const issues = [...table.issues];
      if (table.outcome !== "interrupted") {
        try {
          const evidence = qualityEvidence(table);
          budget.signal = AbortSignal.timeout(timeoutMs);
          const samples = await Promise.allSettled(Array.from({ length: judges }, () => judgeQuality(judge, evidence)));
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
        processingMs: table.timings.reduce((sum, { processingMs }) => sum + processingMs, 0) / (table.timings.length || 1),
        reviews: reviews.length, judgeModels: [...new Set(reviews.map(({ model }) => model).filter(Boolean))],
        issues: issues.map(({ kind, phase }) => ({ kind, phase })),
        judgments: reviews.map(({ judgment }) => judgment),
      });
      process.stdout.write(`${scene.id} play ${play}: ${table.outcome}, ${reviews.length}/${judges} judgments, ${issues.length} issue(s)\n`);
    }
    const complete = runs.filter(({ reviews }) => reviews === judges);
    results.push({
      scene: scene.id, provenance: scene.provenance, seed: scene.seed, targetTurns: scene.turns,
      completePlays: complete.length,
      runs: runs.map(({ judgments: _judgments, ...run }) => run),
      metrics: summarizeQuality(complete.map(({ judgments }) => judgments)),
    });
  }
  const spend = budget.report();
  const modelPolicy = { brain, narrator: terra, player: terra, judge: terra,
    reasoning: "medium", provider: "OpenAI direct, default tier", judgeSampling: "Reasoning API defaults; no temperature or seed control" };
  const summary = {
    arm, contextArm, contextFallbackWarnings, revision, kitSha256, plays, judges, modelPolicy,
    rubricVersion: qualityFormat.name, results, spend,
  };
  save(join(dir, "summary.json"), summary);
  const f = (n: number | null) => n === null ? "—" : n.toFixed(2);
  const markdown = [
    `# DM quality: ${arm}`, "",
    `Source revision: \`${revision}\` · Kit SHA-256: \`${kitSha256}\``,
    `Context: ${contextArm} (${contextFallbackWarnings} fallback warning(s)).`,
    `Budget: $ ${spend.estimatedUsd.toFixed(6)} estimated, $ ${spend.unconfirmedUsd.toFixed(6)} unconfirmed reserved, $ ${capUsd} cap.`,
    `Requested: ${plays} plays per scene × ${judges} judgments per play.`, "",
    "Means weight plays equally. Play SD is the sample SD of play means; judge SD is the pooled within-play sample SD. Only fully judged plays are included.", "",
    "| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...results.flatMap(({ scene, metrics, completePlays }) => Object.entries(metrics).map(([metric, stats]) =>
      `| ${scene} | ${metric}${Object.hasOwn(qualityRubric, metric) ? " (1–5)" : " (count)"} | ${f(stats.mean)} | ${f(stats.playSd)} | ${f(stats.judgeSd)} | ${completePlays}/${plays} |`)),
  ].join("\n") + "\n";
  writeFileSync(join(dir, "summary.md"), markdown, { mode: 0o600 });
  console.log(`${dir}/summary.md: ${results.reduce((n, scene) => n + scene.completePlays, 0)}/${plays * qualityScenes.length} complete plays; estimated USD ${spend.estimatedUsd.toFixed(6)}`);
  if (interrupted || stopped) process.exitCode = 1;
}
