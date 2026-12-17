import assert from "node:assert/strict";
import { test } from "node:test";
import { gemini, openai, openrouter } from "../src/providers.js";

test("Gemini usage includes thought tokens and cached input", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { role: "model", parts: [{ thought: true, text: "thought" }, { text: "hola" }] } }],
    modelVersion: "gemini-3.1-flash-lite",
    usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 12, thoughtsTokenCount: 6, cachedContentTokenCount: 20 },
  }));
  const reply = await gemini("test").generate("", [], []);
  assert.equal(reply.text, "hola");
  assert.deepEqual(reply.usage, { inputTokens: 80, outputTokens: 18, cachedTokens: 20, reasoningTokens: 6 });
  assert.deepEqual(reply.reasoningSummary, ["thought"]);
  assert.equal(reply.model, "gemini-3.1-flash-lite");
});

test("OpenAI reports usage when present and leaves it absent when omitted", async (t) => {
  const choices = [{ message: { content: "hola" } }];
  const responses = [
    { choices, usage: { prompt_tokens: 84, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 24 } } },
    { choices },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const model = openai("test");
  assert.deepEqual((await model.generate("", [], [])).usage, { inputTokens: 84, outputTokens: 12, cachedTokens: 24 });
  assert.equal((await model.generate("", [], [])).usage, undefined);
});

test("OpenAI Sol sends stateless Responses tool history and reasoning", async (t) => {
  const reasoning = { id: "rs_1", type: "reasoning", encrypted_content: "opaque", summary: [] };
  const fn = { type: "function_call", call_id: "call_1", name: "inspect", arguments: '{"id":"gate"}' };
  const responses = [
    { output: [reasoning, { ...fn, id: "fc_1" }] },
    { output: [{ type: "message", content: [{ type: "output_text", text: "hola" }] }],
      usage: { input_tokens: 84, output_tokens: 12, input_tokens_details: { cached_tokens: 24 } } },
  ];
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: unknown, _init: unknown) =>
    Response.json({ status: "completed", ...responses.shift() }));
  const model = openai("test", "gpt-6.2-sol", "low");
  const tools = [{ name: "inspect", description: "Inspect", parameters: { type: "object" } }];
  const user = { role: "user", text: "Miro." } as const;
  const reply = await model.generate("DM", [user], tools);
  const call = { id: "call_1", name: "inspect", args: { id: "gate" } };
  assert.deepEqual(reply.calls, [call]);
  const final = await model.generate("DM", [user, { role: "assistant", reply },
    { role: "tool", call, result: { ok: true } }], tools);
  assert.equal(final.text, "hola");
  assert.deepEqual(final.usage, { inputTokens: 84, outputTokens: 12, cachedTokens: 24 });
  const [url, init] = fetchMock.mock.calls[1].arguments as Parameters<typeof fetch>;
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: "gpt-6.2-sol", instructions: "DM", service_tier: "default", max_output_tokens: 4096,
    reasoning: { effort: "low" }, store: false, include: ["reasoning.encrypted_content"],
    input: [{ role: "user", content: user.text }, reasoning, fn,
      { type: "function_call_output", call_id: "call_1", output: '{"ok":true}' }],
    tools: [{ ...tools[0], type: "function", strict: false }],
  });
});

test("OpenAI Sol rejects refusals and incomplete reasoning rather than treating them as answers", async (t) => {
  const responses = [
    { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "No" }] }] },
    { status: "incomplete", output: [{ type: "reasoning" }] },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const model = openai("test", "gpt-6.2-sol", "low");
  for (const _ of [0, 1]) {
    await assert.rejects(model.generate("", [], []), /OpenAI Responses no devolvió contenido/);
  }
});

