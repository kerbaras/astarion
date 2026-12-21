import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { importLangfuse } from "../src/langfuse-import.js";
import { configureLangfuse, langfuseExporter } from "../src/langfuse.js";
import { DmTracer } from "../src/observability.js";
import type { TurnTrace } from "../src/observability.js";
import { gemini, openai, openrouter } from "../src/providers.js";
import type { DmModel } from "../src/index.js";
import { startTextSession, textSnapshot } from "../src/text-session.js";

const env = {
  LANGFUSE_HOST: "http://127.0.0.1:3000",
  LANGFUSE_PUBLIC_KEY: "pk-lf-fixture",
  LANGFUSE_SECRET_KEY: "sk-lf-fixture",
  OPENROUTER_API_KEY: "openrouter-fixture-secret",
  OPENAI_API_KEY: "openai-fixture-secret",
};
const input = { text: `Voy al sur. ${env.OPENROUTER_API_KEY}`, playerId: "ana", mode: "exploracion" as const };

type OtlpSpan = {
  traceId: string; spanId: string; parentSpanId?: string; name: string; startTimeUnixNano: string; endTimeUnixNano: string;
  attributes: { key: string; value: { stringValue: string } }[];
};

function exportedSpans(body: unknown) {
  const { resourceSpans } = JSON.parse(String(body)) as { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] };
  return resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans)).map((span) => {
    const attrs: Record<string, any> = {};
    for (const { key, value } of span.attributes) {
      try {
        attrs[key] = JSON.parse(value.stringValue);
      } catch {
        attrs[key] = value.stringValue;
      }
    }
    return { ...span, attrs };
  });
}

async function play(model: DmModel) {
  const log = new SqliteCanonLog(":memory:");
  try {
    const { agent } = startTextSession(log, model, 42);
    const narration = await agent.turn(input);
    return { narration, events: log.read(), replay: textSnapshot(log) };
  } finally {
    log.close();
  }
}

test("Langfuse is off by default and rejects incomplete or public endpoints", (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  assert.equal(configureLangfuse({}, warn), undefined);
  assert.deepEqual(warnings, []);
  for (const host of [undefined, "http://us.cloud.langfuse.com", "https://langfuse.example.com", "https://127.example.com",
    "https://us.cloud.langfuse.com/api", "http://langfuse.railway.internal.example.com"]) {
    assert.equal(configureLangfuse({ ...env, LANGFUSE_HOST: host }, warn), undefined);
  }
  assert.equal(warnings.length, 6);
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(!warnings.join().includes(env.LANGFUSE_SECRET_KEY));
});

test("Langfuse accepts Langfuse Cloud and Railway private services", () => {
  for (const host of ["https://us.cloud.langfuse.com", "https://cloud.langfuse.com", "http://langfuse-web.railway.internal:3000"]) {
    assert.ok(configureLangfuse({ ...env, LANGFUSE_HOST: host }, (warning) => assert.fail(warning)), host);
  }
});

test("Langfuse accepts single-label Docker Compose hostnames", () => {
  for (const hostname of ["web", "langfuse_web", "2langfuse", "langfuse-web"]) {
    const tracer = configureLangfuse(
      { ...env, LANGFUSE_HOST: `http://${hostname}:3000` }, (warning) => assert.fail(warning),
    );
    assert.ok(tracer, hostname);
  }
});

