import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { openai, openrouter } from "@astarion/dm-agent/providers";
import { withActionIntentCheck } from "../packages/dm-agent/dist/src/model.js";
import { createGameServer } from "../packages/dm-agent/dist/src/serve.js";
import { estimate, rates } from "./sol-speed-cost.mjs";

const fixture = JSON.parse(await readFile(new URL("sol-speed-fixture.json", import.meta.url), "utf8"));
const variants = [
  ["router-61-medium-auto", "router", "6.1", "medium", "auto", .65],
  ["router-61-medium", "router", "6.1", "medium", "default", .65],
  ["router-61-low", "router", "6.1", "low", "default", .65],
  ["router-61-minimal", "router", "6.1", "minimal", "default", .65],
  ["router-62-medium", "router", "6.2", "medium", "default", .65],
  ["router-62-low", "router", "6.2", "low", "default", .65],
  ["router-61-medium-ultrafast", "router", "6.1", "medium", "ultrafast", 2.35],
  ["router-62-medium-ultrafast", "router", "6.2", "medium", "ultrafast", 1.25],
  ["router-62-low-ultrafast", "router", "6.2", "low", "ultrafast", 1.25],
  ...["6.1", "6.2"].flatMap((version) => ["medium", "low"].flatMap((effort) => ["default", "priority"].map((tier) =>
    [`direct-${version.replace(".", "")}-${effort}${tier === "default" ? "" : "-priority"}`, "direct", version, effort, tier, .75],
  ))),
];
const matrixBudget = variants.reduce((total, option) => total + option[5], 0);

function diceAnswer(roll, d20) {
  const terms = [...roll.matchAll(/(\d+)d(\d+)/g)];
  assert.ok(terms.length, `Unrecognized dice expression: ${roll}`);
  return "/tirar " + terms.flatMap(([, count, faces]) => Array.from({ length: +count }, () =>
    +faces === 20 ? d20 : Math.min(+faces, fixture.otherDice),
  )).join(" ");
}

function directBrain(key, model, effort, serviceTier) {
  return withActionIntentCheck({
    async generate(system, messages, tools) {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          model, instructions: system, service_tier: serviceTier, reasoning: { effort }, max_output_tokens: 4096,
          store: false, include: ["reasoning.encrypted_content"],
          input: messages.flatMap((message) => {
            if (message.role === "assistant") return message.reply.providerData;
            if (message.role === "user") return [{ role: "user", content: message.text }];
            return [{ type: "function_call_output", call_id: message.call.id, output: JSON.stringify(message.result) }];
          }),
          ...(tools.length && { tools: tools.map((tool) => ({ ...tool, type: "function", strict: false })) }),
        }),
      });
      if (!response.ok) throw new Error(`OpenAI Responses: HTTP ${response.status}`);
      const data = await response.json();
      const output = data.output ?? [];
      if (output.some((item) => item.type === "message" && item.content.some(({ type }) => type === "refusal"))) {
        throw new Error("OpenAI Responses refused the request");
      }
      return {
        providerData: output.map(({ id, ...item }) => item.type === "reasoning" ? { id, ...item } : item),
        calls: output.filter(({ type }) => type === "function_call").map(({ call_id: id, name, arguments: raw }) => {
          let args;
          try { args = JSON.parse(raw); } catch { args = null; }
          return { id, name, args };
        }),
        text: output.filter(({ type }) => type === "message").flatMap(({ content }) =>
          content.filter(({ type }) => type === "output_text").map(({ text }) => text)).join(""),
      };
    },
  });
}

