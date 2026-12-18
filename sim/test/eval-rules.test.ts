import assert from "node:assert/strict";
import { test } from "node:test";
import { rulesTextFor } from "@astarion/dm-agent/rules-index";
import { firstHit, loadRulesQuestions, retrievalSummary } from "../src/eval-rules.js";

test("every rules eval question expects sections that exist in the SRD index", () => {
  const ids = new Set(rulesTextFor({ id: "dnd5e", version: "1.0.0" })!.sections.map(({ id }) => id));
  const questions = loadRulesQuestions();
  assert.ok(questions.length >= 20);
  assert.equal(new Set(questions.map(({ id }) => id)).size, questions.length);
  for (const { id, expected } of questions) for (const section of expected) assert.ok(ids.has(section), `${id}: ${section}`);
});

test("retrieval scores rank the first expected section", () => {
  assert.equal(firstHit(["a", "b", "c"], ["c", "b"]), 2);
  assert.equal(firstHit(["a"], ["z"]), undefined);
  assert.deepEqual(retrievalSummary([1, 3, undefined, 2]), { hitAt1: 0.25, hitAt3: 0.75, mrr: (1 + 1 / 3 + 1 / 2) / 4 });
});