test("Langfuse exports the turn, model iterations and tool span without changing replay", { timeout: 5000 }, async (t) => {
  type Spans = ReturnType<typeof exportedSpans>;
  let uploaded!: (spans: Spans) => void;
  const exportComplete = new Promise<Spans>((resolve) => { uploaded = resolve; });
  let brainCalls = 0;
  let ingestions = 0;
  const narration = "llegás a [[southern_dungeon]].";
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url === `${env.LANGFUSE_HOST}/api/public/otel/v1/traces`) {
      assert.equal(options.redirect, "error");
      assert.equal((options.headers as Record<string, string>)["x-langfuse-ingestion-version"], "4");
      ingestions++;
      uploaded(exportedSpans(options.body));
      return Response.json({});
    }
    const payload = JSON.parse(String(options.body));
    const openRouterCall = url.includes("openrouter.ai");
    if (openRouterCall) {
      assert.deepEqual(payload.provider, { only: ["openai/ultrafast"], allow_fallbacks: false });
    }
    if (payload.messages[0].content.startsWith("Comprobá si el grupo pidió viajar")) {
      return Response.json({ choices: [{ message: { content: "SI" } }], usage: {
        prompt_tokens: 42, completion_tokens: 6, cost: 0,
      } });
    }
    const toolCall = openRouterCall && brainCalls++ % 2 === 0;
    const message = toolCall ? { content: null, tool_calls: [
      { id: "travel", type: "function", function: { name: "move_party", arguments: '{"locationId":"southern_dungeon"}' } },
    ], reasoning_details: [
      { type: "reasoning.encrypted", data: "not-for-trace" },
      { type: "reasoning.text", text: "raw-not-for-trace" },
      { type: "reasoning.summary", summary: "Look up the destination." },
    ] } : { content: narration };
    return Response.json({ choices: [{ message }], usage: {
      prompt_tokens: 42, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 12 },
      ...(url.includes("openrouter.ai") && { cost: toolCall ? 0.001 : 0, completion_tokens_details: { reasoning_tokens: 4 } }),
    } });
  });
  const makeModel = (observability?: DmTracer) => ({
    ...openrouter(env.OPENROUTER_API_KEY, "openai/gpt-6.1-sol", "medium", "openai/ultrafast"),
    narrator: openai(env.OPENAI_API_KEY, "gpt-6.1-terra", "low"),
    observability,
  });
  const baseline = await play(makeModel());
  assert.equal(ingestions, 0);
  assert.equal(baseline.events.at(-1)?.type, "party_moved");
  const tracer = configureLangfuse(env);
  assert.ok(tracer);
  assert.deepEqual(await play(makeModel(tracer)), baseline);

  const spans = await exportComplete;
  assert.equal(ingestions, 1);
  assert.deepEqual(spans.map(({ attrs }) => attrs["langfuse.observation.type"]),
    ["span", "generation", "generation", "tool", "generation", "generation"]);
  const [root, brain, verification, tool, iteration, terra] = spans;
  assert.equal(root.name, "dm.turn");
  assert.equal(root.attrs["langfuse.observation.output"], baseline.narration);
  for (const span of spans) {
    assert.equal(span.traceId, root.traceId);
    assert.equal(span.attrs["langfuse.trace.name"], "dm.turn");
    assert.equal(span.attrs["langfuse.session.id"], root.attrs["langfuse.session.id"]);
    assert.deepEqual(Object.fromEntries(Object.entries(span.attrs).filter(([key]) => key.startsWith("langfuse.trace.metadata."))), {
      "langfuse.trace.metadata.provider": "OpenRouter", "langfuse.trace.metadata.model": "openai/gpt-6.1-sol",
      "langfuse.trace.metadata.llmRounds": 4, "langfuse.trace.metadata.brainRounds": 2,
      "langfuse.trace.metadata.pricedCalls": 4, "langfuse.trace.metadata.totalCostUsd": 0.0010606,
    });
  }
  for (const child of [brain, verification, tool, iteration, terra]) {
    assert.equal(child.parentSpanId, root.spanId);
    assert.ok(BigInt(child.startTimeUnixNano) <= BigInt(child.endTimeUnixNano));
  }
  assert.equal(brain.name, "brain");
  assert.equal(brain.attrs["langfuse.observation.model.name"], "openai/gpt-6.1-sol");
  const parameters = brain.attrs["langfuse.observation.model.parameters"];
  assert.equal(parameters.reasoning_effort, "medium");
  assert.equal(parameters.provider, '{"only":["openai/ultrafast"],"allow_fallbacks":false}');
  assert.equal(brain.attrs["langfuse.observation.input"][0].role, "system");
  assert.deepEqual(brain.attrs["langfuse.observation.usage_details"],
    { input: 30, input_cached: 12, output: 2, output_reasoning: 4, total: 48 });
  assert.deepEqual(brain.attrs["langfuse.observation.metadata.reasoningSummary"], ["Look up the destination."]);
  assert.equal(brain.attrs["langfuse.observation.metadata.costSource"], "provider");
  assert.deepEqual(brain.attrs["langfuse.observation.cost_details"], { total: 0.001 });
  assert.equal(brain.attrs["langfuse.observation.output"].tool_calls[0].id, "travel");
  assert.equal(verification.name, "travel-intent");
  assert.deepEqual(verification.attrs["langfuse.observation.metadata.tools"], []);
  assert.equal(tool.name, "move_party");
  assert.equal(tool.attrs["langfuse.observation.metadata.callId"], "travel");
  assert.equal(tool.attrs["langfuse.observation.output"].event.type, "party_moved");
  assert.equal(iteration.attrs["langfuse.observation.input"].at(-1).role, "tool");
  assert.deepEqual(iteration.attrs["langfuse.observation.cost_details"], { total: 0 });
  assert.equal(terra.name, "narrator");
  assert.equal(terra.attrs["langfuse.observation.model.name"], "gpt-6.1-terra");
  assert.equal(terra.attrs["langfuse.observation.output"].content, narration);
  assert.deepEqual(terra.attrs["langfuse.observation.metadata.tools"], []);
  assert.equal(terra.attrs["langfuse.observation.metadata.costSource"], "estimate");
  assert.deepEqual(terra.attrs["langfuse.observation.cost_details"], { input: 0.0000306, output: 0.00003, total: 0.0000606 });
  const serialized = JSON.stringify(spans);
  for (const value of [...Object.values(env).slice(1), "not-for-trace"]) {
    assert.ok(!serialized.includes(value), "observability contains a credential or private provider data");
  }
  assert.match(serialized, /\[REDACTED\]/);
});

