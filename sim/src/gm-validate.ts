import { DatabaseSync } from "node:sqlite";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { DmModel, Message } from "@astarion/dm-agent";
import { loadExternalKit } from "@astarion/dm-agent/kit";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { longCampaign } from "./eval-long-scene.js";
import { playTable } from "./eval-table.js";
import { readTranscript } from "./gm-table.js";
import type { GmLine } from "./gm-table.js";

/**
 * Replays a GM-table transcript through the real hosted game with derived plans standing in for the Brain:
 * each turn's player lines are submitted as written, the planner receives that turn's derived plan, and the
 * validator, critiques and executor decide whether it holds. No model is called. The replayed game is kept as
 * `save.sqlite` with the accepted plans as `drafts.jsonl`, ready for `pnpm sim:brain prompts|check|judge`.
 */

type DerivedPlan = { turn: number; plan: unknown };

type Rejection = { turn: number; feedback: string };

/** The player lines the planner is asked to plan, from the beat request (not the table memory, which repeats earlier turns). */
function requestInputs(messages: readonly Message[]): string[] {
  for (const message of messages) {
    if (message.role !== "user") continue;
    try {
      const request = JSON.parse(message.text) as { inputs?: { text: string }[] };
      if (Array.isArray(request.inputs)) return request.inputs.map(({ text }) => text);
    } catch {
      continue;
    }
  }
  return [];
}

function brainFromPlans(plans: Map<number, unknown>, inputs: Map<number, string[]>, rejections: Rejection[]): DmModel {
  let current = 0;
  const unavailable = async () => ({ text: "" });
  return {
    async generate(_system: string, messages: readonly Message[], tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "" };
      const asked = requestInputs(messages);
      const turn = [...inputs.keys()].filter((turn) => turn >= current)
        .find((turn) => inputs.get(turn)!.every((text) => asked.includes(text)));
      if (turn === undefined || !plans.has(turn)) return { text: "" };
      current = turn;
      const last = messages.at(-1);
      if (last?.role === "user" && /TurnPlan/u.test(last.text)) rejections.push({ turn, feedback: last.text.slice(0, 2000) });
      return { calls: [{ id: `derived-${turn}`, name: "submit_turn_plan", args: plans.get(turn) }] };
    },
    narrator: { generate: unavailable },
  };
}

async function main() {
  const [dir, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: { plans: { type: "string" }, out: { type: "string" }, label: { type: "string" } } });
  if (!dir || !values.plans) throw new Error("Usage: pnpm sim:gm-validate <gm dir> --plans <plans.jsonl> [--label <name>] [--out <report.json>]");
  const game = JSON.parse(readFileSync(join(dir, "game.json"), "utf8"));
  const lines = readTranscript(dir);
  const inputs = new Map<number, string[]>();
  for (const line of lines) if (line.kind === "player") inputs.set(line.turn, [...inputs.get(line.turn) ?? [], line.text]);
  const derived: DerivedPlan[] = readFileSync(values.plans, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  // Derived plans name heroes by seat id (kael, sora, ...); the hosted game seats them as hero_1, hero_2, ...
  const heroIds: [string, string][] = game.seats.map(({ id }: { id: string }, i: number) => [`"${id}"`, `"hero_${i + 1}"`]);
  const plans = new Map(derived.map(({ turn, plan }) =>
    [turn, JSON.parse(heroIds.reduce((json, [seat, hero]) => json.replaceAll(seat, hero), JSON.stringify(plan)))]));
  const rejections: Rejection[] = [];
  const turns = Math.max(0, ...[...plans.keys()].filter((turn) => inputs.has(turn)));
  const scripted = Array.from({ length: turns }, (_, i) => game.seats.map(({ id }: { id: string }) =>
    lines.find((line): line is Extract<GmLine, { kind: "player" }> => line.kind === "player" && line.turn === i + 1 && line.seat === id)
      ?.text ?? "Paso."));
  const path = join(dir, "save.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  const refuse: DmModel = { generate: () => Promise.reject(new Error("Players are scripted from the GM transcript")) };
  const kitCampaign = game.kit.path ? loadExternalKit(game.kit.path, "kit") : longCampaign;
  if (kitCampaign.schemaVersion !== 2) throw new Error("The GM table needs a runtime 2 kit");
  const table = await playTable({ dm: brainFromPlans(plans, inputs, rejections), player: refuse }, new EvalBudget(0.000001), {
    path, seed: game.seed, turns, personas: game.seats.map(({ persona }: { persona: string }) => persona),
    timeoutMs: 120_000, kitCampaign, topologyId: game.topologyId, scripted,
  });
  const db = new DatabaseSync(path, { readOnly: true });
  const journals = db.prepare("SELECT turn, journal FROM turn_journal ORDER BY turn").all()
    .map(({ journal }) => JSON.parse(String(journal)));
  db.close();
  const report = derived.map(({ turn }) => {
    const journal = journals.find((entry) => entry.turn === turn);
    const results = (journal?.planResults ?? []) as { kind: string; status: string; rejection?: { code: string } }[];
    const draft = plans.get(turn) as { intents?: unknown[]; replyAnswers?: unknown[]; dispositions?: unknown[]; declarations?: unknown[] } | undefined;
    const empty = !(draft?.intents?.length || draft?.replyAnswers?.length || draft?.dispositions?.length || draft?.declarations?.length);
    // The stub resubmits the same draft, so any planner feedback means it failed and the plan was repaired or held.
    const repaired = rejections.some((rejection) => rejection.turn === turn);
    const accepted = Boolean(journal?.plan) && !empty && !repaired && !journal?.plannerFallback && !journal?.plan?.clarification;
    return { turn, accepted, empty, repaired, fallback: Boolean(journal?.plannerFallback), held: Boolean(journal?.plan?.clarification),
      results: results.map(({ kind, status, rejection }) => ({ kind, status, ...(rejection && { code: rejection.code }) })) };
  });
  const out = values.out ?? join(dir, "validate-report.json");
  writeFileSync(out, JSON.stringify({ outcome: table.outcome, issues: table.issues, turns: report, rejections }, null, 2) + "\n");
  const label = values.label ?? game.scenario;
  writeFileSync(join(dir, "drafts.jsonl"), report.filter(({ accepted }) => accepted)
    .map(({ turn }) => JSON.stringify({ promptId: `${label}:t${turn}`, draft: plans.get(turn), meta: { source: game.source, kit: game.kit.id } }) + "\n").join(""));
  console.log(`${report.filter(({ accepted }) => accepted).length}/${report.length} derived plans accepted; ${table.outcome}; report ${out}`);
  for (const issue of table.issues) console.log(`  issue turn ${issue.turn}: ${issue.message}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