async function run([id, provider, version, effort, tier, budget], out) {
  const key = (name) => {
    assert.ok(process.env[name], `Missing ${name}`);
    return process.env[name];
  };
  const brain = provider === "router"
    ? openrouter(key("OPENROUTER_API_KEY"), `openai/gpt-${version}-sol`, effort)
    : directBrain(key("OPENAI_API_KEY"), `gpt-${version}-sol`, effort, tier);
  const narrator = openai(key("OPENAI_API_KEY"), "gpt-6.1-terra", "low");
  const nativeFetch = globalThis.fetch;
  let active, stage, spend = 0, nesting = 0;
  // Benchmark-local instrumentation: preserve the application adapters and their tool/intent behavior.
  globalThis.fetch = async (url, init) => {
    const responses = String(url).endsWith("/v1/responses");
    if (!responses && !String(url).endsWith("/chat/completions")) return nativeFetch(url, init);
    assert.ok(active && stage, "Unexpected provider request outside a measured resolution");
    const call = { stage, at: performance.now() - active.start };
    active.calls.push(call);
    const body = JSON.parse(init.body);
    const isBrain = stage !== "narrator";
    const targetTier = isBrain ? tier : "default";
    const targetProvider = isBrain ? provider : "direct";
    const targetVersion = isBrain ? version : "terra";
    call.tools = body.tools?.length ?? 0;
    if (isBrain && provider === "router" && tier !== "auto") {
      body.provider = { only: [tier === "ultrafast" ? "openai/ultrafast" : "openai"], allow_fallbacks: false };
    }
    const price = rates(targetVersion, targetTier);
    const budgetBody = responses && { ...body, input: body.input.map(({ encrypted_content, ...item }) => item) };
    const reserve = (Buffer.byteLength(JSON.stringify(budgetBody || body)) * price[0] * 1.25
      + (body.max_completion_tokens ?? body.max_output_tokens) * price[2]) / 1e6;
    if (spend + reserve > budget) {
      call.error = "budget guard";
      throw new Error(call.error);
    }
    const started = performance.now();
    try {
      const response = await nativeFetch(url, { ...init, body: JSON.stringify(body) });
      const data = await response.json();
      call.http = response.status;
      call.provider = data.provider ?? (targetProvider === "direct" ? "OpenAI" : null);
      call.tier = data.service_tier ?? null;
      if (data.error) call.error = data.error.message;
      if (data.usage) {
        call.usage = responses ? {
          prompt_tokens: data.usage.input_tokens, prompt_tokens_details: data.usage.input_tokens_details,
          completion_tokens: data.usage.output_tokens, completion_tokens_details: data.usage.output_tokens_details,
        } : data.usage;
        call.cost = data.usage.cost ?? estimate(rates(targetVersion, call.tier ?? targetTier), call.usage);
        spend += call.cost;
      }
      return new Response(JSON.stringify(data), { status: response.status, headers: response.headers });
    } catch (error) {
      call.error ??= error.message;
      throw error;
    } finally {
      call.ms = performance.now() - started;
    }
  };
  for (const method of ["read", "transaction"]) {
    const original = SqliteCanonLog.prototype[method];
    SqliteCanonLog.prototype[method] = function (...args) {
      const measure = active && nesting === 0;
      const started = measure ? performance.now() : 0;
      nesting++;
      try { return original.apply(this, args); }
      finally {
        nesting--;
        if (measure) active.canonMs += performance.now() - started;
      }
    };
  }
  const measured = (kind, fn) => async (...args) => {
    stage = kind;
    try { return await fn(...args); }
    finally { stage = undefined; }
  };
  const model = {
    generate: measured("brain", brain.generate),
    verifyActionIntent: measured("intent", brain.verifyActionIntent.bind(brain)),
    narrator: { generate: measured("narrator", narrator.generate) },
  };
  const dataDir = join(out, `${id}.games`);
  const hostToken = crypto.randomUUID();
  const game = createGameServer(model, {
    audit(event) {
      if (active && ["tool", "turn_error", "narration_repair"].includes(event.event)) active.audit.push(event);
    },
    seed: fixture.seed, timeoutMs: 120_000, hostToken, dataDir, manualRolls: true,
  });
  const turns = [], sentMoves = new Set(), rollCounts = new Map(), inputs = {};
  let gameId, failure, resultState;
  try {
    await new Promise((resolve, reject) => {
      game.server.once("error", reject);
      game.server.listen(0, "127.0.0.1", resolve);
    });
    const root = `http://127.0.0.1:${game.server.address().port}`;
    async function http(path, body, token) {
      const response = await nativeFetch(root + path, body === undefined ? {} : {
        method: "POST",
        headers: { "content-type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      assert.ok(response.ok, `${path}: HTTP ${response.status} ${JSON.stringify(data)}`);
      return data;
    }
    ({ gameId } = await http("/games", { size: fixture.players.length }, hostToken));
    const path = `/games/${gameId}`;
    const profiles = new Map();
    for (const player of fixture.players) {
      const { name, job, gender } = player;
      const { playerId, token } = await http(`${path}/join`, { name, job, gender });
      profiles.set(playerId, { ...player, token });
      inputs[player.name] = playerId;
    }
    let state = await http(path);
    for (let i = 1; i <= fixture.turnCap && state.phase === "waiting"; i++) {
      const actions = state.eligible.map((actorId) => {
        const player = profiles.get(actorId);
        const pending = state.pendingRolls.find(({ playerId }) => playerId === actorId);
        if (pending) {
          const count = rollCounts.get(actorId) ?? 0;
          rollCounts.set(actorId, count + 1);
          return { actorId, kind: "roll", text: diceAnswer(pending.roll, player.manualD20[count % player.manualD20.length]) };
        }
        if (!state.combat.active) {
          const kind = state.locationId === "southern_dungeon" ? "opening" : "travel";
          return { actorId, kind, text: player[kind] };
        }
        if (!sentMoves.has(actorId)) {
          sentMoves.add(actorId);
          return { actorId, kind: "improvise", text: player.improvise };
        }
        return { actorId, kind: "routine", text: sentMoves.size < profiles.size ? fixture.waitingForOthers : player.routine };
      });
      assert.ok(actions.length, "No eligible player");
      for (const { actorId, text } of actions.slice(0, -1)) {
        await http(`${path}/actions`, { turn: state.turn, text }, profiles.get(actorId).token);
      }
      const last = actions.at(-1);
      active = { turn: state.turn, actions, calls: [], audit: [], canonMs: 0, start: performance.now() };
      await http(`${path}/actions`, { turn: state.turn, text: last.text }, profiles.get(last.actorId).token);
      const pollStarted = performance.now();
      do {
        await delay(40);
        // Client polling reads the database inside the same process; exclude it from measured canon work.
        nesting++;
        const got = await http(`${path}?after=${state.cursor}`).finally(() => nesting--);
        if (got.phase !== "resolving") {
          active.narration = got.narration;
          state = got;
          break;
        }
        assert.ok(performance.now() - pollStarted < 300_000, "Timed out waiting for resolution");
      } while (true);
      active.ms = performance.now() - active.start;
      delete active.start;
      turns.push(active);
      active = undefined;
      console.log(id, "turn", i, actions.map(({ kind }) => kind).join(","), state.phase, Math.round(turns.at(-1).ms), spend.toFixed(4));
      if (turns.at(-1).audit.some(({ event }) => event === "turn_error")) failure = "host turn_error";
    }
    resultState = state.phase;
  } catch (error) {
    failure = error.message;
  } finally {
    await game.close();
  }
  let events = [], integrity, replayOk;
  if (gameId) {
    const path = join(dataDir, `${gameId}.sqlite`);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      integrity = Object.values(db.prepare("PRAGMA integrity_check").get())[0];
    } finally { db.close(); }
    const log = new SqliteCanonLog(path, d20Ruleset);
    try {
      active = undefined;
      events = log.read();
      replay(events, d20Ruleset);
      replayOk = true;
    } finally { log.close(); }
  }
  await writeFile(join(out, `${id}.json`), JSON.stringify({
    id, provider, version, effort, tier, budget, spend, failure, resultState, inputs, integrity, replayOk, turns, events,
  }, null, 2), { mode: 0o600 });
  console.log(id, "done", turns.length, spend.toFixed(4), failure ?? resultState);
}

const [variant, out] = process.argv.slice(2);
if (variant === "--fixture-check") {
  assert.equal(fixture.campaign, "canon-demo");
  assert.equal(fixture.players.length, new Set(fixture.players.map(({ improvise }) => improvise)).size);
  for (const player of fixture.players) assert.match(player.improvise, new RegExp(player.movePattern, "iu"));
  assert.equal(diceAnswer("1d20 + 3 (INT)", 18), "/tirar 18");
  assert.equal(diceAnswer("2d6 + 1", 18), "/tirar 4 4");
  assert.equal(estimate(rates("6.2", "fast"), {
    prompt_tokens: 3000, prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 1000 },
    completion_tokens: 100,
  }), .0112);
  assert.ok(matrixBudget <= 15);
  console.log(`Fixture: ${fixture.players.length} players, ${fixture.turnCap} turns, ${variants.length} variants`);
} else {
  assert.ok(out, "Usage: node sim/sol-speed.mjs <all|router|direct|variant> <output-directory>");
  await mkdir(out, { recursive: true, mode: 0o700 });
  if (["all", "router", "direct"].includes(variant)) {
    const queue = variants.filter(([, provider]) => variant === "all" || variant === provider);
    const jobs = Number(process.env.ASTARION_BENCH_JOBS ?? 3);
    assert.ok(Number.isInteger(jobs) && jobs > 0);
    const failures = [];
    await Promise.all(Array.from({ length: jobs }, async () => {
      while (queue.length) {
        const id = queue.shift()[0];
        const code = await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [process.argv[1], id, out], { stdio: "inherit" });
          child.once("error", reject);
          child.once("exit", (code, signal) => resolve(code ?? signal));
        });
        if (code !== 0) failures.push(`${id}: ${code}`);
      }
    }));
    assert.deepEqual(failures, []);
  } else {
    const option = variants.find(([id]) => id === variant);
    assert.ok(option, `Unknown variant: ${variant}`);
    const budget = Number(process.env.ASTARION_BENCH_VARIANT_BUDGET ?? option[5]);
    assert.ok(Number.isFinite(budget) && budget > 0 && budget <= 15);
    await run([...option.slice(0, -1), budget], out);
  }
}