test("the default OpenAI Sol adapter traces Responses usage without private reasoning data", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "completed",
    model: "gpt-6.2-sol-2026-12-01",
    output: [
      { id: "rs_1", type: "reasoning", encrypted_content: "not-for-trace",
        summary: [{ type: "summary_text", text: "Describe the scene." }] },
      { type: "message", content: [{ type: "output_text", text: "hola" }] },
    ],
    usage: { input_tokens: 42, output_tokens: 6, input_tokens_details: { cached_tokens: 12 },
      output_tokens_details: { reasoning_tokens: 3 } },
  }));
  const traces: TurnTrace[] = [];
  const tracer = new DmTracer((trace) => { traces.push(trace); });
  const model = openai(env.OPENAI_API_KEY, "gpt-6.2-sol", "low");
  assert.equal(await tracer.turn("test", "Miro.", async () =>
    (await model.generate("DM", [{ role: "user", text: "Miro." }], [])).text ?? ""), "hola");
  const step = traces[0]?.observations[0];
  assert.ok(step?.kind === "generation");
  assert.equal(step.provider, "OpenAI");
  assert.equal(step.model, "gpt-6.2-sol-2026-12-01");
  assert.deepEqual(step.parameters, { service_tier: "default", max_output_tokens: 4096, reasoning_effort: "low" });
  assert.deepEqual(step.usage, { inputTokens: 42, outputTokens: 6, cachedTokens: 12, reasoningTokens: 3 });
  assert.deepEqual(step.reasoningSummary, ["Describe the scene."]);
  assert.ok(!JSON.stringify(traces).includes("not-for-trace"));
});

test("Gemini tool calls without provider IDs link to their results only in the trace", async (t) => {
  const parts = [
    { functionCall: { name: "look_up", args: { id: "crossroads" } } },
    { functionCall: { name: "look_up", args: { id: "southern_dungeon" } } },
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { role: "model", parts: replies.shift() } }],
  }));
  const replies: (typeof parts | { text: string }[])[] = [parts, [{ text: "el viento sopla." }]];
  const traces: TurnTrace[] = [];
  const model = gemini("fixture-key");
  model.observability = new DmTracer((trace) => { traces.push(trace); });
  await play(model);

  const [first, second] = traces[0].observations.filter(({ kind }) => kind === "generation");
  const ids = (first.output as { tool_calls: { id: string }[] }).tool_calls.map(({ id }) => id);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, 2);
  const history = second.input as { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[];
  assert.deepEqual(history.find(({ role }) => role === "assistant")?.tool_calls?.map(({ id }) => id), ids);
  assert.deepEqual(history.filter(({ role }) => role === "tool").map(({ tool_call_id }) => tool_call_id), ids);

  const [, options] = fetch.mock.calls[1].arguments as Parameters<typeof globalThis.fetch>;
  const { contents } = JSON.parse(String(options?.body));
  assert.deepEqual(contents.find(({ role }: { role: string }) => role === "model").parts, parts);
  assert.ok(contents.at(-1).parts.every(({ functionResponse }: { functionResponse: object }) => !("id" in functionResponse)));
});

