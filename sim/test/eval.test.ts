import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openai, openaiCompatible } from "@astarion/brain/providers";
import { parseAdventurePackage } from "@astarion/package-schema";
import { EvalBudget, EvalStop } from "@astarion/brain/request-budget";
import { fixtureModels } from "../src/eval-fixture.js";
import { markdown } from "../src/eval-report.js";
import { reviewTable, segmentScenes, speedScore } from "../src/eval-review.js";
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

test("a self-hosted model gets its output limit in the field Ollama reads", async (t) => {
  let url: string | undefined;
  let body: Record<string, unknown> = {};
  const server = createServer((request, response) => {
    url = request.url;
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      body = JSON.parse(text);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        choices: [{ message: { content: "Se oye un crujido." } }], usage: { prompt_tokens: 100, completion_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  await openaiCompatible(`http://127.0.0.1:${port}/v1/`, "gpt-oss:20b", "medium").generate("system", [], []);
  assert.equal(url, "/v1/chat/completions");
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.max_completion_tokens, undefined);
});

test("a self-hosted model costs nothing but records usage and still stops at the table deadline", async () => {
  const budget = new EvalBudget(0.000001);
  const local = budget.local("brain", "gpt-oss:20b");
  const body = JSON.stringify({ model: "gpt-oss:20b" });
  await local(body, async () => ({ usage: { prompt_tokens: 100, completion_tokens: 10 } }));
  await local(body, async () => ({ tokens_evaluated: 120, tokens_predicted: 30, timings: { cache_n: 80 } }));
  assert.deepEqual(budget.report().calls.map((call) => [call.estimatedUsd, call.usage]),
    [[0, { input: 100, output: 10, cached: 0 }], [0, { input: 120, output: 30, cached: 80 }]]);
  await assert.rejects(local(JSON.stringify({ model: "qwen3.5:9b" }), async () => ({})), { kind: "exception" });
  const stalled = new EvalBudget(1);
  const controller = new AbortController();
  stalled.signal = controller.signal;
  await assert.rejects(stalled.local("narrator", "gemma4:12b")(body.replace("gpt-oss:20b", "gemma4:12b"), async (signal) => {
    controller.abort();
    signal?.throwIfAborted();
  }), { kind: "stall" });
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

test("the default evaluation uses the hosted kit and segments review at a real scene travel", async (t) => {
  const config = options(t);
  const models = fixtureModels(2);
  const player = t.mock.method(models.player, "generate");
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...config, seed: 43, personas: [...config.personas] });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.equal(table.runtime, 2);
  assert.deepEqual(table.canon?.contradictions, []);
  assert.equal(table.events.find((event) => event.type === "world_generated")?.payload.topology.id, "compuerta_seca");
  const travel = table.events.find((event) => event.type === "scene_traveled");
  assert.equal(travel?.payload.routeId, "bajar_al_umbral");
  const message = player.mock.calls[0].arguments[1][0];
  assert.ok(message.role === "user");
  assert.doesNotMatch(message.text, /Bóveda de Raíces/u);
  assert.deepEqual(JSON.parse(message.text).visible.scene, {
    name: "Encrucijada", frame: table.events.find((event) => event.type === "world_generated")?.payload.topology.scenes[0].sensoryFrame,
    clues: [],
  });
  const review = await reviewTable(table, models.judge, models.player, budget, 1000);
  assert.deepEqual(review.issues, []);
  assert.deepEqual(review.comparisons.map(({ scene, range }) => [scene.location, ...range]),
    [["crossroads", "L1", "L4"], ["boveda_de_raices", "L5", "L5"]]);
});

test("eval seeds select different hosted worlds and repeat the same world on replay", async (t) => {
  const config = options(t);
  const run = async (seed: number, game: string) => {
    const table = await playTable(fixtureModels(2), new EvalBudget(1), {
      ...config, path: join(dirname(config.path), game), seed, turns: 0, personas: [...config.personas],
    });
    assert.deepEqual(table.issues, []);
    const generated = table.events.find((event) => event.type === "world_generated");
    assert.ok(generated);
    return generated;
  };
  const dry = await run(43, "dry.sqlite");
  const flooded = await run(42, "flooded.sqlite");
  assert.equal(dry.payload.topology.id, "compuerta_seca");
  assert.equal(flooded.payload.topology.id, "compuerta_inundada");
  assert.deepEqual(await run(43, "repeat.sqlite"), dry);
});

test("playTable pins the supplied kit instead of the bundled demo", async (t) => {
  const config = options(t);
  const source = new URL("../../../campaigns/canon-demo/kit.json", import.meta.url);
  const kitCampaign = parseAdventurePackage({ ...JSON.parse(readFileSync(source, "utf8")), id: "external_eval" });
  assert.equal(kitCampaign.schemaVersion, 2);
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    ...config, turns: 0, personas: [...config.personas], kitCampaign,
  });
  assert.deepEqual(table.issues, []);
  const header = table.events[0];
  assert.equal(header?.type === "run_started" && header.payload.campaignId, kitCampaign.id);
});

