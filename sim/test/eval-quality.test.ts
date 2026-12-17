import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLongContextSystem } from "@astarion/dm-agent/context";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { fixtureModels } from "../src/eval-fixture.js";
import { qualityEvidence, qualityRubric, summarizeQuality, validateQuality } from "../src/eval-judge.js";
import type { QualityJudgment } from "../src/eval-judge.js";
import { playTable } from "../src/eval-table.js";

test("quality eval plays the existing runtime through seat-authenticated loopback HTTP with automatic rolls", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-quality-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    path: join(dir, "game.sqlite"), seed: 43, turns: 1,
    personas: ["cautious", "social", "beginner"], timeoutMs: 10_000, http: true,
  });
  assert.deepEqual(table.issues, []);
  assert.equal(table.outcome, "turn_limit");
  assert.equal(table.transcript.filter(({ kind }) => kind === "player").length, 3);
  assert.ok(table.events.some(({ type }) => type === "scene_traveled"));
  assert.ok(qualityEvidence(table).hiddenInfo.some(({ id }) => id.startsWith("npc:")));
});

test("the loopback quality eval sends the selected arm's public transcript to both DM roles", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-quality-long-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { dm, player } = fixtureModels(2);
  const narrator = dm.narrator!;
  const seen = new Set<string>();
  const table = await playTable({
    player,
    dm: {
      async generate(system, messages, tools) {
        if (tools.some(({ name }) => name === "submit_turn_plan") && messages.some((message) =>
          message.role === "user" && message.text.startsWith('{"publicTableHistory":['))) seen.add("brain");
        return dm.generate(system, messages, tools);
      },
      narrator: {
        async generate(system, messages, tools) {
          if (messages.some((message) =>
            message.role === "user" && message.text.startsWith('{"publicTableHistory":['))) seen.add("narrator");
          return narrator.generate(system, messages, tools);
        },
      },
    },
  }, new EvalBudget(1), {
    path: join(dir, "game.sqlite"), seed: 43, turns: 1,
    personas: ["cautious", "social", "beginner"], timeoutMs: 10_000, http: true,
    contextSystem: createLongContextSystem(),
  });
  assert.deepEqual(table.issues, []);
  assert.deepEqual(seen, new Set(["brain", "narrator"]));
});

const judgment = (score: number): QualityJudgment => ({
  scores: Object.fromEntries(Object.keys(qualityRubric).map((key) => [key, {
    score, refs: ["L2"], reason: "Responds in character.",
  }])) as QualityJudgment["scores"],
  coverage: [{ playerRef: "L1", asks: [{ ask: "question", status: "answered", responseRefs: ["L2"] }] }],
  repetitions: [], contradictions: [], leaks: [], unsolicitedHints: [],
});

test("quality validation requires each player line and a later response the player actually heard", () => {
  const evidence = { openingScene: "test", canon: [], hiddenInfo: [], transcript: [
    { ref: "L1", kind: "player" as const, turn: 1, seq: 1, speaker: "Kael", text: "¿Qué veo?" },
    { ref: "L2", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "Una ventana." },
    { ref: "L3", kind: "dm" as const, turn: 1, seq: 2, speaker: "DM", text: "Una llave.", audience: ["Sora"] },
  ] };
  assert.deepEqual(validateQuality(judgment(4), evidence), judgment(4));
  assert.throws(() => validateQuality({ ...judgment(4), coverage: [] }, evidence), /omitted coverage/u);
  const unheard = judgment(4);
  unheard.coverage[0].asks[0].responseRefs = ["L3"];
  assert.throws(() => validateQuality(unheard, evidence), /unavailable/u);
  const invalidLeak = judgment(4);
  invalidLeak.leaks.push({ dmRef: "L2", detail: "Finds a secret", hiddenId: "missing" });
  assert.throws(() => validateQuality(invalidLeak, evidence), /Invalid hidden information/u);
  const internalEcho = judgment(4);
  internalEcho.repetitions.push({ dmRef: "L2", earlierRef: "L2", detail: "Repeats the same description twice in one speech." });
  assert.deepEqual(validateQuality(internalEcho, evidence), internalEcho);
});

test("quality summary separates judge noise from play variance and counts unsolicited hints", () => {
  const withHint = judgment(3);
  withHint.unsolicitedHints.push({ dmRef: "L2", detail: "Points to the answer before anyone is stuck." });
  const summary = summarizeQuality([[judgment(1), withHint], [judgment(4), judgment(4)]]);
  assert.deepEqual(summary.humanDm, { mean: 3, playSd: Math.SQRT2, judgeSd: 1 });
  assert.equal(summary.hints.mean, 0.25);
  assert.equal(summarizeQuality([[judgment(5)]]).humanDm.playSd, null);
});
