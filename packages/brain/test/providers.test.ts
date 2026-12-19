import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { gemini, llamaCppQwen, openai, openrouter } from "../src/providers.js";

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

test("OpenAI requests Fast mode on both Chat Completions and Responses when asked", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: unknown) => Response.json(String(url).endsWith("/responses")
    ? { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] }
    : { choices: [{ message: { content: "ok" } }] }));
  const tools = [{ name: "inspect", description: "Inspect", parameters: { type: "object" } }];
  await openai("test", "gpt-6.1-terra", "medium", undefined, "priority").generate("N", [{ role: "user", text: "x" }], []);
  await openai("test", "gpt-6.1-terra", "medium", undefined, "priority").generate("N", [{ role: "user", text: "x" }], tools);
  await openai("test", "gpt-6.2-sol", "medium", undefined, "priority").generate("B", [{ role: "user", text: "x" }], []);
  await openai("test", "gpt-6.1-terra", "medium").generate("N", [{ role: "user", text: "x" }], []);
  const sent = fetchMock.mock.calls.map(({ arguments: [url, init] }) =>
    [String(url).split("/").at(-1), JSON.parse(String((init as RequestInit).body)).service_tier]);
  assert.deepEqual(sent, [["completions", "priority"], ["responses", "priority"], ["responses", "priority"], ["completions", "default"]]);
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

async function llamaServer(t: { after: (cleanup: () => void) => void }, content: string) {
  const requests: { url?: string; body: Record<string, unknown> }[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => {
      requests.push({ url: request.url, body: JSON.parse(text) });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ content, tokens_evaluated: 120, tokens_predicted: 30, timings: { cache_n: 80 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests };
}

const planTool = { name: "submit_turn_plan", description: "Devolvé el TurnPlan.", parameters: {
  type: "object", required: ["intents"], properties: { intents: { type: "array" }, decision: { enum: ["advance", "wait"] } },
} };

test("a Qwen3 Brain on llama.cpp gets its training-format prompt on raw /completion, with no tool grammar", async (t) => {
  const plan = '{"name": "submit_turn_plan", "arguments": {"decision": "advance", "intents": [{"id": "mirar"}]}}';
  const server = await llamaServer(t, `<tool_call>\n${plan}\n</tool_call>`);
  const reply = await llamaCppQwen(server.url, "brain-q4").generate("Sos el Brain.", [{ role: "user", text: "Miro la reja." }], [planTool]);
  assert.deepEqual(reply.calls, [{ id: "call_0", name: "submit_turn_plan", args: { decision: "advance", intents: [{ id: "mirar" }] } }]);
  assert.deepEqual(Object.keys(reply.calls![0].args as object), ["decision", "intents"]);
  assert.equal(reply.text, "");
  assert.deepEqual(reply.usage, { inputTokens: 120, outputTokens: 30, cachedTokens: 80 });
  const [{ url, body }] = server.requests;
  assert.equal(url, "/completion");
  assert.deepEqual(body, {
    model: "brain-q4", n_predict: 4096, temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, stop: ["<|im_end|>"], cache_prompt: true,
    prompt: "<|im_start|>system\nSos el Brain.\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\n"
      + "You are provided with function signatures within <tools></tools> XML tags:\n<tools>\n"
      + '{"type": "function", "function": {"name": "submit_turn_plan", "description": "Devolvé el TurnPlan.", "parameters": '
      + '{"type": "object", "required": ["intents"], "properties": {"intents": {"type": "array"}, "decision": {"enum": ["advance", "wait"]}}}}}\n'
      + "</tools>\n\nFor each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n"
      + '<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call><|im_end|>\n'
      + "<|im_start|>user\nMiro la reja.<|im_end|>\n<|im_start|>assistant\n",
  });
});

test("a Qwen3 Brain on llama.cpp replays its own replies and tool results in the chat template", async (t) => {
  const lookup = '<tool_call>\n{"name": "rules_lookup", "arguments": {"q": "sigilo"}}\n</tool_call>';
  const server = await llamaServer(t, lookup);
  const model = llamaCppQwen(server.url, "brain-q4");
  const user = { role: "user", text: "Me escondo." } as const;
  const reply = await model.generate("Sos el Brain.", [user], []);
  const call = { id: "call_0", name: "rules_lookup", args: { q: "sigilo" } };
  assert.deepEqual(reply.calls, [call]);
  await model.generate("Sos el Brain.", [user, { role: "assistant", reply }, { role: "tool", call, result: { rule: "AGI" } },
    { role: "tool", call, result: { rule: "PER" } }, { role: "user", text: "Corregilo." }], []);
  assert.equal(server.requests[1].body.prompt, "<|im_start|>system\nSos el Brain.<|im_end|>\n"
    + "<|im_start|>user\nMe escondo.<|im_end|>\n"
    + `<|im_start|>assistant\n${lookup}<|im_end|>\n`
    + '<|im_start|>user\n<tool_response>\n{"rule":"AGI"}\n</tool_response>\n<tool_response>\n{"rule":"PER"}\n</tool_response><|im_end|>\n'
    + "<|im_start|>user\nCorregilo.<|im_end|>\n<|im_start|>assistant\n");
});

test("a Qwen3 Brain on llama.cpp leaves a cut-off tool call as text for the planner to reject", async (t) => {
  const cut = '<tool_call>\n{"name": "submit_turn_plan", "arguments": {"intents": [';
  const server = await llamaServer(t, cut);
  const reply = await llamaCppQwen(server.url, "brain-q4").generate("Sos el Brain.", [{ role: "user", text: "Ataco." }], [planTool]);
  assert.deepEqual(reply.calls, []);
  assert.equal(reply.text, cut);
});

test("a Qwen3 Brain on llama.cpp keeps the server's path prefix", async (t) => {
  const server = await llamaServer(t, "");
  await llamaCppQwen(server.url.replace(/\/v1$/u, "/llm/v1/"), "brain-q4").generate("Sos el Brain.", [], []);
  await llamaCppQwen(server.url.replace(/\/v1$/u, ""), "brain-q4").generate("Sos el Brain.", [], []);
  assert.deepEqual(server.requests.map(({ url }) => url), ["/llm/completion", "/completion"]);
});
