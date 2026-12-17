import { axes, cr2Study, rubric } from "./eval-review.js";
import type { ReviewResult } from "./eval-review.js";
import type { TableResult } from "./eval-table.js";
import type { EvalBudget } from "@astarion/dm-agent/request-budget";

export type EvalReport = {
  mode: "live" | "fixture";
  seed: number;
  runtime: TableResult["runtime"];
  modelPolicy: Record<string, string>;
  outcome: TableResult["outcome"];
  seats: TableResult["seats"];
  canon: TableResult["canon"];
  timings: TableResult["timings"];
  transcript: TableResult["transcript"];
  review: ReviewResult;
  spend: ReturnType<EvalBudget["report"]>;
};

const usd = (value: number) => `$${value.toFixed(6)}`;
const seconds = (ms: number | null) => ms === null ? "—" : (ms / 1000).toFixed(2);
const cell = (text: string) => text.replace(/[\r\n]+/gu, " ").replaceAll("|", "\\|");

export function markdown(report: EvalReport) {
  const { review, spend } = report;
  const lines = [
    "# Astarion playtest evaluation", "",
    `**${report.mode}** · runtime ${report.runtime} · seed ${report.seed} · ${report.outcome} · ${report.timings.length} completed round(s)`,
    `Seats: ${report.seats.map(({ name, persona }) => `${name} (${persona})`).join(", ")}`,
    `Models: ${Object.entries(report.modelPolicy).map(([role, policy]) => `${role}: ${policy}`).join("; ")}`, "",
    "## Scorecard (1–5)", "",
    "| Category | Score | Evidence |", "| --- | ---: | --- |",
  ];
  for (const key of Object.keys(rubric) as (keyof typeof rubric)[]) {
    const result = review.scores?.[key];
    lines.push(result ? `| ${key} | ${result.score} | ${cell(result.finding)} (${result.refs.join(", ")}) |` : `| ${key} | — | Unscored |`);
  }
  lines.push(review.speed ? `| speed | ${review.speed.score} | p95 processing ${seconds(review.speed.p95ProcessingMs)} s |`
    : "| speed | — | No completed round |");
  lines.push("", "## Crashes, stalls and dead ends", "",
    ...(review.issues.length ? review.issues.map(({ kind, turn, phase, message }) => `- **${kind}**, ${phase} turn ${turn}: ${message}`)
      : ["None detected. A turn limit is not a campaign ending."]), "",
    ...(report.canon ? [`Canon replay checked (${report.canon.events} events).`,
      ...report.canon.contradictions.map((issue) => `- ${issue}`), ""] : []),
    "## Round timings (seconds)", "",
    "First recap is the first published DM response after submission, excluding the next-actor handoff; it is a proxy, not a usefulness judgment.",
    "Table wait includes simulated player generation. These are text timings, not voice latency.", "",
    "| Turn | Table wait | Processing | First recap after submission | Full turn |", "| ---: | ---: | ---: | ---: | ---: |");
  for (const t of report.timings) {
    lines.push(`| ${t.turn} | ${seconds(t.tableWaitMs)} | ${seconds(t.processingMs)} | ${seconds(t.firstRecapMs)} | ${seconds(t.fullTurnMs)} |`);
  }
  lines.push("", "## Spend (not a score)", "",
    `${report.mode === "fixture" ? "Simulated usage estimate" : "Usage-based estimate"}: **${usd(spend.estimatedUsd)}**`
    + ` · cap ${usd(spend.capUsd)} · unconfirmed reservations ${usd(spend.unconfirmedUsd)} · ${spend.calls.length} dispatched calls`, "");
  for (const role of new Set(spend.calls.map((call) => call.role))) {
    const calls = spend.calls.filter((call) => call.role === role);
    lines.push(`- ${role}: ${usd(calls.reduce((sum, call) => sum + (call.estimatedUsd ?? 0), 0))} (${calls.length} calls)`);
  }
  lines.push("", "## How would Critical Role campaign 2 have played this?", "",
    `Technique reference: [CR2 study](${cr2Study}). Counterfactual handling, not reenactment or changes to canon.`, "",
    `${review.comparisons.length}/${review.sceneCount} scenes reviewed. Gap counts: `
      + Object.entries(review.gapsByAxis).map(([axis, count]) => `${axis} ${count}`).join(", ") + ".", "");
  for (const { scene, range, differences } of review.comparisons) {
    lines.push(`### ${scene.id} · ${scene.location} · ${scene.beat} · ${scene.combat ? "combat" : "exploration"} (${range.join("–")})`,
      "", "| Technique | Observed | CR2-style handling | Finding |", "| --- | --- | --- | --- |");
    for (const axis of Object.keys(axes) as (keyof typeof axes)[]) {
      const d = differences[axis];
      lines.push(`| ${axis} | ${cell(d.observed)} | ${cell(d.alternative)} | ${d.gap ? "Gap: " : ""}${cell(d.finding)} (${d.refs.join(", ")}) |`);
    }
    lines.push("");
  }
  lines.push("## Simulated player debriefs", "", ...review.debriefs.map(({ name, text }) => `- **${name}:** ${text}`),
    "", "## Transcript", "");
  for (const line of report.transcript) {
    lines.push(`- **${line.ref}** (turn ${line.turn}, canon ${line.seq}) **${line.speaker}:** ${cell(line.text)}`);
  }
  return lines.join("\n") + "\n";
}
