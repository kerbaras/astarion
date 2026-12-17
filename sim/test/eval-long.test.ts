import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { summarizeMetrics } from "../src/eval-judge.js";
import { longEvidence, longValues } from "../src/eval-long-judge.js";
import { longCampaign, longScene, owedCheckpoints, recallCheckpoints } from "../src/eval-long-scene.js";
import { readReplyLedger } from "../src/eval-table.js";

test("long-horizon fixture schedules two fixed inputs for every beat and a late return", () => {
  assert.equal(longCampaign.schemaVersion, 2);
  assert.equal(longScene.scripted.length, 42);
  assert.ok(longScene.scripted.every((beat) => beat.length === 2));
  assert.match(longScene.scripted[4][0], /Varadero/u);
  assert.match(longScene.scripted[38][0], /regreso al Registro/u);
  for (const { match } of owedCheckpoints) {
    assert.ok(!longScene.scripted.slice(4).flat().some((line) => line.includes(match)));
  }
});

test("long-horizon metrics use narrated held and paid journal rows and require valid answer audience and turn", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "long-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE turn_journal (turn INTEGER, stage TEXT, journal TEXT)");
  const insert = db.prepare("INSERT INTO turn_journal VALUES (?, ?, ?)");
  const reply = { id: "reply", seat: "sora", turn: 3, span: "Si no podés, dejá pendiente responderme." };
  insert.run(3, "narrated", JSON.stringify({ replyLedger: [{ ...reply, status: "held" }] }));
  insert.run(9, "committed", JSON.stringify({ replyLedger: [{ ...reply, status: "answered_by" }] }));
  insert.run(41, "narrated", JSON.stringify({ replyLedger: [{ ...reply, status: "answered_by" }] }));
  db.close();
  const evidence = longEvidence({
    events: [],
    timings: Array.from({ length: 42 }, (_, i) =>
      ({ turn: i + 1, tableWaitMs: 0, processingMs: 0, firstRecapMs: null, fullTurnMs: 0 })),
    ledger: readReplyLedger(path, [{ playerId: "sora", name: "Sora" }]),
    transcript: [
      { ref: "L1", turn: 3, kind: "player", speaker: "Sora", seq: 1, text: `¿Quién recibe el envío? ${reply.span}` },
      { ref: "L2", turn: 41, kind: "dm", speaker: "DM", seq: 2, text: "Mara del Molino.", audience: ["Sora"] },
    ],
  });
  const judgment = {
    score: 2, reason: "The promise wasn't established.",
    items: Object.fromEntries(recallCheckpoints.map(({ id, kind }) => [id,
      { outcome: kind === "travel" ? "not_exercised" : "not_planted", early: [], late: [] }])),
    owed: [{ id: "ask-3", answer: { ref: "L2", turn: 41 }, reminder: null }],
  };
  const values = longValues(judgment, evidence);
  assert.equal(values.held, 1);
  assert.equal(values.paid, 1);
  assert.equal(values.turnsToAnswer, 38);
  assert.equal(values.deliveredWithoutReminder, 1);
  evidence.transcript[1].audience = ["Kael"];
  assert.throws(() => longValues(judgment, evidence), /original asker/u);
  judgment.owed[0].answer.turn = 40;
  assert.throws(() => longValues(judgment, evidence), /turn citation/u);
  assert.deepEqual(summarizeMetrics([[{ turnsToAnswer: null }], [{ turnsToAnswer: 38 }]]).turnsToAnswer,
    { mean: 38, playSd: null, judgeSd: null });
});
