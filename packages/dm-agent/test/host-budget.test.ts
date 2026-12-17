import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

test("an in-flight reservation does not permanently exhaust the host budget", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-concurrent-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = openHostBudget(dir, 0.05)!;
  const model = "gpt-6.1-terra";
  const request = JSON.stringify({ model, max_completion_tokens: 4096 });
  const run = host.budget.intercept("narrator", model);
  const usage = { usage: { prompt_tokens: 100, completion_tokens: 10 } };
  let finish!: (result: typeof usage) => void;
  const pending = new Promise<typeof usage>((resolve) => { finish = resolve; });
  const inFlight = run(request, () => pending);
  await assert.rejects(run(request, async () => assert.fail("a second reservation should not fit")), { kind: "spend_cap" });
  const exhaustedDuringReservation = host.exhausted();
  finish(usage);
  await inFlight;
  assert.equal(exhaustedDuringReservation, false);
  assert.equal(host.exhausted(), false);
  await run(request, async () => usage);
  host.close();
  const reopened = openHostBudget(dir)!;
  try {
    assert.equal(reopened.exhausted(), false);
    await reopened.budget.intercept("narrator", model)(request, async () => usage);
  } finally {
    reopened.close();
  }
});

test("prose gate charges are attributed separately inside the same persisted host cap", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-prose-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = openHostBudget(dir, 0.08)!;
  const model = "gpt-6.2-sol";
  const request = JSON.stringify({ model, max_output_tokens: 1024 });
  for (const role of ["brain", "prose-gate"] as const) {
    await host.budget.intercept(role, model)(request, async () => ({
      usage: { input_tokens: 100, output_tokens: 10 },
    }));
  }
  host.close();
  const db = new DatabaseSync(join(dir, ".model-spend.sqlite"), { readOnly: true });
  try {
    const total = Number(db.prepare("SELECT committed_usd FROM spend").get()?.committed_usd);
    const gate = Number(db.prepare("SELECT committed_usd FROM spend_by_role WHERE role = 'prose-gate'").get()?.committed_usd);
    assert.ok(Math.abs(gate - 0.0003) < 1e-9);
    assert.ok(Math.abs(total - gate * 2) < 1e-9);
  } finally {
    db.close();
  }
});