test("the runtime 2 canon report counts the hosted fallback after three rejected drafts", async (t) => {
  const config = options(t);
  const models = fixtureModels(2);
  let drafts = 0;
  models.dm.narrator = { async generate(_system, [message]) {
    if (message.role === "user" && "previous" in JSON.parse(message.text)) {
      return { text: "El grupo quiso bajar junto al umbral." };
    }
    drafts++;
    return { text: "{}" };
  } };
  const table = await playTable(models, new EvalBudget(1), { ...config, seed: 43, personas: [...config.personas] });
  assert.deepEqual(table.issues, []);
  assert.equal(drafts, 3);
  assert.match(table.transcript.at(-1)?.text ?? "", /El grupo llega a Bóveda de Raíces/);
  assert.deepEqual(table.canon?.contradictions, ["1 fallbacks del guard de narración"]);
});

test("the party retreat recap and subsequent exploration leave the combat segment", async (t) => {
  const models = fixtureModels(2);
  let attacked = false;
  models.player.generate = async () => ({ text: "Ataco a Mireya o, si estamos peleando, huyo por el sendero." });
  models.dm.generate = async (_system, [message]) => {
    assert.equal(message.role, "user");
    const { inputs, combat } = JSON.parse(message.text) as { inputs: { seat: string; text: string }[]; combat: { active: boolean } };
    const [{ seat: actor, text: span }] = inputs;
    const intents = combat.active ? [{ id: "flee", kind: "flee", actor, span, exitId: "bajar_al_umbral" }]
      : attacked ? [] : [{ id: "attack", kind: "attack", actor, span, targetId: "vigia" }];
    attacked = true;
    const dispositions = inputs.flatMap(({ text }, input) => input === 0 && intents.length ? [] : [
      { input, span: text, status: "acknowledged", reason: "La declaración queda registrada sin otra maniobra." },
    ]);
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, dispositions } }] };
  };
  const table = await playTable(models, new EvalBudget(1), {
    ...options(t), seed: 43, turns: 4, personas: ["cautious", "social"], timeoutMs: 5000,
  });
  assert.deepEqual(table.issues, []);
  assert.ok(table.events.some(({ type }) => type === "combat_fled"));
  assert.ok(!table.events.some(({ type }) => type === "combat_ended"));
  const scenes = segmentScenes(table.transcript, table.events);
  assert.deepEqual(scenes.map(({ location, combat }) => [location, combat]),
    [["crossroads", false], ["crossroads", true], ["boveda_de_raices", false]]);
  assert.match(scenes[1].lines.map(({ text }) => text).join(" "), /Sora logra escapar hacia Bóveda de Raíces/);
  assert.match(scenes[2].lines[0].text, /Kael logra escapar hacia Bóveda de Raíces/);
  assert.ok(scenes[2].lines.some(({ kind }) => kind === "player"));
});

