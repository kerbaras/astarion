import assert from "node:assert/strict";
import { test } from "node:test";
import { gemini, openai } from "../src/providers.js";

test("Gemini usage includes thought tokens and cached input", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { role: "model", parts: [{ thought: true, text: "thought" }, { text: "hola" }] } }],
    usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 12, thoughtsTokenCount: 6, cachedContentTokenCount: 20 },
  }));
  const reply = await gemini("test").generate("", [], []);
  assert.equal(reply.text, "hola");
  assert.deepEqual(reply.usage, { inputTokens: 80, outputTokens: 18, cachedTokens: 20 });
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
