import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { openaiResponses } from "@astarion/dm-agent/providers";
import { EvalBudget, EvalStop } from "@astarion/dm-agent/request-budget";
import {
  selectTriple, translationFormat, translationPrompt, translationSystem, validateCandidate,
} from "./fireball.js";
import type { Candidate, FireballTriple, Translation } from "./fireball.js";

const usage = `Usage:
  fireball select --raw <FIREBALL filtered/ dir> --out <dir>
  fireball translate --out <dir> --cap-usd <n> [--limit <n>] [--concurrency <n>]   (OPENAI_API_KEY)
  fireball validate --out <dir>`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    raw: { type: "string" }, out: { type: "string" }, "cap-usd": { type: "string" },
    limit: { type: "string" }, concurrency: { type: "string", default: "8" },
  },
});
const [stage] = positionals;
const out = values.out;
if (!out || !["select", "translate", "validate"].includes(stage)) {
  console.error(usage);
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const readJsonl = <T>(path: string): T[] => existsSync(path)
  ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : [];
const tally = (counts: Record<string, number>, key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
const candidatesPath = join(out, "candidates.jsonl");
const translationsPath = join(out, "translations.jsonl");

if (stage === "select") {
  if (!values.raw) throw new Error("--raw is required");
  const skipped: Record<string, number> = {};
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const file of readdirSync(values.raw).filter((name) => name.endsWith(".jsonl")).sort()) {
    readFileSync(join(values.raw, file), "utf8").split("\n").forEach((line, index) => {
      if (!line) return;
      const selected = selectTriple(JSON.parse(line) as FireballTriple, { file: basename(file), line: index });
      if (typeof selected === "string") return tally(skipped, selected);
      if (seen.has(selected.utterance)) return tally(skipped, "duplicate_utterance");
      seen.add(selected.utterance);
      candidates.push(selected);
    });
  }
  writeFileSync(candidatesPath, candidates.map((candidate) => JSON.stringify(candidate)).join("\n") + "\n");
  const actions: Record<string, number> = {};
  for (const { action } of candidates) tally(actions, action.kind === "attack" ? `attack:${action.weapon}` : `skill:${action.skill}`);
  writeFileSync(join(out, "select-report.json"), JSON.stringify({ candidates: candidates.length, skipped, actions }, null, 2) + "\n");
  console.log(JSON.stringify({ candidates: candidates.length, actions }));
}

if (stage === "translate") {
  const key = process.env.OPENAI_API_KEY;
  const cap = Number(values["cap-usd"]);
  if (!key || !(cap > 0)) throw new Error("OPENAI_API_KEY and a positive --cap-usd are required");
  const model = "gpt-6.1-terra";
  const reportPath = join(out, "translate-report.json");
  // The cap covers every resumed run against this output directory, not just this one.
  const priorUsd = existsSync(reportPath) ? (JSON.parse(readFileSync(reportPath, "utf8")) as { spentUsd: number }).spentUsd : 0;
  if (priorUsd >= cap) throw new Error(`Already spent $${priorUsd.toFixed(2)} of the $${cap} cap`);
  const budget = new EvalBudget(cap - priorUsd);
  const translator = openaiResponses(key, model, "low", "default", budget.intercept("player", model), 1024, translationFormat);
  const done = new Set(readJsonl<{ id: string }>(translationsPath).map(({ id }) => id));
  const pending = readJsonl<Candidate>(candidatesPath).filter(({ id }) => !done.has(id))
    .slice(0, values.limit ? Number(values.limit) : undefined);
  let stopped: string | undefined;
  let next = 0;
  const writeReport = () => {
    const { estimatedUsd, unconfirmedUsd, calls } = budget.report();
    const report = { model, capUsd: cap, spentUsd: priorUsd + estimatedUsd + unconfirmedUsd, calls: calls.length,
      translated: readJsonl(translationsPath).length, remaining: pending.length - next, stopped };
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    return report;
  };
  const worker = async () => {
    while (!stopped && next < pending.length) {
      const candidate = pending[next++];
      try {
        const reply = await translator.generate(translationSystem, [{ role: "user", text: translationPrompt(candidate) }], []);
        const translation = JSON.parse(reply.text ?? "") as Translation;
        appendFileSync(translationsPath, JSON.stringify({ id: candidate.id, ...translation }) + "\n");
      } catch (error) {
        if (error instanceof EvalStop) stopped = error.message;
        else console.error(`${candidate.id}: ${error instanceof Error ? error.message : error}`);
      } finally {
        writeReport();
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
  console.log(JSON.stringify(writeReport()));
}

if (stage === "validate") {
  const translations = new Map(readJsonl<Translation & { id: string }>(translationsPath).map((entry) => [entry.id, entry]));
  const dropped: Record<string, number> = {};
  const kept: Record<string, number> = {};
  const lines: string[] = [];
  const shared = (prefix: string, extension: string, data: string) => {
    const name = `${prefix}-${createHash("sha256").update(data).digest("hex").slice(0, 12)}.${extension}`;
    if (!existsSync(join(out, name))) writeFileSync(join(out, name), data);
    return name;
  };
  for (const candidate of readJsonl<Candidate>(candidatesPath)) {
    const translation = translations.get(candidate.id);
    if (!translation) continue;
    const example = await validateCandidate(candidate, translation);
    if (typeof example === "string") {
      tally(dropped, example);
      continue;
    }
    const { system, tools, ...rest } = example;
    tally(kept, example.plan.intents[0].kind);
    lines.push(JSON.stringify({ ...rest, system: shared("system", "md", system),
      tools: shared("tools", "json", JSON.stringify(tools, null, 2)) }));
  }
  writeFileSync(join(out, "plans.jsonl"), lines.join("\n") + (lines.length ? "\n" : ""));
  const report = { accepted: lines.length, kept, dropped };
  writeFileSync(join(out, "validate-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
}
