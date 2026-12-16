import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openai } from "@astarion/dm-agent/providers";
import { EvalBudget, EvalStop } from "../src/eval-budget.js";
import { fixtureModels } from "../src/eval-fixture.js";
import { markdown } from "../src/eval-report.js";
import { reviewTable, speedScore } from "../src/eval-review.js";
import { playTable } from "../src/eval-table.js";

const terra = "gpt-6.1-terra";
const request = JSON.stringify({ model: terra, max_completion_tokens: 4096 });

test("budget reserves before dispatch, includes concurrent work, and settles cached usage", async () => {
  const budget = new EvalBudget(0.04);
  const intercept = budget.intercept("player", terra);
  let sent = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const first = intercept(request, async () => {
    sent++;
    await pending;
    return { usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20 } } };
  });
  await assert.rejects(intercept(request, async () => { sent++; }), { kind: "spend_cap" });
  release();
  await first;
  assert.equal(sent, 1);
  assert.equal(budget.report().estimatedUsd, 0.000131);
  assert.equal(budget.report().unconfirmedUsd, 0);
  await assert.rejects(intercept(request, async () => { sent++; }), { kind: "spend_cap" });
  assert.equal(sent, 1);
});

test("failed usage and aborted requests retain a reservation and expose the failure", async () => {
  const missing = new EvalBudget(1);
  await assert.rejects(missing.intercept("judge", terra)(request, async () => ({})), { kind: "exception" });
  assert.ok(missing.report().unconfirmedUsd > 0);
  const stalled = new EvalBudget(1);
  const controller = new AbortController();
  stalled.signal = controller.signal;
  await assert.rejects(stalled.intercept("narrator", terra)(request, async (signal) => {
    assert.equal(signal, controller.signal);
    controller.abort();
    signal?.throwIfAborted();
  }), { kind: "stall" });
  assert.ok(stalled.report().unconfirmedUsd > 0);
});

test("the Sol intent check and Terra narration reach the same ledger through official providers", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/responses")
    ? Response.json({
      output: [{ type: "message", content: [{ type: "output_text", text: "SI" }] }],
      usage: { input_tokens: 100, output_tokens: 10 },
    })
    : Response.json({
      choices: [{ message: { content: "Se oye un crujido." } }], usage: { prompt_tokens: 100, completion_tokens: 10 },
    }));
  const budget = new EvalBudget(1);
  const sol = "gpt-6.2-sol";
  const brain = openai("fixture", sol, "medium", budget.intercept("brain", sol));
  const narrator = openai("fixture", terra, "medium", budget.intercept("narrator", terra));
  const target = { id: "north", name: "North", x: 0, y: 1 };
  assert.equal(await brain.verifyTravelIntent?.({
    from: { ...target, id: "start" }, to: target, partySize: 2, declarations: ["Vamos al norte."],
  }), true);
  await narrator.generate("Fixture", [{ role: "user", text: "Narrá." }], []);
  assert.deepEqual(budget.report().calls.map(({ role }) => role), ["brain", "narrator"]);
  const [a, b] = fetch.mock.calls;
  assert.equal(a.arguments[0], "https://api.openai.com/v1/responses");
  assert.equal(b.arguments[0], "https://api.openai.com/v1/chat/completions");
});

