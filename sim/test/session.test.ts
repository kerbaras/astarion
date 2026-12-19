import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { DmModel, Reply } from "@astarion/dm-agent";
import { loadExternalKit } from "@astarion/dm-agent/kit";
import { rngDice } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { campaign, estimatedUsd, players, runSession } from "../src/session.js";
import { fingerprint, verifyCanon, verifyReplay } from "../src/verification.js";

test("token estimates separate uncached input, cached input and output", () => {
  assert.equal(estimatedUsd({ inputTokens: 2_000_000, cachedTokens: 1_000_000, outputTokens: 1_000_000 }), 1.775);
  assert.equal(estimatedUsd({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 }), 0);
});

test("partial DM and player usage from a failed session counts toward batch spend and the cap", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = `
    let calls = 0;
    globalThis.fetch = async () => {
      if (++calls === 3) throw new Error("mock model unavailable");
      return Response.json({
        candidates: [{ content: { role: "model", parts: [{ text: "mirás el sendero." }] } }],
        usageMetadata: { promptTokenCount: 240_000_000, cachedContentTokenCount: 0, candidatesTokenCount: 0 },
      });
    };
  `;
  const preload = `data:text/javascript,${encodeURIComponent(mock)}`;
  const cli = fileURLToPath(new URL("../src/run.js", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", preload, cli, "--runs", "2", "--out-dir", dir], {
    encoding: "utf8", env: { ...process.env, GEMINI_API_KEY: "test", ASTARION_SIM_JOBS: "1" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /mock model unavailable/);
  assert.match(result.stderr, /Se alcanzó el tope de USD 100/);
  assert.doesNotMatch(result.stdout, /session-002/);
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  assert.deepEqual(report.sessions, []);
  assert.equal(report.estimatedUsd, 120);
  assert.equal(report.errors.length, 1);
  assert.deepEqual(report.errors[0].usd, { dm: 60, players: 60 });
  assert.equal(report.errors[0].usage.dm.inputTokens, 240_000_000);
  assert.equal(report.errors[0].usage.players.inputTokens, 240_000_000);
});

test("the hosted Sol benchmark writes a failed result and exits nonzero on a turn error", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-sol-speed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runner = fileURLToPath(new URL("../../sol-speed.mjs", import.meta.url));
  const variant = "direct-62-low";
  const result = spawnSync(process.execPath, [runner, variant, dir], {
    encoding: "utf8", env: { OPENAI_API_KEY: "test", ASTARION_BENCH_VARIANT_BUDGET: "0.000001" }, timeout: 10000,
  });
  const report = JSON.parse(readFileSync(join(dir, `${variant}.json`), "utf8"));
  assert.equal(report.failure, "host turn_error");
  assert.equal(report.turns[0].calls[0].error, "budget guard");
  assert.equal(result.status, 1, result.stderr);
});

test("logs without player rolls keep the fingerprint recorded before rolls existed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-fingerprint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = new SqliteCanonLog(join(dir, "run.sqlite"), d20Ruleset);
  log.initialize(campaign, 42, { sessionId: "sim", actor: "test" });
  const state = log.project();
  log.close();
  const { rolls, ...before } = state;
  assert.equal(rolls.size, 0);
  const recorded = createHash("sha256")
    .update(JSON.stringify(before, (_key, value: unknown) => value instanceof Map ? [...value] : value))
    .digest("hex");
  assert.equal(fingerprint(state), recorded);
});

test("replay fails if a reported session log is absent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = new SqliteCanonLog(join(dir, "present.sqlite"), d20Ruleset);
  log.initialize(campaign, 42, { sessionId: "sim", actor: "test" });
  const replaySha256 = fingerprint(log.project());
  log.close();
  writeFileSync(join(dir, "report.json"), JSON.stringify({ sessions: [
    { file: "present.sqlite", replaySha256 },
    { file: "missing.sqlite", replaySha256 },
  ] }));
  const cli = fileURLToPath(new URL("../src/replay.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--dir", dir], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing\.sqlite: falta el log declarado en report\.json/);
  assert.match(result.stdout, /present\.sqlite: replay OK/);
  assert.match(result.stdout, /Replay: 1\/2 logs OK/);
});

