import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { estimate, rates } from "./sol-speed-cost.mjs";

const directories = process.argv.slice(2);
assert.ok(directories.length, "Usage: node sim/sol-speed-summary.mjs <output-directory>...");
const fixture = JSON.parse(await readFile(new URL("sol-speed-fixture.json", import.meta.url), "utf8"));
const sum = (items) => items.reduce((a, b) => a + b, 0);
function quantile(values, q) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1] ?? 0;
}
const pair = (values, scale = 1000, digits = 2) =>
  [.50, .95].map((q) => (quantile(values, q) / scale).toFixed(digits)).join(" / ");
const money = (value, digits = 2) => "$" + value.toFixed(digits);
const results = (await Promise.all(directories.map(async (directory) =>
  Promise.all((await readdir(directory)).filter((name) => name.endsWith(".json")).map(async (name) =>
    JSON.parse(await readFile(join(directory, name), "utf8"))))))).flat().sort((a, b) => a.id.localeCompare(b.id));
function costOf(result, call) {
  if (!call.usage) return 0;
  if (call.stage === "narrator") return estimate(rates("terra", call.tier), call.usage);
  return result.provider === "router" ? call.cost : estimate(rates(result.version, call.tier ?? result.tier), call.usage);
}

console.log("| Brain | Turns | Total s | Brain s | Terra s | Canon ms | Other ms | Brain calls | Moves | Rejects | USD/turn | 3h text / with voice | Brain list rate × |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
const detail = [];
for (const result of results) {
  const { id, turns, events, failure, inputs, tier, version, replayOk, integrity } = result;
  const calls = turns.flatMap(({ calls }) => calls);
  const spend = sum(calls.map((call) => costOf(result, call)));
  if (!turns.length) {
    detail.push(`- ${id}: no turns (${failure ?? "unknown cause"}); ${money(spend, 4)}.`);
    continue;
  }
  const brain = ({ calls }) => calls.filter(({ stage }) => stage !== "narrator");
  const narrator = ({ calls }) => calls.filter(({ stage }) => stage === "narrator");
  const time = (calls) => sum(calls.map(({ ms }) => ms ?? 0));
  const tools = turns.flatMap(({ audit }) => audit.filter(({ event }) => event === "tool"));
  const outcomes = events.filter(({ type }) => type === "rule_resolved").map(({ payload }) => payload.outcome);
  const moveResults = fixture.players.map(({ name, movePattern }) => {
    const actorId = inputs[name];
    const sent = turns.some(({ actions }) => actions.some(({ actorId: id, kind }) => id === actorId && kind === "improvise"));
    const candidates = outcomes.filter((outcome) => outcome.kind === "acted" && outcome.improvised
      && outcome.actor?.sheet.id === actorId && outcome.target?.sheet.id === "queen");
    const matching = candidates.filter(({ preset }) => new RegExp(movePattern, "iu").test(`${preset.id} ${preset.name}`));
    const accepted = matching.find((outcome) => (outcome.check || outcome.attack) && outcome.success
      && outcome.effects.some(({ stat, op, value, targetId }) => stat === "condition" && op === "set" && targetId === "queen"
        && ["derribado", "aturdido"].includes(value))
      && !outcome.effects.some(({ stat, before, after }) => stat === "hp" && after < before));
    return { name, sent, accepted, candidates };
  });
  const passed = moveResults.filter(({ accepted }) => accepted).length;
  const tierFactor = tier === "ultrafast" ? (version === "6.1" ? 6 : 3) : tier === "priority" ? 2 : 1;
  const text3h = (spend / turns.length) * 180;
  const brainTimes = turns.map((turn) => time(brain(turn)));
  const narratorTimes = turns.map((turn) => time(narrator(turn)));
  const other = turns.map((turn, i) => turn.ms - brainTimes[i] - narratorTimes[i] - turn.canonMs);
  console.log((failure ? [
    "", `${id} (failed)`, turns.length, "—", "—", "—", "—", "—", "—", "—", "—", "—", "—", `${tierFactor}×`, "",
  ] : [
    "", id, turns.length, pair(turns.map(({ ms }) => ms)), pair(brainTimes),
    pair(narratorTimes), pair(turns.map(({ canonMs }) => canonMs), 1, 1), pair(other, 1, 1),
    pair(turns.map((turn) => brain(turn).length), 1, 0),
    `${passed}/3`, `${tools.filter(({ ok }) => !ok).length}/${tools.length}`, money(spend / turns.length, 4),
    `${money(text3h)} / ${money(text3h + 3.33)}`, `${tierFactor}×`, "",
  ]).join(" | "));
  const moves = moveResults.map(({ name, sent, accepted, candidates }) => {
    if (!sent) return `${name}: not reached`;
    if (!accepted) return `${name}: no qualifying effect${candidates.length ? ` (${candidates.map(({ preset, success, effects }) =>
      `${preset.name} ${success} ${effects.map(({ stat, value }) => `${stat}:${value}`).join("+")}`).join(", ")})` : ""}`;
    return `${name}: ${accepted.preset.name} (${accepted.check ? "check" : "attack roll"}; ${accepted.effects.map(({ stat, value }) => `${stat}:${value}`).join(", ")})`;
  }).join("; ");
  const routing = Object.entries(Object.groupBy(calls.filter(({ stage, http }) => stage !== "narrator" && http === 200),
    ({ provider, tier }) => `${provider}/${tier}`)).map(([name, calls]) => `${name} ×${calls.length}`).join(", ");
  const errors = [...new Set(calls.flatMap(({ error, http }) => error ? [`${http ?? "local"} ${error}`] : []))].join("; ");
  const plannedRolls = turns.flatMap(({ actions }) => actions.filter(({ kind }) => kind === "roll")
    .map(({ text }) => text.split(" ").slice(1).map(Number)));
  const answered = events.filter(({ type, payload }) => type === "roll_answered" && payload.by === "player")
    .map(({ payload }) => payload.answer.faces);
  const rollMatches = JSON.stringify(plannedRolls) === JSON.stringify(answered);
  const callBreakdown = ["brain", "intent", "narrator"].map((stage) => {
    const stageCalls = calls.filter((call) => call.stage === stage && call.http === 200);
    return `${stage} ${stageCalls.length} (${pair(stageCalls.map(({ ms }) => ms))} s/call)`;
  }).join("; ");
  const brainCost = sum(calls.filter(({ stage }) => stage !== "narrator").map((call) => costOf(result, call)));
  detail.push(`- **${id}:** ${moves}. Calls: ${callBreakdown}. Routing: ${routing || "unverified"}. Rolls: ${answered.length}/${plannedRolls.length}${rollMatches ? " matched" : " mismatch"}. SQLite: ${integrity}, replay ${replayOk ? "ok" : "not verified"}. Text spend ${money(spend, 4)} (brain ${money(brainCost, 4)}).${failure ? ` Failure: ${failure}.` : ""}${errors ? ` API errors: ${errors}.` : ""}`);
}
const total = sum(results.flatMap((result) => result.turns.flatMap(({ calls }) => calls.map((call) => costOf(result, call)))));
console.log(`\nEstimated matrix spend: ${money(total, 4)}.\n\n${detail.join("\n")}`);