function options(t: { after: (cleanup: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let tick = 0;
  return { path: join(dir, "game.sqlite"), seed: 42, turns: 1, personas: ["cautious", "social", "beginner"] as const,
    timeoutMs: 1000, now: () => tick++ };
}

test("offline fixtures play a real round, segment the transcript at the canon move and produce both reviews", async (t) => {
  const config = options(t);
  const models = fixtureModels();
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...config, personas: [...config.personas] });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.deepEqual(table.canon?.contradictions, []);
  assert.equal(table.transcript.filter(({ kind }) => kind === "player").length, 3);
  const review = await reviewTable(table, models.judge, models.player, budget, 1000);
  assert.deepEqual(review.issues, []);
  assert.deepEqual(review.comparisons.map(({ scene, range }) => [scene.location, ...range]),
    [["crossroads", "L1", "L4"], ["southern_dungeon", "L5", "L5"]]);
  assert.equal(review.gapsByAxis.spotlight, 2);
  assert.equal(review.scores?.legality.score, 4);
  const report = markdown({
    ...table, mode: "fixture", seed: 42, modelPolicy: { all: "fixture" }, review, spend: budget.report(),
  });
  assert.match(report, /2\/2 scenes reviewed/);
  assert.match(report, /Fixture score; not a live judgment/);
  assert.match(report, /Simulated usage estimate: \*\*\$0\.000000/);
  assert.equal(speedScore([{ ...table.timings[0], processingMs: 12_001 }])?.score, 2);
  const invalid = await reviewTable(table, { async generate() { return { text: "not JSON" }; } }, models.player, budget, 1000);
  assert.equal(invalid.scores, null);
  assert.equal(invalid.issues[0]?.phase, "review");
});

test("the evaluation transcript shows the public dice result once, between the action and recap", async (t) => {
  let check = false;
  const models = fixtureModels();
  models.player.generate = async () => ({ text: "Busco huellas en el camino." });
  models.dm = { async generate(_system, messages, tools) {
    if (messages.length === 1 && tools.length) {
      if (check) return { text: "[[hero_1]] y [[hero_2]] miran hacia los árboles." };
      check = true;
      return { calls: [{ id: "check", name: "request_check", args: { playerId: "hero_1", stat: "PER", dc: 12, reason: "huellas" } }] };
    }
    return { text: "[[hero_1]] y [[hero_2]] observan el camino." };
  } };
  const config = options(t);
  const table = await playTable(models, new EvalBudget(1), { ...config, turns: 2, personas: ["cautious", "social"] });
  assert.deepEqual(table.issues, []);
  assert.deepEqual(table.transcript.filter(({ turn }) => turn === 1).map(({ kind }) => kind),
    ["dm", "player", "player", "roll", "dm"]);
  assert.deepEqual(table.transcript.filter(({ kind }) => kind === "roll"), [{
    ref: "L4", seq: 10, turn: 1, kind: "roll", speaker: "Dados", text: "Kael · Prueba de PER: 1d20: 8 = 8 vs CD 12 → fallo",
  }]);
});

test("a hosted turn error is reported without counting the round or scoring its speed", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const models = fixtureModels();
  models.dm = { async generate() { throw new Error("Fixture host failure"); } };
  const config = options(t);
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...config, personas: [...config.personas] });
  assert.equal(table.outcome, "interrupted");
  assert.deepEqual(table.issues, [{
    kind: "exception", turn: 1, phase: "play", message: "Hosted game reported a turn error",
  }]);
  assert.match(table.transcript.at(-1)?.text ?? "", /^No se pudo completar el turno/u);
  assert.deepEqual(table.timings, []);
  const review = await reviewTable(table, models.judge, models.player, budget, 1000);
  assert.equal(review.speed, null);
  assert.match(markdown({ ...table, mode: "fixture", seed: 42, modelPolicy: {}, review, spend: budget.report() }),
    /0 completed round\(s\)/u);
});

for (const kind of ["dead_end", "exception"] as const) {
  test(`a player ${kind} leaves a reportable partial transcript`, async (t) => {
    const models = fixtureModels();
    models.player.generate = async () => {
      if (kind === "exception") throw new EvalStop(kind, "fixture error");
      return { text: "" };
    };
    const config = options(t);
    const table = await playTable(models, new EvalBudget(1), { ...config, personas: [...config.personas] });
    assert.equal(table.outcome, "interrupted");
    assert.equal(table.issues[0]?.kind, kind);
    assert.equal(table.transcript.length, 1);
  });
}