test("a failed exporter does not change the turn result", async () => {
  const model = { generate: async () => ({ text: "el viento sopla." }) };
  const baseline = await play(model);
  let failed!: () => void;
  const exportFailed = new Promise<void>((resolve) => { failed = resolve; });
  const observability = new DmTracer(async () => {
    failed();
    throw new Error("offline");
  });
  assert.deepEqual(await play({ ...model, observability }), baseline);
  await exportFailed;
});

test("a generation still running when its turn ends exports as a closed warning span", async (t) => {
  let body: unknown;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    body = options.body;
    return Response.json({});
  });
  await langfuseExporter(env)!({
    name: "dm.turn", sessionId: "reopened", start: 1_000, end: 2_000, input: {}, output: "reopened",
    observations: [{
      kind: "generation", name: "brain", provider: "OpenAI", model: "gpt-6.2-sol", parameters: {}, tools: [],
      start: 1_500, end: 0, input: [],
    }],
  });
  const [, planning] = exportedSpans(body);
  assert.equal(planning.endTimeUnixNano, `${2_000n * 1_000_000n}`);
  assert.equal(planning.attrs["langfuse.observation.level"], "WARNING");
  assert.match(planning.attrs["langfuse.observation.status_message"], /Still running/);
});

test("historical import preserves audit turns, links canon, and safely resumes after rejection", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-langfuse-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "audit.jsonl");
  const sqlite = join(dir, "canon.sqlite");
  const store = new SqliteCanonLog(sqlite);
  const { agent } = startTextSession(store, { generate: async () => ({ text: "hola" }) }, 42);
  const canon = store.read().at(-1)!;
  store.close();
  const gameId = agent.context.sessionId;
  const first = "2025-07-01T11:11:11.000Z";
  const last = "2025-07-01T11:11:13.000Z";
  const audit = [
    { turn: 1, event: "action", playerId: "ana", text: input.text },
    { turn: 1, event: "tool", name: "move_party", ok: true, seq: canon.seq },
    { turn: 1, at: last, event: "narration", kind: "dm", text: "El viento sopla." },
    { turn: 1, event: "request", secretKey: "do not send" },
    { turn: 1, event: "turn_error", recovered: true, rejections: ["planner details stay in the host audit"] },
    { turn: 2, at: last, event: "turn_error" },
    { turn: 3, gameId: "other", event: "action", playerId: "ana", text: "ignore another game" },
  ];
  writeFileSync(log, audit.map((row) => JSON.stringify({ gameId, at: first, ...row })).join("\n"));
  const batches: ReturnType<typeof exportedSpans>[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    batches.push(exportedSpans(options.body));
    return Response.json(batches.length === 2 ? { partialSuccess: { rejectedSpans: 1 } } : {});
  });
  await assert.rejects(importLangfuse(log, sqlite, gameId, env), /stopped at turn 2 \(1 traces accepted\)/);
  assert.equal(await importLangfuse(log, sqlite, gameId, env), 2);
  assert.equal(fetch.mock.callCount(), 4);
  const [root, tool] = batches[0];
  const nanos = (iso: string) => `${BigInt(Date.parse(iso)) * 1_000_000n}`;
  assert.equal(root.attrs["langfuse.session.id"], gameId);
  assert.equal(root.startTimeUnixNano, nanos(first));
  assert.equal(root.endTimeUnixNano, nanos(last));
  assert.deepEqual(tool.attrs["langfuse.observation.output"], { ok: true, seq: canon.seq, canonType: canon.type });
  assert.deepEqual(root.attrs["langfuse.observation.output"], { narration: [{ kind: "dm", text: "El viento sopla.", at: last }] });
  assert.notEqual(root.attrs["langfuse.observation.level"], "ERROR");
  assert.equal(batches[3][0].attrs["langfuse.observation.level"], "ERROR");
  for (const [original, retry] of [[batches[0], batches[2]], [batches[1], batches[3]]]) {
    assert.deepEqual(original, retry);
  }
  assert.doesNotMatch(JSON.stringify(batches), /openrouter-fixture-secret|do not send|ignore another game/);
  assert.doesNotMatch(JSON.stringify(batches), /planner details stay in the host audit/);
  assert.match(JSON.stringify(root.attrs["langfuse.observation.input"]), /\[REDACTED\]/);
});
