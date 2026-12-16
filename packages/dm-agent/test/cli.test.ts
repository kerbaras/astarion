import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const mockFetch = `data:text/javascript,${encodeURIComponent(`
  globalThis.fetch = async (url, init) => {
    const { model, reasoning_effort, reasoning, tools, provider } = JSON.parse(init.body);
    const { hostname, pathname } = new URL(url);
    console.log("[modelo]", hostname, model ?? pathname, reasoning?.effort ?? reasoning_effort, Boolean(tools), ...(provider ? [JSON.stringify(provider)] : []));
    if (hostname === "api.openai.com") console.log("[endpoint]", model, pathname);
    const text = "el viento mueve el polvo del camino.";
    if (pathname === "/v1/responses") return Response.json({ status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }] });
    return Response.json(model ? { choices: [{ message: { content: text } }] }
      : { candidates: [{ content: { role: "model", parts: [{ text }] } }] });
  };
`)}`;

test("play defaults to Sol 6.2 low and tool-free Terra low with just the OpenAI key", () => {
  const play = spawnSync(process.execPath, ["--import", mockFetch, cli, "play", "--log", ":memory:"], {
    env: { OPENAI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.2-sol low true$/m);
  assert.match(play.stdout, /^\[endpoint\] gpt-6\.2-sol \/v1\/responses$/m);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.1-terra low false$/m);
  assert.match(play.stdout, /^\[endpoint\] gpt-6\.1-terra \/v1\/chat\/completions$/m);
  assert.match(play.stdout, /^DM> /m);
});

test("play ignores a saved OpenRouter route when both default models use OpenAI", () => {
  for (const savedRoute of ["openai/ultrafast", ""]) {
    const play = spawnSync(process.execPath, ["--import", mockFetch, cli, "play", "--log", ":memory:"], {
      env: { OPENAI_API_KEY: "test", ASTARION_OPENROUTER_PROVIDER: savedRoute },
      encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
    });
    assert.equal(play.status, 0, play.stderr);
    assert.match(play.stdout, /^\[endpoint\] gpt-6\.2-sol \/v1\/responses$/m);
    assert.match(play.stdout, /^\[endpoint\] gpt-6\.1-terra \/v1\/chat\/completions$/m);
  }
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

test("play displays a manual check once its dice and outcome are recorded, without --trace", () => {
  const source = [
    'globalThis.fetch = async (_url, init) => {',
    '  const { tools, contents } = JSON.parse(init.body);',
    '  const first = contents.length === 1 && tools?.[0]?.functionDeclarations.some(({ name }) => name === "request_check");',
    '  const part = first ? { functionCall: { id: "check", name: "request_check", args: {',
    '    playerId: "ana", skill: "supervivencia", dc: 12, reason: "buscar huellas",',
    '  } } } : { text: "el viento mueve el polvo del camino." };',
    '  return Response.json({ candidates: [{ content: { role: "model", parts: [part] } }] });',
    '};',
  ].join("\n");
  const model = "data:text/javascript," + encodeURIComponent(source);
  const play = spawnSync(process.execPath, ["--import", model, cli, "play", "--log", ":memory:", "--provider", "gemini"], {
    env: { GEMINI_API_KEY: "test" },
    encoding: "utf8", input: "Busco huellas.\n/tirar 21\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  const rolls = play.stdout.split("\n").filter((line) => line.startsWith("[tirada]"));
  assert.equal(rolls.length, 1, play.stdout);
  assert.match(rolls[0], /^\[tirada\] Ana · Prueba de Supervivencia: 1d20: 20.* \(20 natural\) vs CD 12 → éxito$/);
  assert.ok(play.stdout.indexOf(rolls[0]) > play.stdout.indexOf("Ana> /tirar 21"));
});

test("--openrouter-provider pins the OpenRouter route and rejects non-OpenRouter providers", () => {
  const play = spawnSync(process.execPath, [
    "--import", mockFetch, cli, "play", "--log", ":memory:",
    "--provider", "openrouter", "--model", "openai/gpt-6.1-sol", "--reasoning-effort", "medium",
    "--openrouter-provider", "openai/ultrafast",
    "--narrator-provider", "openai", "--narrator-model", "gpt-6.1-terra", "--narrator-reasoning-effort", "medium",
  ], {
    env: { OPENROUTER_API_KEY: "test", OPENAI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] openrouter\.ai openai\/gpt-6\.1-sol medium true \{"only":\["openai\/ultrafast"\],"allow_fallbacks":false\}$/m);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.1-terra medium false$/m);

  const openrouterNarrator = spawnSync(process.execPath, [
    "--import", mockFetch, cli, "play", "--log", ":memory:",
    "--provider", "openai", "--model", "gpt-6.1-terra", "--reasoning-effort", "low",
    "--narrator-provider", "openrouter", "--narrator-model", "openai/gpt-6.1-sol", "--narrator-reasoning-effort", "medium",
    "--openrouter-provider", "openai/ultrafast",
  ], {
    env: { OPENROUTER_API_KEY: "test", OPENAI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(openrouterNarrator.status, 0, openrouterNarrator.stderr);
  assert.match(openrouterNarrator.stdout, /^\[modelo\] api\.openai\.com gpt-6\.1-terra low true$/m);
  assert.match(openrouterNarrator.stdout, /^\[modelo\] openrouter\.ai openai\/gpt-6\.1-sol medium false \{"only":\["openai\/ultrafast"\],"allow_fallbacks":false\}$/m);

  const rejected = spawnSync(process.execPath, [
    "--import", mockFetch, cli, "play", "--log", ":memory:",
    "--provider", "gemini", "--openrouter-provider", "openai/ultrafast",
  ], {
    env: { GEMINI_API_KEY: "test" },
    encoding: "utf8", input: "/salir\n", timeout: 5000,
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /--openrouter-provider solo aplica a openrouter/);
});

test("a saved OpenRouter route still pins an explicitly selected OpenRouter brain", () => {
  const play = spawnSync(process.execPath, [
    "--import", mockFetch, cli, "play", "--log", ":memory:",
    "--provider", "openrouter", "--model", "openai/gpt-6.1-sol", "--reasoning-effort", "medium",
  ], {
    env: { OPENROUTER_API_KEY: "test", ASTARION_OPENROUTER_PROVIDER: "openai/ultrafast" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] openrouter\.ai openai\/gpt-6\.1-sol medium true \{"only":\["openai\/ultrafast"\],"allow_fallbacks":false\}$/m);
});