test("scene and scorecard judges receive the NPC offer committed during a negotiation", async (t) => {
  const models = fixtureModels(2);
  models.player.generate = async () => ({ text: "¿Qué pedís para dejarnos pasar, Mireya?" });
  models.dm.generate = async (_system, [message]) => {
    assert.equal(message.role, "user");
    const { inputs: [{ seat: actor, text: span }] } = JSON.parse(message.text);
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{
      id: "offer", kind: "talk", actor, span, npcId: "vigia", dialogueKind: "offer", offerId: "promesa_rastreador",
    }] } }] };
  };
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...options(t), seed: 43, personas: ["cautious", "social"] });
  assert.deepEqual(table.issues, []);
  const offer = table.events.find((event) => event.type === "npc_utterance");
  assert.ok(offer);
  assert.deepEqual(offer.payload.response, { kind: "offer", offerId: "promesa_rastreador" });
  const judge = t.mock.method(models.judge, "generate");
  const review = await reviewTable(table, models.judge, models.player, budget, 1000);
  assert.deepEqual(review.issues, []);
  assert.equal(judge.mock.calls.length, 2);
  for (const { arguments: [, [message]] } of judge.mock.calls) {
    assert.ok(message.role === "user");
    const { canon } = JSON.parse(message.text);
    assert.deepEqual(canon.find(({ type }: { type: string }) => type === "npc_utterance"),
      { seq: offer.seq, type: offer.type, payload: offer.payload });
  }
});

test("sim:eval reports runtime 2 by default and accepts --runtime 1", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-eval-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../src/eval.js", import.meta.url));
  for (const [runtime, args] of [[2, []], [1, ["--runtime", "1"]]] as const) {
    const out = join(dir, String(runtime));
    execFileSync(process.execPath, [cli, "--out-dir", out, ...args], { stdio: "pipe" });
    const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
    assert.equal(report.runtime, runtime);
    assert.equal(report.review.sceneCount, 2);
    assert.deepEqual(report.canon.contradictions, []);
  }
  assert.throws(() => execFileSync(process.execPath, [cli, "--out-dir", join(dir, "invalid"), "--runtime", "3"],
    { stdio: "pipe" }), /Usage: pnpm sim:eval/);
  const quality = ["--quality", "--live", "--long-horizon", "--timeout-ms", "3600000"];
  assert.throws(() => execFileSync(process.execPath, [cli, "--out-dir", join(dir, "hosted"), ...quality], { stdio: "pipe" }),
    /Usage: pnpm sim:eval --quality/);
  assert.throws(() => execFileSync(process.execPath, [cli, "--out-dir", join(dir, "local"), ...quality, "--local-brain", "qwen3"],
    { stdio: "pipe", env: { ...process.env, OPENAI_API_KEY: "" } }), (error: { stderr: Buffer }) =>
    !/Usage:/.test(String(error.stderr)));
  const missingKit = join(dir, "missing.private.json");
  assert.throws(() => execFileSync(process.execPath, [cli, "--out-dir", join(dir, "offline"), "--kit", missingKit],
    { stdio: "pipe" }), /--kit requires --live and runtime 2/);
  assert.throws(() => execFileSync(process.execPath, [cli, "--out-dir", join(dir, "live"), "--live", "--kit", missingKit],
    { stdio: "pipe" }), /Could not load adventure kit from --kit .*ENOENT/);
});

test("offline fixtures play a real round, segment the transcript at the canon move and produce both reviews", async (t) => {
  const config = options(t);
  const models = fixtureModels(1);
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...config, runtime: 1, personas: [...config.personas] });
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
  const models = fixtureModels(1);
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
  const table = await playTable(models, new EvalBudget(1), { ...config, runtime: 1, turns: 2, personas: ["cautious", "social"] });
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
  const models = fixtureModels(1);
  models.dm = { async generate() { throw new Error("Fixture host failure"); } };
  const config = options(t);
  const budget = new EvalBudget(1);
  const table = await playTable(models, budget, { ...config, runtime: 1, personas: [...config.personas] });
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

