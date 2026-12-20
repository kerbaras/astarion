import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { EvalBudget, EvalStop } from "@astarion/brain/request-budget";
import { callKind, parseGameJudgment, recordingNarrator, SharedSpend, summarize, turnRecords } from "../src/narrator-games.js";
import type { GameRecord, GamesConfig, NarratorCall } from "../src/narrator-games.js";

const narration = "Sos el narrador de Astarion, una mesa de rol.";
const storyteller = "Sos el Storyteller de Astarion respondiendo una consulta.";

test("the recording Narrator files drafts, tool rounds and consults under the turn being played", async () => {
  const calls: NarratorCall[] = [];
  let turn = 2;
  const model = recordingNarrator({ generate: async () => ({ text: "{}", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01 } }) },
    { provider: "openrouter", model: "x/y", reasoning: { effort: "low" } }, () => turn, calls);
  await model.generate(narration, [{ role: "user", text: '{"beats":[1]}' }], []);
  await model.generate(narration, [{ role: "user", text: '{"beats":[1]}' },
    { role: "tool", call: { id: "c1", name: "t", args: {} }, result: {} }], []);
  turn = 3;
  await model.generate(storyteller, [{ role: "user", text: "consulta" }], []);
  assert.deepEqual(calls.map(({ turn, kind, draft, facts, usd }) => ({ turn, kind, draft, facts, usd })), [
    { turn: 2, kind: "narration", draft: true, facts: '{"beats":[1]}', usd: 0.01 },
    { turn: 2, kind: "narration", draft: false, facts: undefined, usd: 0.01 },
    { turn: 3, kind: "storyteller", draft: false, facts: undefined, usd: 0.01 },
  ]);
  assert.equal(callKind("Revisá el texto final"), "other");
  const failing = recordingNarrator({ generate: async () => { throw new Error("timeout"); } },
    { provider: "openrouter", model: "x/y", reasoning: { effort: "low" } }, () => turn, calls);
  await assert.rejects(failing.generate(narration, [{ role: "user", text: "{}" }], []));
  assert.deepEqual(calls.at(-1), { ...calls.at(-1), turn: 3, kind: "narration", draft: true, usd: 0 },
    "a draft that fails still counts, so its turn is judged on the fallback the table heard");
  const capped = recordingNarrator({ generate: async () => { throw new EvalStop("spend_cap", "cap"); } },
    { provider: "openrouter", model: "x/y", reasoning: { effort: "low" } }, () => turn, calls);
  await assert.rejects(capped.generate(narration, [{ role: "user", text: "{}" }], []));
  assert.equal(calls.at(-1)?.capped, true, "a draft the spend cap stopped marks its game for replay");
  await assert.rejects(capped.generate(storyteller, [{ role: "user", text: "consulta" }], []));
  assert.equal(calls.at(-1)?.capped, undefined, "a Storyteller refresh after the recap changes no turn the table played");
});

const game = (arm: string, number: number, heard: string): GameRecord => ({
  arm, game: number, seed: 1, outcome: "turn_limit", issues: [], narrationFallbacks: 0, canonContradictions: 0,
  usd: { brain: 0.2, narrator: 0.04 },
  timings: [{ turn: 1, tableWaitMs: 0, processingMs: 0, firstRecapMs: 1, fullTurnMs: 4000 },
    { turn: 2, tableWaitMs: 0, processingMs: 0, firstRecapMs: 1, fullTurnMs: 6000 }],
  transcript: [
    { ref: "L1", turn: 0, seq: 0, kind: "dm", speaker: "DM", text: "Llueve en la plaza." },
    { ref: "L2", turn: 1, seq: 0, kind: "player", speaker: "Kael", text: "Miro el tablón." },
    { ref: "L3", turn: 1, seq: 0, kind: "dm", speaker: "DM", text: heard },
    { ref: "L4", turn: 1, seq: 0, kind: "dm", speaker: "DM", text: "Solo vos ves la nota.", audience: ["Kael"] },
    { ref: "L5", turn: 2, seq: 0, kind: "player", speaker: "Kael", text: "Espero." },
    { ref: "L6", turn: 2, seq: 0, kind: "dm", speaker: "DM", text: "Pasa el tiempo." },
  ],
  calls: [
    { turn: 1, kind: "narration", draft: true, facts: '{"beat":"tablón"}', ms: 1500, usd: 0.01 },
    { turn: 1, kind: "narration", draft: true, facts: '{"beat":"tablón"}', ms: 500, usd: 0.01 },
    { turn: 1, kind: "storyteller", draft: false, ms: 900, usd: 0.02 },
  ],
});

