import assert from "node:assert/strict";
import { test } from "node:test";
import type { DmModel } from "@astarion/brain";
import type { NarratorContextRequest, NarratorContextResult } from "@astarion/brain/context";
import { historyContext, parseJudgment, pickCases } from "../src/narrator-bench.js";

const transcript = {
  enteredAt: 3,
  narration: [{ cursor: 0, seq: 1, text: "La caravana entra al salar." }, { cursor: 1, seq: 3, text: "La aguatera te mira." }],
  players: [
    { afterNarration: 0, afterRoll: 1, playerId: "lu", text: "Le prometo agua a la aguatera." },
    { afterNarration: 1, afterRoll: 3, playerId: "lu", text: "Le doy la cantimplora." },
  ],
  rolls: [],
  names: new Map([["lu", "Lu"]]),
};
const request = {
  transcript, knowledge: { isPublicTranscriptText: () => true }, isPublicText: () => true,
} as unknown as NarratorContextRequest;
const built = {
  narrationContext: { previousScenesSummary: [], currentSceneMessages: [], currentSceneRolls: [] },
} as unknown as NarratorContextResult;
const summaries: string[] = [];
const compactor: DmModel = { generate: async (_system, messages) => {
  summaries.push(messages[0].role === "user" ? messages[0].text : "");
  return { text: "Lu le prometió agua a la aguatera." };
} };

test("full history hands the narrator every public line, scene breaks included", async () => {
  const { narrationContext } = await historyContext("full", built, request, compactor, 1);
  assert.deepEqual(narrationContext?.currentSceneMessages.map(({ text }) => text), [
    "La caravana entra al salar.", "Le prometo agua a la aguatera.", "La aguatera te mira.", "Le doy la cantimplora.",
  ]);
});

test("compaction summarizes what came before this turn and keeps the turn verbatim", async () => {
  const { narrationContext } = await historyContext("compact", built, request, compactor, 1);
  assert.equal(narrationContext?.previousScenesSummary, "Lu le prometió agua a la aguatera.");
  assert.deepEqual(narrationContext?.currentSceneMessages, [{ speaker: "Lu", text: "Le doy la cantimplora." }]);
  assert.doesNotMatch(summaries.at(-1)!, /cantimplora/u);
});

test("no history leaves only what the players just said", async () => {
  const { narrationContext } = await historyContext("none", built, request, compactor, 1);
  assert.deepEqual(narrationContext, {
    previousScenesSummary: [], currentSceneMessages: [{ speaker: "Lu", text: "Le doy la cantimplora." }], currentSceneRolls: [],
  });
});

test("the scene strategy is production's context, untouched", async () => {
  assert.equal(await historyContext("scene", built, request, compactor, 1), built);
});

test("judgments are read with or without the scores wrapper and rejected off the 1-5 scale", () => {
  const scores = { fidelity: 5, voice: 4, craft: 3, agency: 4, economy: 5 };
  assert.deepEqual(parseJudgment(JSON.stringify({ scores, reason: "ok" })), { scores, reason: "ok" });
  assert.deepEqual(parseJudgment("```json\n" + JSON.stringify({ ...scores, razon: "bien" }) + "\n```"), { scores, reason: "bien" });
  assert.equal(parseJudgment(JSON.stringify({ scores: { ...scores, craft: 6 } })), undefined);
  assert.equal(parseJudgment("no"), undefined);
});

test("case sets take the same evenly spread cases on every run", () => {
  const picked = pickCases(["datasets/narrator/eval/cases.jsonl"], 5).map(({ id }) => id);
  assert.equal(new Set(picked).size, 5);
  assert.deepEqual(pickCases(["datasets/narrator/eval/cases.jsonl"], 5).map(({ id }) => id), picked);
});

test("an earlier beat without narration stays history, not part of this turn", async () => {
  const unnarrated = { ...request, transcript: { ...transcript, narration: transcript.narration.slice(0, 1) } } as NarratorContextRequest;
  const { narrationContext } = await historyContext("none", built, unnarrated, compactor, 1);
  assert.deepEqual(narrationContext?.currentSceneMessages, [{ speaker: "Lu", text: "Le doy la cantimplora." }]);
});
