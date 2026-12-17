import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openHostBudget } from "../src/host-budget.js";

test("host spend persists charges, unresolved reservations and the cap across restarts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model = "gpt-6.1-terra";
  const request = JSON.stringify({ model, max_completion_tokens: 4096 });
  assert.equal(openHostBudget(dir), undefined);
  const initial = openHostBudget(dir, 0.05)!;
  await initial.budget.intercept("brain", model)(request, async () => ({
    usage: { prompt_tokens: 100, completion_tokens: 10 },
  }));
  await assert.rejects(initial.budget.intercept("narrator", model)(request, async () => { throw new Error("closed"); }), /closed/);
  initial.close();

  assert.throws(() => openHostBudget(dir, 1), /no coincide/);
  const reopened = openHostBudget(dir)!;
  assert.equal(reopened.budget.capUsd, 0.05);
  assert.equal(reopened.exhausted(), false);
  await assert.rejects(reopened.budget.intercept("brain", model)(request, async () => assert.fail("unexpected request")), {
    kind: "spend_cap",
  });
  assert.equal(reopened.exhausted(), true);
  reopened.close();

  const stopped = openHostBudget(dir, 0.05)!;
  assert.equal(stopped.exhausted(), true);
  await assert.rejects(stopped.budget.intercept("narrator", model)(request, async () => assert.fail("unexpected request")), {
    kind: "spend_cap",
  });
  stopped.close();
});
