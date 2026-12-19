import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openHostBudget } from "../src/host-budget.js";
import { openaiTranscriber } from "@astarion/voices/speech";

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

test("Fast mode requests must match the configured tier and are charged at Fast rates", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-fast-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model = "gpt-6.1-terra";
  const fast = JSON.stringify({ model, max_completion_tokens: 4096, service_tier: "priority" });
  const usage = async () => ({ usage: { prompt_tokens: 100, completion_tokens: 10 } });
  const host = openHostBudget(dir, 1)!;
  await host.budget.intercept("narrator", model, "priority")(fast, usage);
  host.close();
  const db = new DatabaseSync(join(dir, ".model-spend.sqlite"), { readOnly: true });
  try {
    assert.ok(Math.abs(Number(db.prepare("SELECT committed_usd FROM spend").get()?.committed_usd) - 0.0003) < 1e-9);
  } finally {
    db.close();
  }
  for (const [tier, request] of [
    ["default", fast],
    ["priority", JSON.stringify({ model, max_completion_tokens: 4096 })],
  ] as const) {
    const reopened = openHostBudget(dir)!;
    try {
      await assert.rejects(reopened.budget.intercept("narrator", model, tier)(request, async () => assert.fail("unexpected request")),
        { kind: "exception", message: "Unexpected OpenAI request configuration" });
    } finally {
      reopened.close();
    }
  }
});

test("voice transcription is charged to the host cap by its reported usage", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-speech-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json({ text: " Prendo la antorcha. ", usage: {
      input_tokens: 47, input_token_details: { audio_tokens: 47, text_tokens: 0 }, output_tokens: 18,
    } });
  });
  const clip = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
  const host = openHostBudget(dir, 0.08)!;
  assert.equal(await openaiTranscriber("key", host.budget)(clip, ["Vera"]), "Prendo la antorcha.");
  host.close();
  const db = new DatabaseSync(join(dir, ".model-spend.sqlite"), { readOnly: true });
  try {
    const charged = Number(db.prepare("SELECT committed_usd FROM spend_by_role WHERE role = 'transcription'").get()?.committed_usd);
    assert.ok(Math.abs(charged - (47 * 6 + 18 * 10) / 1_000_000) < 1e-12);
  } finally {
    db.close();
  }

  const tight = openHostBudget(mkdtempSync(join(dir, "tight-")), 0.04)!;
  t.after(tight.close);
  await assert.rejects(openaiTranscriber("key", tight.budget)(clip, []), { kind: "spend_cap" });
  assert.equal(requests.length, 1, "a clip whose reservation would pass the cap never reaches OpenAI");
  assert.equal(tight.exhausted(), false, "a refused clip does not pause the table for the director");
});
