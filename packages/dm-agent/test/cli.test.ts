import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const mockFetch = `data:text/javascript,${encodeURIComponent(`
  globalThis.fetch = async (url, init) => {
    const { model, reasoning_effort, tools } = JSON.parse(init.body);
    console.log("[modelo]", new URL(url).hostname, model ?? new URL(url).pathname, reasoning_effort, Boolean(tools));
    const text = "el viento mueve el polvo del camino.";
    return Response.json(model ? { choices: [{ message: { content: text } }] }
      : { candidates: [{ content: { role: "model", parts: [{ text }] } }] });
  };
`)}`;

test("play sends tool requests to Sol medium and tool-free narration to Terra low by default", () => {
  const play = spawnSync(process.execPath, ["--import", mockFetch, cli, "play", "--log", ":memory:"], {
    env: { OPENROUTER_API_KEY: "test", OPENAI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] openrouter\.ai openai\/gpt-6\.1-sol medium true$/m);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.1-terra low false$/m);
  assert.match(play.stdout, /^DM> /m);
});

test("--provider gemini uses Flash-Lite for both roles without requiring either default key", () => {
  const play = spawnSync(process.execPath, ["--import", mockFetch, cli, "play", "--log", ":memory:", "--provider", "gemini"], {
    env: { GEMINI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] generativelanguage\.googleapis\.com \/v1beta\/models\/gemini-3\.1-flash-lite:generateContent undefined true$/m);
  assert.match(play.stdout, /^\[modelo\] generativelanguage\.googleapis\.com \/v1beta\/models\/gemini-3\.1-flash-lite:generateContent undefined false$/m);
});
