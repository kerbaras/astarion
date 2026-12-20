import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { buildSceneOutcome, renderSceneOutcome } from "../src/scene-outcome.js";
import type { RepetitionAudit } from "../src/scene-outcome.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import type { DeparturePlan } from "../src/turn-plan-executor.js";
import type { IntentResult, TurnPlan, TurnPlanIntent } from "../src/turn-plan.js";

type SavedJournal = { turn: number; startSeq: number; plan?: TurnPlan; planResults?: IntentResult[]; plannerFallback?: boolean };

/** Re-executes a saved hosted turn's plan on canon cut back to where that turn started, with the host's pending-departure window. */
export function replaySavedTurn(t: TestContext, save: URL, sessionId: string, turn: number,
  intents = (saved: TurnPlanIntent[]) => saved) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-saved-turn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(save, path);
  const db = new DatabaseSync(path);
  const journals = db.prepare("SELECT journal FROM turn_journal ORDER BY turn").all()
    .map(({ journal }) => JSON.parse(String(journal)) as SavedJournal);
  const journal = journals.find((entry) => entry.turn === turn)!;
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
  for (const table of ["hosted_command_receipts", "command_receipts", "turn_journal"]) db.exec(`DELETE FROM ${table}`);
  db.prepare("DELETE FROM canon_events WHERE seq > ?").run(journal.startSeq);
  db.close();
  const store = new SqliteCanonLog(path, d20Ruleset);
  t.after(() => store.close());
  const state = replay(store.read());
  const entered = state.sceneWorld?.visits.get(sessionId)?.at(-1)?.entered.seq ?? 0;
  const pendingDepartures: DeparturePlan[] = [];
  for (const previous of journals.filter((entry) => entry.turn < turn).reverse()) {
    if (previous.startSeq < entered) break;
    const { plan, planResults } = previous;
    if (!plan || previous.plannerFallback) continue;
    if (plan.intents.some(({ kind }) => kind === "stay")
      || planResults?.some(({ kind, status }) => kind === "travel" && status === "applied")) break;
    if (!plan.clarification && planResults) pendingDepartures.unshift({ plan, results: planResults });
  }
  const plan = { ...journal.plan!, intents: intents(journal.plan!.intents) };
  const execution = executeTurnPlan(plan, store, { sessionId, actor: "dm" }, { manualRolls: false, pendingDepartures });
  const events = store.read();
  const repetitions: RepetitionAudit[] = [];
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId, execution, delivered: [],
    onRepetition: (repetition) => repetitions.push(repetition) });
  return { text: renderSceneOutcome(outcome), repetitions, execution, events: events.filter(({ seq }) => seq > journal.startSeq) };
}