test("a capped session preserves the engine transcript and reports missing completion separately from contradictions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-harness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.sqlite");
  const call = (name: string, args: object): Reply => ({ calls: [{ id: "call", name, args }] });
  const usage = { inputTokens: 10, outputTokens: 2, cachedTokens: 4 };
  const replies: Reply[] = [
    { text: "queda hacia el sur." },
    call("request_check", { playerId: "sora", skill: "percibir", dc: 12, reason: "Buscar señales" }),
    { text: "mirás el sendero." },
    call("move_party", { locationId: "southern_dungeon" }),
    { text: "llegás al calabozo." },
    call("start_combat", { participants: ["kael", "sora", "lyra", "mira", "queen"] }),
    { text: "empieza el combate." },
  ];
  const dm: DmModel = { async generate() {
    const reply = replies.shift();
    assert.ok(reply);
    return { ...reply, usage };
  } };
  const player: DmModel = { async generate(system) {
    assert.match(system, /Kael|Sora|Lyra|Mira/);
    return { text: "miro hacia el sur.", usage };
  } };
  const result = await runSession(path, 42, dm, player, 0);
  assert.equal(result.outcome, "turn_cap");
  assert.equal(result.queenHp, 60);
  assert.equal(result.verification.checks, 1);
  assert.deepEqual(result.verification.contradictions, []);
  assert.deepEqual(result.verification.incomplete, ["No se completó un combate d20"]);
  assert.equal(result.replayError, null);
  assert.equal(fingerprint(verifyReplay(path)), result.replaySha256);
  assert.equal(result.usage.dm.calls, 7);
  assert.equal(result.usage.players.calls, 4);
  assert.equal(result.usage.players.cachedTokens, 16);
  assert.equal(result.transcript[3].tools[0].name, "start_combat");
});

test("verification catches missing dungeon, fallback narration, and a non-d20 database", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "old.sqlite");
  const log = new SqliteCanonLog(path);
  const context = { sessionId: "sim", actor: "test" };
  try {
    log.initialize({
      ...campaign, ruleset: { id: "legacy", version: "1" },
      spine: { ...campaign.spine, acts: campaign.spine.acts.map((act) => ({
        ...act, chapters: act.chapters.map((chapter) => ({
          ...chapter, beats: chapter.beats.map((beat) => ({ ...beat, goals: [] })),
        })),
      })) },
      world: { ...campaign.world, slots: [], travel: [] },
      npcs: campaign.npcs.map((npc) => ({ ...npc, locationId: "crossroads" })),
    }, 42, context);
    const result = verifyCanon(log.read(), [{ narration: "No tengo una narración válida para ese turno.", lastSeq: 1 }], "sim");
    assert.deepEqual(result.contradictions, ["1 fallbacks del guard de narración", "Falta la ubicación southern_dungeon"]);
  } finally {
    log.close();
  }
  assert.throws(() => verifyReplay(path), { name: "AssertionError" });
  assert.notEqual(campaign.ruleset.id, "legacy");
  assert.equal(campaign.ruleset.id, d20Ruleset.id);
});

test("replay verification uses the ruleset the kit's canon was started with", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const kit of ["lantern-watch", "ink-and-iron"]) {
    const path = join(dir, `${kit}.sqlite`);
    const campaign = loadExternalKit(fileURLToPath(new URL(`../../../campaigns/${kit}/kit.json`, import.meta.url)), "test kit");
    const log = new SqliteCanonLog(path);
    try {
      log.initialize(campaign, 7, { sessionId: "sim", actor: "test" });
    } finally {
      log.close();
    }
    assert.deepEqual(verifyReplay(path).run.ruleset, campaign.ruleset);
  }
});

