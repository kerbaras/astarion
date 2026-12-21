import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { gatewayOrigin, providerAccess } from "@astarion/sdk/gateway";
import { gemini, openai, openaiResponses, openrouter } from "../src/providers.js";
import { openaiEmbedder } from "../src/qdrant-context.js";

const gateway = { ASTARION_GATEWAY_URL: "http://gateway.railway.internal:4000", ASTARION_GATEWAY_KEY: "sk-virtual" };

function useGateway(t: TestContext) {
  const saved = { ...process.env };
  Object.assign(process.env, gateway, { OPENAI_API_KEY: "sk-provider" });
  t.after(() => { process.env = saved; });
}

test("without a gateway each provider is called directly with its own key", () => {
  const env = { OPENAI_API_KEY: " sk-openai ", ELEVENLABS_API_KEY: "xi" };
  assert.deepEqual(providerAccess("openai", env), { baseUrl: "https://api.openai.com/v1", key: "sk-openai", viaGateway: false });
  assert.deepEqual(providerAccess("elevenlabs", env), { baseUrl: "https://api.elevenlabs.io/v1", key: "xi", viaGateway: false });
  assert.deepEqual(providerAccess("gemini", env),
    { baseUrl: "https://generativelanguage.googleapis.com/v1beta", key: undefined, viaGateway: false });
});

test("with a gateway every provider goes through its LiteLLM route with the virtual key", () => {
  const env = { ...gateway, OPENAI_API_KEY: "sk-provider" };
  assert.deepEqual(
    (["openai", "openrouter", "gemini", "elevenlabs"] as const).map((provider) => providerAccess(provider, env)),
    [
      { baseUrl: "http://gateway.railway.internal:4000/openai_passthrough/v1", key: "sk-virtual", viaGateway: true },
      { baseUrl: "http://gateway.railway.internal:4000/openrouter/v1", key: "sk-virtual", viaGateway: true },
      { baseUrl: "http://gateway.railway.internal:4000/gemini/v1beta", key: "sk-virtual", viaGateway: true },
      { baseUrl: "http://gateway.railway.internal:4000/elevenlabs/v1", key: "sk-virtual", viaGateway: true },
    ],
  );
});

test("the gateway must be private or HTTPS, a bare origin, and come with its key", () => {
  for (const url of ["http://127.0.0.1:4000", "http://litellm:4000", "http://100.88.1.2:4000", "https://gateway.example.com"]) {
    assert.equal(gatewayOrigin({ ...gateway, ASTARION_GATEWAY_URL: url }), new URL(url).origin, url);
  }
  for (const url of ["http://gateway.example.com", "https://gateway.example.com/v1", "https://user:pass@gateway.example.com",
    "http://gateway.railway.internal.example.com", "ftp://litellm"]) {
    assert.throws(() => gatewayOrigin({ ...gateway, ASTARION_GATEWAY_URL: url }), /ASTARION_GATEWAY_URL must be/, url);
  }
  assert.throws(() => gatewayOrigin({ ASTARION_GATEWAY_URL: gateway.ASTARION_GATEWAY_URL }), /requires ASTARION_GATEWAY_KEY/);
  assert.equal(gatewayOrigin({ ASTARION_GATEWAY_URL: " " }), undefined);
});

test("model and embedding calls reach the gateway's provider routes with the gateway key, not the caller's", async (t) => {
  useGateway(t);
  const calls: { url: string; headers: Record<string, string> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    if (url.endsWith(":generateContent")) return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "a" }] } }] });
    if (url.endsWith("/responses")) {
      return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "a" }] }] });
    }
    if (url.endsWith("/embeddings")) {
      return Response.json({ data: [{ index: 0, embedding: Array(1536).fill(0.1) }], usage: { total_tokens: 2 } });
    }
    return Response.json({ choices: [{ message: { content: "a" } }] });
  });
  // Callers such as the simulators still hold provider keys; through the gateway only its own key is sent.
  const key = "sk-provider";
  await gemini(key).generate("", [], []);
  await openai(key).generate("", [], []);
  await openaiResponses(key, "gpt-6.2-sol").generate("", [], []);
  await openrouter(key, "vendor/model").generate("", [], []);
  await openaiEmbedder(key)(["hola"]);
  assert.deepEqual(calls.map(({ url }) => url), [
    "http://gateway.railway.internal:4000/gemini/v1beta/models/gemini-3.1-flash-lite:generateContent",
    "http://gateway.railway.internal:4000/openai_passthrough/v1/chat/completions",
    "http://gateway.railway.internal:4000/openai_passthrough/v1/responses",
    "http://gateway.railway.internal:4000/openrouter/v1/chat/completions",
    "http://gateway.railway.internal:4000/openai_passthrough/v1/embeddings",
  ]);
  const credentials = calls.map(({ headers }) => headers["x-goog-api-key"] ?? headers.Authorization);
  assert.deepEqual(credentials, ["sk-virtual", ...Array(4).fill("Bearer sk-virtual")]);
});

test("ASTARION_LOG_FORMAT=json writes one JSON object per stdout line and drops absent fields", () => {
  const script = `
    const { configureLogs, log } = await import(${JSON.stringify(import.meta.resolve("@astarion/sdk/log"))});
    configureLogs();
    console.log("listo %d", 2);
    console.error(new Error("falló"));
    log("info", "request", { route: "join", gameId: "game_1", userId: undefined, status: 200 });
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, ASTARION_LOG_FORMAT: "json" }, encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  const lines = run.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.ok(lines.every(({ time }) => !Number.isNaN(Date.parse(time))));
  assert.deepEqual(lines.map(({ time, ...rest }) => ({ ...rest, message: rest.message.split("\n")[0] })), [
    { level: "info", message: "listo 2" },
    { level: "error", message: "Error: falló" },
    { level: "info", message: "request", route: "join", gameId: "game_1", status: 200 },
  ]);
});

test("without ASTARION_LOG_FORMAT the console is left as it is", () => {
  const script = `
    const { configureLogs } = await import(${JSON.stringify(import.meta.resolve("@astarion/sdk/log"))});
    configureLogs();
    console.log("listo");
  `;
  const env = { ...process.env };
  delete env.ASTARION_LOG_FORMAT;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.equal(run.stdout, "listo\n");
});
