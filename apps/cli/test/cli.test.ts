import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { hostLangfuseEnv } from "../src/host-defaults.js";
import { createGameServer } from "@astarion/api/serve";
import { gameLink, linkGameId } from "@astarion/api/game-link";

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

test("play defaults to Sol 6.2 medium for the Brain and the tool-free Narrator with just the OpenAI key", () => {
  const play = spawnSync(process.execPath, ["--import", mockFetch, cli, "play", "--log", ":memory:"], {
    env: { OPENAI_API_KEY: "test" },
    encoding: "utf8", input: "Miro alrededor.\n/salir\n", timeout: 5000,
  });
  assert.equal(play.status, 0, play.stderr);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.2-sol medium true$/m);
  assert.match(play.stdout, /^\[endpoint\] gpt-6\.2-sol \/v1\/responses$/m);
  assert.match(play.stdout, /^\[modelo\] api\.openai\.com gpt-6\.2-sol medium false$/m);
  assert.doesNotMatch(play.stdout, /gpt-6\.1-terra/);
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
    assert.doesNotMatch(play.stdout, /openrouter\.ai/);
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

test("host starts from saved model and Langfuse settings with a fresh private log", { timeout: 30_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "astarion-host-"));
  const settings = join(home, ".astarion");
  mkdirSync(settings);
  const config = join(settings, "host.env");
  writeFileSync(config, [
    "ASTARION_PROVIDER=openrouter", "ASTARION_MODEL=openai/gpt-6.1-sol",
    "ASTARION_REASONING_EFFORT=medium", "ASTARION_OPENROUTER_PROVIDER=openai/ultrafast",
    "ASTARION_NARRATOR_PROVIDER=openai", "ASTARION_NARRATOR_MODEL=gpt-6.1-terra",
    "ASTARION_NARRATOR_REASONING_EFFORT=medium",
  ].join("\n"));
  const publicKey = "pk-lf-fixture";
  const secretKey = "sk-lf-fixture";
  writeFileSync(join(settings, "langfuse.env"),
    `LANGFUSE_INIT_PROJECT_PUBLIC_KEY=${publicKey}\nLANGFUSE_INIT_PROJECT_SECRET_KEY=${secretKey}\n`, { mode: 0o600 });
  const env = {
    HOME: home, USERPROFILE: home, OPENAI_API_KEY: "test", OPENROUTER_API_KEY: "test",
    GEMINI_API_KEY: "test", ASTARION_GAME_PASSWORD: "test-fixture-only",
  };
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address() as { port: number };
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  async function start(args: string[] = [], override: NodeJS.ProcessEnv = {}) {
    const child = spawn(process.execPath, [cli, "host", "--port", String(port), ...args], {
      env: { ...env, ...override }, stdio: ["ignore", "pipe", "pipe"],
    });
    let resolve!: (output: string) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
    const timer = setTimeout(() => reject(new Error("host did not start")), 2500);
    let startup = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      startup += chunk;
      if (/^Invitación: .*\/p\/[A-Za-z0-9_-]{22}\/\n/m.test(startup)) resolve(startup);
    });
    child.stderr.on("data", (chunk) => { errors += chunk; });
    const exited = once(child, "exit");
    void exited.then(([code]) => reject(new Error(`host exited (${code}): ${errors}`)), reject);
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      child.kill();
      await exited;
    }
  }
  try {
    const first = await start();
    assert.match(first, /Director: openrouter\/openai\/gpt-6\.1-sol \[openai\/ultrafast\] \(medium\); narrador: openai\/gpt-6\.1-terra \(medium\)/);
    assert.ok(first.includes(config));
    assert.match(first, /^Langfuse: http:\/\/127\.0\.0\.1:3000$/m);
    for (const secret of [publicKey, secretKey]) assert.ok(!first.includes(secret));
    assert.match(first, /^Partidas nuevas: runtime 2 \(kit canon-demo v2\), semilla nueva por partida\.$/m);
    const second = await start(["--reasoning-effort", "low"]);
    assert.match(second, /\[openai\/ultrafast\] \(low\); narrador: openai\/gpt-6\.1-terra \(medium\)/);
    const legacy = await start(["--runtime", "1", "--seed", "7"]);
    assert.match(legacy, /^Partidas nuevas: runtime 1 \(legado\), semilla 7\.$/m);
    const logs = join(home, ".local", "state", "astarion-demo");
    const files = readdirSync(logs).filter((name) => name.endsWith(".jsonl"));
    assert.equal(files.length, 3);
    if (process.platform !== "win32") assert.ok(files.every((name) => (statSync(join(logs, name)).mode & 0o777) === 0o600));

    const kit = JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url), "utf8"));
    for (const option of ["env", "flag"]) {
      const id = `external_${option}`;
      const kitPath = join(home, `${id}.private.json`);
      const dataDir = join(home, id);
      writeFileSync(kitPath, JSON.stringify({ ...kit, id }));
      const args = option === "flag" ? ["--kit", kitPath] : [];
      const output = await start(["--data-dir", dataDir, ...args], {
        ASTARION_KIT_PATH: option === "env" ? kitPath : "ignored-relative-path",
      });
      assert.ok(output.includes(`runtime 2 (kit ${id} v2)`));
      const file = readdirSync(dataDir).find((name) => /^game_[a-f0-9]{32}\.sqlite$/u.test(name));
      assert.ok(file);
      const canon = new SqliteCanonLog(join(dataDir, file), undefined, { readOnly: true });
      try {
        const header = canon.read()[0];
        assert.equal(header?.type === "run_started" && header.payload.campaignId, id);
      } finally {
        canon.close();
      }
    }

    const mesaDir = join(home, "mesa");
    mkdirSync(mesaDir);
    writeFileSync(join(mesaDir, "index.html"), "<title>Mesa</title>");
    const seatDataDir = join(home, "seat-game");
    const seated = await start(["--data-dir", join(home, "shared-game"), "--seats", "4"], { ASTARION_MESA_DIR: mesaDir });
    assert.equal(seated.match(/^Invitación: .*\/p\/[A-Za-z0-9_-]{22}\/$/gm)?.length, 1);
    assert.doesNotMatch(seated, /#seat=/);
    const oldHost = createGameServer({ async generate() { assert.fail("No generation expected"); } }, {
      dataDir: seatDataDir, timeoutMs: 2_000, hostToken: "test", audit() {},
    });
    const { gameId } = oldHost.createLobby(4, 2, undefined, true);
    await oldHost.close();
    const resume = ["--data-dir", seatDataDir, "--resume-game", gameLink(gameId).slice(3, -1)];
    const db = new DatabaseSync(join(seatDataDir, `${gameId}.sqlite`));
    const readCheckpoint = () => db.prepare("SELECT checkpoint FROM hosted_game WHERE id = 1").get()!.checkpoint as string;
    db.prepare("UPDATE hosted_game SET checkpoint = json_set(checkpoint, '$.phase', 'waiting', '$.turn', 2) WHERE id = 1").run();
    const beforeRejectedResume = readCheckpoint();
    await assert.rejects(start(resume), /--resume-game requiere ASTARION_MESA_DIR para una mesa con enlaces de asiento/);
    try { assert.equal(readCheckpoint() === beforeRejectedResume, true, "reject before resume writes a recap"); }
    finally { db.close(); }
    const resumed = await start(resume, { ASTARION_MESA_DIR: mesaDir });
    assert.ok(resumed.includes(`Invitación: http://127.0.0.1:${port}${gameLink(gameId)}\n`));
    assert.doesNotMatch(resumed, /#seat=/);

    const legacyDataDir = join(home, "legacy-game");
    const legacyStartup = await start(["--data-dir", legacyDataDir]);
    const legacyCode = /\/p\/([A-Za-z0-9_-]{22})\//.exec(legacyStartup)?.[1];
    const legacyGameId = legacyCode && linkGameId(legacyCode);
    assert.ok(legacyGameId);
    const legacyCanon = join(legacyDataDir, `${legacyGameId}.sqlite`);
    const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(process.argv[1]);
      db.exec("PRAGMA journal_mode=DELETE; PRAGMA cache_size=2; BEGIN IMMEDIATE");
      db.exec("UPDATE hosted_game SET checkpoint = json_set(checkpoint, '$.phase', 'waiting', '$.turn', 2)");
      db.exec("CREATE TABLE spill (bytes BLOB); INSERT INTO spill VALUES (zeroblob(1000000))");
      process.kill(process.pid, "SIGKILL");
    `, legacyCanon]);
    assert.equal(crash.signal, "SIGKILL");
    assert.ok(existsSync(`${legacyCanon}-journal`));
    assert.match(await start(["--data-dir", legacyDataDir, "--resume-game", legacyGameId]), /Invitación:/);

    const explicit = { LANGFUSE_HOST: "http://127.0.0.1:4000" };
    assert.deepEqual(hostLangfuseEnv(explicit, home), explicit);
    assert.deepEqual(hostLangfuseEnv({}, home), {
      LANGFUSE_HOST: "http://127.0.0.1:3000", LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey,
    });
    const cleanHome = join(home, "compose");
    mkdirSync(cleanHome);
    const compose = await start([], { HOME: cleanHome, USERPROFILE: cleanHome, ASTARION_PROVIDER: "" });
    assert.match(compose, /Director: openai\/gpt-6\.2-sol \(medium\); narrador: openai\/gpt-6\.2-sol \(medium\)/);
    assert.match(compose, /^OpenAI: modo Fast \(service_tier priority\) para responder antes\.$/m);
    const standard = await start(["--service-tier", "default"], { HOME: cleanHome, USERPROFILE: cleanHome, ASTARION_PROVIDER: "" });
    assert.doesNotMatch(standard, /modo Fast/);
    const withoutFastRate = await start(["--provider", "openai", "--cap-usd", "1"], { HOME: cleanHome, USERPROFILE: cleanHome, ASTARION_PROVIDER: "" });
    assert.match(withoutFastRate, /Director: openai\/gpt-4\.1-mini; narrador: openai\/gpt-4\.1-mini/);
    assert.doesNotMatch(withoutFastRate, /modo Fast/);
    const envSwitch = await start([], { ASTARION_PROVIDER: "gemini" });
    assert.match(envSwitch, /Director: gemini\/gemini-3\.1-flash-lite; narrador: openai\/gpt-6\.1-terra \(medium\)/);
    const narratorSwitch = await start(["--narrator-provider", "gemini", "--narrator-model", "gemini-3.1-flash-lite"]);
    assert.match(narratorSwitch, /\[openai\/ultrafast\] \(medium\); narrador: gemini\/gemini-3\.1-flash-lite$/m);
    const flagsWin = await start(["--provider", "openai", "--model", "gpt-6.2-sol"], {
      ASTARION_PROVIDER: "openrouter", ASTARION_REASONING_EFFORT: "high",
      ASTARION_NARRATOR_PROVIDER: "gemini", ASTARION_NARRATOR_MODEL: "gemini-3.1-flash-lite",
    });
    assert.match(flagsWin, /Director: openai\/gpt-6\.2-sol; narrador: gemini\/gemini-3\.1-flash-lite$/m);
    writeFileSync(config, [
      "ASTARION_PROVIDER=openai", "ASTARION_NARRATOR_MODEL=gpt-6.1-terra", "ASTARION_NARRATOR_REASONING_EFFORT=medium",
    ].join("\n"));
    const inferredSwitch = await start(["--provider", "gemini", "--narrator-model", "gemini-other"]);
    assert.match(inferredSwitch, /Director: gemini\/gemini-3\.1-flash-lite; narrador: gemini\/gemini-other$/m);
    const effortHome = join(home, "effort");
    mkdirSync(join(effortHome, ".astarion"), { recursive: true });
    writeFileSync(join(effortHome, ".astarion", "host.env"), "ASTARION_REASONING_EFFORT=medium\n");
    for (const { args, override, expected } of [
      {
        args: ["--narrator-provider", "gemini"],
        override: { HOME: cleanHome, USERPROFILE: cleanHome, ASTARION_NARRATOR_MODEL: "gemini-custom" },
        expected: /Director: openai\/gpt-6\.2-sol \(medium\); narrador: gemini\/gemini-custom$/m,
      },
      {
        args: ["--provider", "gemini"],
        override: { HOME: cleanHome, USERPROFILE: cleanHome, ASTARION_NARRATOR_MODEL: "gemini-custom" },
        expected: /Director: gemini\/gemini-3\.1-flash-lite; narrador: gemini\/gemini-custom$/m,
      },
      {
        args: ["--narrator-provider", "openai"],
        override: { ASTARION_PROVIDER: "gemini" },
        expected: /Director: gemini\/gemini-3\.1-flash-lite; narrador: openai\/gpt-6\.1-terra \(medium\)$/m,
      },
      {
        args: ["--provider", "gemini"],
        override: { HOME: effortHome, USERPROFILE: effortHome },
        expected: /Director: gemini\/gemini-3\.1-flash-lite; narrador: gemini\/gemini-3\.1-flash-lite$/m,
      },
    ]) {
      assert.match(await start(args, override), expected);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("host validates both capped models before creating a spend ledger", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-invalid-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, USERPROFILE: dir, OPENAI_API_KEY: "test", GEMINI_API_KEY: "test" };
  for (const [args, error] of [
    [["--provider", "gemini"], /requiere modelos oficiales de OpenAI/],
    [["--narrator-provider", "gemini", "--narrator-model", "gemini-test"], /requiere modelos oficiales de OpenAI/],
    [["--provider", "openai", "--model", "unpriced-model"], /No standard rate for unpriced-model/],
    [["--provider", "openai", "--model", "unpriced-model", "--service-tier", "priority"], /No priority rate for unpriced-model/],
    [["--service-tier", "ultrafast"], /^Uso: pnpm dm/m],
  ] as const) {
    const dataDir = join(dir, "games");
    const result = spawnSync(process.execPath, [
      cli, "host", "--log", join(dir, "audit.jsonl"), "--data-dir", dataDir, "--cap-usd", "100", ...args,
    ], { env, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.ok(!existsSync(dataDir));
  }
});

test("serve rejects a relative or invalid external kit before creating game data", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-invalid-kit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const invalid = join(dir, "invalid.private.json");
  const kit = JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url), "utf8"));
  kit.kit.topologies[0].entrySceneId = "missing";
  writeFileSync(invalid, JSON.stringify(kit));
  const log = join(dir, "audit.jsonl");
  for (const [path, expected] of [
    ["relative.private.json", /ASTARION_KIT_PATH requires an absolute kit path/],
    [invalid, /Could not load adventure kit from ASTARION_KIT_PATH .*Invalid campaign package/],
  ] as const) {
    const result = spawnSync(process.execPath, [cli, "serve", "--log", log], {
      env: { ASTARION_KIT_PATH: path }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
    assert.ok(!existsSync(log) && !existsSync(`${log}.games`));
  }
});

test("host and serve reject external kits with runtime 1 before loading the file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-legacy-kit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "audit.jsonl");
  const kit = join(dir, "missing.private.json");
  for (const command of ["host", "serve"]) {
    for (const option of ["--kit", "ASTARION_KIT_PATH"]) {
      const args = option === "--kit" ? ["--kit", kit] : [];
      const env = option === "ASTARION_KIT_PATH" ? { ASTARION_KIT_PATH: kit } : {};
      const result = spawnSync(process.execPath, [cli, command, "--log", log, "--runtime", "1", ...args], {
        env: { ...env, HOME: dir, USERPROFILE: dir }, encoding: "utf8", timeout: 5000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.stderr.includes(`${option} requiere runtime 2; no se puede usar con --runtime 1.`), result.stderr);
      assert.ok(!existsSync(log) && !existsSync(`${log}.games`));
    }
  }
});

test("host and serve reject gm-long-qdrant with runtime 1 before starting a game", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-context-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "host.jsonl");
  for (const command of ["host", "serve"]) {
    const result = spawnSync(process.execPath, [cli, command, "--log", log, "--runtime", "1", "--context", "gm-long-qdrant"], {
      env: { HOME: dir, USERPROFILE: dir }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /--context gm-long-qdrant requiere runtime 2; no se puede usar con --runtime 1\./u);
    assert.ok(!existsSync(log) && !existsSync(`${log}.games`));
  }
});