test("a turn record holds its sealed facts once, the public lines before it and everything the table heard", () => {
  const [record, ...rest] = turnRecords(game("a", 1, "El tablón cruje."));
  assert.equal(rest.length, 0, "a turn the Narrator never voiced is not judged");
  assert.deepEqual(record.facts, [{ beat: "tablón" }]);
  assert.deepEqual(record.before, ["DM: Llueve en la plaza.", "Kael: Miro el tablón."]);
  assert.equal(record.heard, "DM: El tablón cruje.\nDM (solo Kael): Solo vos ves la nota.");
  assert.equal(record.drafts, 2);
  assert.equal(record.narratorMs, 2000);
});

test("on a combat turn the engine's prompt and the player's action are context, not what the Narrator is judged on", () => {
  const combat = game("a", 1, "El golpe resuena.");
  combat.transcript.splice(1, 0, { ref: "L0", turn: 1, seq: 0, kind: "dm", speaker: "DM", text: "¿Qué hacés, Kael?" });
  const [record] = turnRecords(combat);
  assert.deepEqual(record.before, ["DM: Llueve en la plaza.", "DM: ¿Qué hacés, Kael?", "Kael: Miro el tablón."]);
  assert.equal(record.heard, "DM: El golpe resuena.\nDM (solo Kael): Solo vos ves la nota.");
});

test("a table notice after the recap does not hide the recap from the judges", () => {
  const noticed = game("a", 1, "El tablón cruje.");
  noticed.transcript.splice(3, 0, { ref: "T1", turn: 1, seq: 0, kind: "table", speaker: "Mesa", text: "Kael pide una aclaración." });
  assert.equal(turnRecords(noticed)[0].heard, "DM: El tablón cruje.\nDM (solo Kael): Solo vos ves la nota.");
});

test("the report ranks only turns and games every judge scored, with spend and time per turn", () => {
  const config = { judges: [{ id: "j1" }, { id: "j2" }], arms: [{ id: "a", narrator: { model: "m" } }] } as unknown as GamesConfig;
  const games = [game("a", 1, "Uno."), game("a", 2, "Dos.")];
  const [first, second] = games.map((g) => turnRecords(g)[0]);
  const scores = (n: number) => ({ fidelity: n, voice: n, craft: n, agency: n, economy: n });
  const key = (record: typeof first) => JSON.stringify({ facts: record.facts, before: record.before, heard: record.heard });
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const turnJudgments = [
    { key: hash(key(first)), judge: "j1", scores: scores(4), reason: "" },
    { key: hash(key(first)), judge: "j2", scores: scores(5), reason: "" },
    { key: hash(key(second)), judge: "j1", scores: scores(3), reason: "" },
  ];
  const [row] = summarize(config, games, turnJudgments, []);
  assert.equal(row.judgedTurns, 1);
  assert.equal(row.turnScore, 22.5);
  assert.equal(row.turnScoreSe, undefined);
  assert.ok(Math.abs(row.usdPerTurn! - 0.12) < 1e-9);
  assert.ok(Math.abs(row.narratorUsdPerTurn! - 0.04 / 2) < 1e-9);
  assert.equal(row.narratorSecP50, 2);
  assert.equal(row.gameScore, undefined);
});

test("game judgments need every axis as a 1-5 integer", () => {
  const scores = { continuity: 4, variety: 3, pacing: 5, agency: 4, immersion: 4 };
  assert.deepEqual(parseGameJudgment(`ok ${JSON.stringify({ scores, reason: "bien" })}`), { scores, reason: "bien" });
  assert.equal(parseGameJudgment(JSON.stringify({ scores: { ...scores, variety: 6 } })), undefined);
});

test("games running side by side share one cap", () => {
  const spend = new SharedSpend(1, 0.5);
  const budgets = [new EvalBudget(1, spend), new EvalBudget(1, spend)];
  assert.equal(spend.reserve(0.4), true);
  assert.equal(spend.reserve(0.2), false);
  spend.settle(-0.3);
  assert.equal(spend.exhausted(), false);
  assert.ok(budgets.every((budget) => budget.capUsd === 1));
});