test("OpenAI Terra routes tools with reasoning to Responses and preserves endpoint-specific history", async (t) => {
  const reasoning = { id: "rs_1", type: "reasoning", encrypted_content: "opaque" };
  const fn = { type: "function_call", call_id: "call_1", name: "inspect", arguments: "{}" };
  const outputs = [
    { choices: [{ message: { content: "Hola." } }] },
    { status: "completed", output: [reasoning, fn] },
    { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Listo." }] }] },
    { choices: [{ message: { content: "Hola de nuevo." } }] },
  ];
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: unknown, _init: unknown) =>
    Response.json(outputs.shift()));
  const model = openai("test", "gpt-6.1-terra", "medium");
  const tools = [{ name: "inspect", description: "Inspect", parameters: { type: "object" } }];
  const hello = await model.generate("DM", [], []);
  const history = [{ role: "assistant", reply: hello }, { role: "user", text: "Miro." }] as const;
  const reply = await model.generate("DM", history, tools);
  const call = { id: "call_1", name: "inspect", args: {} };
  assert.deepEqual(reply.calls, [call]);
  const final = await model.generate("DM", [...history, { role: "assistant", reply },
    { role: "tool", call, result: { ok: true } }], []);
  assert.equal(final.text, "Listo.");
  assert.equal((await model.generate("DM", [], [])).text, "Hola de nuevo.");

  const requests = fetchMock.mock.calls.map(({ arguments: [url, init] }) =>
    ({ url, body: JSON.parse(String((init as RequestInit).body)) }));
  assert.deepEqual(requests.map(({ url }) => url), [
    "https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/responses",
    "https://api.openai.com/v1/responses", "https://api.openai.com/v1/chat/completions",
  ]);
  assert.equal(requests[0].body.reasoning_effort, "medium");
  assert.equal(requests[0].body.tools, undefined);
  assert.deepEqual(requests[1].body.reasoning, { effort: "medium" });
  assert.deepEqual(requests[1].body.tools, [{ ...tools[0], type: "function", strict: false }]);
  assert.deepEqual(requests[2].body.input, [
    { role: "assistant", content: "Hola." }, { role: "user", content: "Miro." }, reasoning, fn,
    { type: "function_call_output", call_id: "call_1", output: '{"ok":true}' },
  ]);
});

test("OpenRouter sends reasoning effort and preserves tool reply history", async (t) => {
  const providerReply = {
    role: "assistant", content: null, reasoning_details: [{ type: "reasoning.encrypted", data: "opaque" }],
    tool_calls: [{ id: "call_1", type: "function", function: { name: "inspect", arguments: '{"id":"gate"}' } }],
  };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: providerReply }] }));
  const model = openrouter("test", "openai/gpt-6.1-sol", "medium");
  const tools = [{ name: "inspect", description: "Inspect", parameters: { type: "object" } }];
  const reply = await model.generate("DM", [{ role: "user", text: "Miro." }], tools);
  const call = { id: "call_1", name: "inspect", args: { id: "gate" } };
  assert.deepEqual(reply.calls, [call]);
  await model.generate("DM", [{ role: "assistant", reply }, { role: "tool", call, result: { ok: true } }], tools);
  const [url, init] = fetchMock.mock.calls[1].arguments as Parameters<typeof fetch>;
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  const body = JSON.parse(String(init?.body));
  assert.equal(body.model, "openai/gpt-6.1-sol");
  assert.equal(body.reasoning_effort, "medium");
  assert.equal(body.provider, undefined);
  assert.deepEqual(body.messages.slice(1), [providerReply, { role: "tool", tool_call_id: "call_1", content: '{"ok":true}' }]);
});

test("OpenRouter pins a specific provider route without fallbacks when requested", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: { content: "hola" } }] }));
  const model = openrouter("test", "openai/gpt-6.1-sol", "medium", "openai/ultrafast");
  const reply = await model.generate("DM", [{ role: "user", text: "Miro." }], []);
  assert.equal(reply.text, "hola");
  const [, init] = fetchMock.mock.calls[0].arguments as Parameters<typeof fetch>;
  const body = JSON.parse(String(init?.body));
  assert.deepEqual(body.provider, { only: ["openai/ultrafast"], allow_fallbacks: false });
});

test("OpenRouter includes upstream inference cost only for BYOK calls", async (t) => {
  const usages = [
    { cost: 0.002, is_byok: true, cost_details: { upstream_inference_cost: 0.008 } },
    { cost: 0.002, is_byok: true },
    { cost: 0.002, is_byok: false, cost_details: { upstream_inference_cost: 0.008 } },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: "hola" } }], usage: usages.shift(),
  }));
  const model = openrouter("test", "openai/gpt-6.1-sol", "medium");
  for (const costUsd of [0.01, 0.002, 0.002]) {
    assert.equal((await model.generate("", [], [])).usage?.costUsd, costUsd);
  }
});