test("evaluation continues after a recovered planner error", async (t) => {
  const models = fixtureModels(2);
  models.player.generate = async () => ({ text: "Voy con el grupo hacia el calabozo del sur." });
  const dm = models.dm;
  let brainCalls = 0;
  models.dm = { ...dm, async generate(system, messages, tools) {
    if (tools.some(({ name }) => name === "submit_turn_plan") && ++brainCalls <= 3) return { text: "{" };
    return dm.generate(system, messages, tools);
  } };
  const config = options(t);
  const table = await playTable(models, new EvalBudget(1), { ...config, runtime: 2, turns: 2, personas: [...config.personas] });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.deepEqual(table.timings.map(({ turn }) => turn), [1, 2]);
  assert.ok(table.transcript.some(({ turn, kind, text }) => turn === 1 && kind === "dm"
    && /, no llegué a resolver lo que plantearon\. ¿Me lo cuentan de otra forma\?$/u.test(text)));
});

test("evaluation sends follow-up actions on a held beat without counting it as a round", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const models = fixtureModels(2);
  const first = "¿Qué hacemos?";
  const followUp = "Voy con el grupo hacia el calabozo del sur.";
  let playerCalls = 0;
  models.player.generate = async () => ({ text: ++playerCalls <= 3 ? first : followUp });
  const seen: string[][] = [];
  models.dm.generate = async (_system, [message]) => {
    assert.equal(message.role, "user");
    const { inputs }: { inputs: { id: string; seat: string; text: string }[] } = JSON.parse(message.text);
    seen.push(inputs.map(({ text }) => text));
    const chosen = inputs.filter(({ text }) => text === followUp);
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: chosen.length ? {
      decision: "advance", consumedInputIds: chosen.map(({ id }) => id),
      intents: chosen.map(({ seat, text }, i) => ({
        id: `travel_${i}`, kind: "travel", actor: seat, span: text, routeId: "bajar_al_umbral",
      })),
    } : { decision: "wait", consumedInputIds: [], intents: [] } }] };
  };
  const config = options(t);
  const table = await playTable(models, new EvalBudget(1), {
    ...config, seed: 43, personas: [...config.personas], timeoutMs: 5000,
  });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.deepEqual(timeout.mock.calls.map(({ arguments: args }) => args), [[5000]]);
  assert.deepEqual(seen, [[first, first, first], [first, first, first, followUp, followUp, followUp]]);
  assert.deepEqual(table.timings.map(({ turn }) => turn), [1]);
  assert.deepEqual(table.transcript.filter(({ kind }) => kind === "player").map(({ turn }) => turn), [1, 1, 1, 1, 1, 1]);
  assert.ok(table.transcript.some(({ kind, turn }) => kind === "dm" && turn === 1));
  assert.ok(table.events.some(({ type }) => type === "scene_traveled"));
});

test("evaluation stops after repeated planner holds instead of spending turns without a recap", async (t) => {
  const models = fixtureModels(2);
  models.player.generate = async () => ({ text: "¿Qué hacemos?" });
  models.dm.generate = async () => ({
    calls: [{ id: "plan", name: "submit_turn_plan", args: { decision: "wait", intents: [] } }],
  });
  const table = await playTable(models, new EvalBudget(1), {
    ...options(t), personas: ["cautious"], timeoutMs: 5000,
  });
  assert.equal(table.outcome, "interrupted");
  assert.deepEqual(table.issues, [{
    kind: "dead_end", turn: 1, phase: "play", message: "Planner held the turn 3 times without a DM recap",
  }]);
  assert.deepEqual(table.timings, []);
  assert.equal(table.transcript.filter(({ kind }) => kind === "player").length, 3);
});

for (const kind of ["dead_end", "exception"] as const) {
  test(`a player ${kind} leaves a reportable partial transcript`, async (t) => {
    const models = fixtureModels(1);
    models.player.generate = async () => {
      if (kind === "exception") throw new EvalStop(kind, "fixture error");
      return { text: "" };
    };
    const config = options(t);
    const table = await playTable(models, new EvalBudget(1), { ...config, runtime: 1, personas: [...config.personas] });
    assert.equal(table.outcome, "interrupted");
    assert.equal(table.issues[0]?.kind, kind);
    assert.equal(table.transcript.length, 1);
  });
}
