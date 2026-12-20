import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { buildSceneOutcome, renderSceneOutcome } from "@astarion/brain/scene-outcome";
import { executeTurnPlan } from "@astarion/brain/turn-plan-executor";
import type { DeparturePlan } from "@astarion/brain/turn-plan-executor";

// 19 Dec, the first complete public canon-demo game (main 96e37601, 20 turns): engine wording reached the table on
// turns 3, 4, 5, 12, 13, 16 and 20, and Lucia's off-roll question on turn 13 got «Desde acá no se ve a quién te referís».
// The same completed canon-demo save the brain puzzle-stall tests use, with its seat-signing key blanked.
const fixture = new URL("../../../brain/test/fixtures/puzzle-stall-19dec.sqlite", import.meta.url);
const enginePhrases = /no se ve a quién te referís|alternativa no usada|lo acordado antes de partir|el paso previo antes de partir|el grupo viajó|paso que cierra la aventura|Objetivo (?:cumplido|sin cumplir)/iu;

function saved() {
  const db = new DatabaseSync(fixture, { readOnly: true });
  try {
    const events = db.prepare("SELECT event_json FROM canon_events ORDER BY seq").all()
      .map(({ event_json }) => JSON.parse(String(event_json)) as CanonEvent);
    const journals = new Map(db.prepare("SELECT turn, journal FROM turn_journal").all()
      .map(({ turn, journal }) => [Number(turn), JSON.parse(String(journal))]));
    return { events, journals };
  } finally {
    db.close();
  }
}

/** The narration outcome the host built for a saved turn, from that turn's committed plan results. */
function savedOutcome(turn: number) {
  const { events: all, journals } = saved();
  const journal = journals.get(turn);
  const end = journals.get(turn + 1)?.startSeq ?? all.at(-1)!.seq;
  const events = all.filter(({ seq }) => seq <= end);
  const committedSeqs = events.filter(({ seq }) => seq > journal.startSeq).map(({ seq }) => seq);
  return buildSceneOutcome({ events, state: replay(events), sessionId: events[0].sessionId, delivered: [],
    execution: { plan: journal.plan, results: journal.planResults, committedSeqs } });
}

/** Executes a saved turn's plan again on the save cut at that turn, with the host's pending-departure window. */
function reexecute(t: TestContext, turn: number) {
  const { journals } = saved();
  const journal = journals.get(turn);
  const dir = mkdtempSync(join(tmpdir(), "astarion-engine-phrases-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(fixture, path);
  const db = new DatabaseSync(path);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
  for (const table of ["hosted_command_receipts", "turn_journal", "command_receipts"]) db.exec(`DELETE FROM ${table}`);
  db.prepare("DELETE FROM canon_events WHERE seq > ?").run(journal.startSeq);
  db.close();
  const store = new SqliteCanonLog(path, d20Ruleset);
  t.after(() => store.close());
  const before = store.read();
  const sessionId = before[0].sessionId;
  const entered = replay(before).sceneWorld?.visits.get(sessionId)?.at(-1)?.entered.seq ?? 0;
  const pendingDepartures: DeparturePlan[] = [];
  for (let previous = journals.get(turn - 1); previous && previous.startSeq >= entered; previous = journals.get(previous.turn - 1)) {
    if (previous.planResults?.some(({ kind, status }: { kind: string; status: string }) => kind === "travel" && status === "applied")) break;
    pendingDepartures.unshift({ plan: previous.plan, results: previous.planResults });
  }
  const execution = executeTurnPlan(journal.plan, store, { sessionId, actor: "dm" }, { manualRolls: false, pendingDepartures });
  const events = store.read();
  const text = renderSceneOutcome(buildSceneOutcome({ events, state: replay(events), sessionId, execution, delivered: [] }));
  return { execution, text, events };
}

test("turn 5 answers «¿está cerrada?» about the vault grate and drops the unused «si no, …» alternative", () => {
  const text = renderSceneOutcome(savedOutcome(5));
  assert.match(text, /Brunilda ve que la reja está cerrada\./u);
  assert.doesNotMatch(text, enginePhrases);
});

test("turn 13 answers both questions about the threshold tile, Lucia's off-roll one included", () => {
  const outcome = savedOutcome(13);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /Brunilda no llegó a trabar el pasador con el pomo\. La baldosa sigue sin desactivar\./u);
  const crossing = outcome.beats.find(({ ref }) => ref === "r:aclarar_cruce");
  assert.equal(crossing?.fact, "Calzar el pasador solo hace falta para cruzar sin que suene la campana; no hace falta para bajar por la reja.");
  assert.doesNotMatch(text, enginePhrases);
});

test("turn 16 points at the open way on without naming the adventure's end", () => {
  const outcome = savedOutcome(16);
  const offer = outcome.beats.find(({ ref }) => ref === "ending-open:sellar_por_runas");
  assert.equal(offer?.requiredText, "Queda abierto el paso hacia adelante.");
  assert.doesNotMatch(renderSceneOutcome(outcome), enginePhrases);
});

test("turn 20 tells the arrival at the Portal del Sur and leaves the objective's verdict to the recap", () => {
  const text = renderSceneOutcome(savedOutcome(20));
  assert.match(text, /El grupo llega a El Portal del Sur\./u);
  assert.doesNotMatch(text, enginePhrases);
});

test("turns 3 and 12 tell a hero holding back in the fiction", (t) => {
  for (const [turn, line] of [[3, "Brunilda se queda esperando antes de partir."], [12, "Lucia se queda esperando antes de partir."]] as const) {
    const { text } = reexecute(t, turn);
    assert.ok(text.includes(line), text);
    assert.doesNotMatch(text, enginePhrases);
  }
});

test("turn 4 does not tell Brunilda she still waits once Lucia's crossing takes her along", (t) => {
  const { execution, text, events } = reexecute(t, 4);
  const crossing = events.find(({ seq, type }) => type === "scene_traveled" && execution.committedSeqs.includes(seq));
  assert.ok(crossing?.type === "scene_traveled" && crossing.payload.actorIds.includes("hero_2"), "the party's crossing moves Brunilda");
  assert.match(text, /El grupo llega a Bóveda de Raíces\./u);
  assert.doesNotMatch(text, /Brunilda se queda esperando/u);
  assert.doesNotMatch(text, enginePhrases);
});