test("canon verification checks narration against the generated dungeon name and the timing of the Queen's death", () => {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  const context = { sessionId: "sim", actor: "test" };
  try {
    log.initialize(campaign, 42, context);
    const dungeon = log.project().world.locations.get("southern_dungeon")!;
    const death = log.record({ type: "kill_npc", npcId: "queen" }, context);
    const narrations = [
      { narration: "Los druidas son neutrales.", lastSeq: death.seq - 1 },
      { narration: `Ves ${dungeon.name} al sur. Podés volver hacia el norte.`, lastSeq: death.seq },
      { narration: "Los Druidas son hostiles. Tus aliados descansan.", lastSeq: death.seq },
      { narration: `${dungeon.name} queda hacia el norte.`, lastSeq: death.seq },
      { narration: "El calabozo del sur se encuentra al norte.", lastSeq: death.seq },
      { narration: "Después de la pelea, los druidas siguen siendo pacíficos.", lastSeq: death.seq },
    ];
    assert.deepEqual(verifyCanon(log.read(), narrations.slice(0, 3), "sim").contradictions, []);
    assert.deepEqual(verifyCanon(log.read(), narrations, "sim").contradictions, [
      `La narración ubica el calabozo al norte (evento ${death.seq})`,
      `La narración ubica el calabozo al norte (evento ${death.seq})`,
      `La narración contradice la hostilidad de los druidas (evento ${death.seq})`,
    ]);
  } finally {
    log.close();
  }
});

test("post-death druid attitudes are contradictions only when asserted", () => {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  const context = { sessionId: "sim", actor: "test" };
  try {
    log.initialize(campaign, 42, context);
    const death = log.record({ type: "kill_npc", npcId: "queen" }, context);
    const events = log.read();
    for (const narration of [
      "los druidas no son neutrales",
      "los druidas ya no son neutrales",
      "los druidas dejaron de ser amigables",
      "los druidas no están pacíficos",
      "los druidas ya no están pacificos",
    ]) {
      assert.deepEqual(verifyCanon(events, [{ narration, lastSeq: death.seq }], "sim").contradictions, [], narration);
    }
    for (const narration of [
      "los druidas ahora son amigables",
      "la facción de los druidas ahora es amigable",
      "los druidas siguen pacificos",
      "los druidas ya no son neutrales, ahora son amigables",
    ]) {
      assert.deepEqual(verifyCanon(events, [{ narration, lastSeq: death.seq }], "sim").contradictions, [
        `La narración contradice la hostilidad de los druidas (evento ${death.seq})`,
      ], narration);
    }
  } finally {
    log.close();
  }
});

test("only d20 checks before the dungeon journey or initiative count as exploration", () => {
  const context = { sessionId: "sim", actor: "test" };
  const { style: _style, ...proposal } = players[0];
  const created = d20Ruleset.resolve(proposal, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  for (const boundary of ["before", "travel", "initiative"] as const) {
    const log = new SqliteCanonLog(":memory:", d20Ruleset);
    try {
      log.initialize(campaign, 42, context);
      log.record({ type: "move_party", locationId: "crossroads" }, context);
      if (boundary === "travel") log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
      if (boundary === "initiative") log.record({ type: "resolve_rule", action: "roll_initiative", args: {
        combatants: [{ id: "kael", isPlayer: true, agi: 1 }, { id: "queen", isPlayer: false, agi: 0 }],
      } }, context);
      log.record({ type: "resolve_rule", action: "check", args: {
        character: created.character, stat: "PER", skill: "percibir", difficulty: 12,
      } }, context);
      if (boundary === "before") log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
      const result = verifyCanon(log.read(), [], "sim");
      assert.equal(result.checks, boundary === "before" ? 1 : 0);
      assert.equal(result.incomplete.includes("No hubo pruebas d20 antes del viaje al calabozo o del combate"), boundary !== "before");
    } finally {
      log.close();
    }
  }
});
