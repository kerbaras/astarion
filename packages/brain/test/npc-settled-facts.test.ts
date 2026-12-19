import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { buildSceneOutcome, renderSceneOutcome } from "../src/scene-outcome.js";
import type { RepetitionAudit } from "../src/scene-outcome.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import type { DeparturePlan } from "../src/turn-plan-executor.js";
import type { IntentResult, TurnPlan, TurnPlanIntent } from "../src/turn-plan.js";

/** The 19 Dec canon-demo game, saved after turn 21: canon and turn journals as the host wrote them. */
const SAVE = new URL("../../test/fixtures/settled-facts-19dec.sqlite", import.meta.url);
const sessionId = "game_4fa6d9052666a135373925f40cc5a59f";

type SavedJournal = { turn: number; startSeq: number; plan?: TurnPlan; planResults?: IntentResult[]; plannerFallback?: boolean };

/** Re-executes a saved turn's plan on canon cut back to where that turn started, with the host's pending-departure window. */
function replaySavedTurn(t: TestContext, turn: number, intents = (saved: TurnPlanIntent[]) => saved) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-settled-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(SAVE, path);
  const db = new DatabaseSync(path);
  const journals = db.prepare("SELECT journal FROM turn_journal ORDER BY turn").all()
    .map(({ journal }) => JSON.parse(String(journal)) as SavedJournal);
  const journal = journals.find((entry) => entry.turn === turn)!;
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
  db.prepare("DELETE FROM canon_events WHERE seq > ?").run(journal.startSeq);
  db.exec("DELETE FROM turn_journal");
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
  const farewells = events.filter((event) => event.seq > journal.startSeq && event.type === "npc_utterance"
    && event.payload.response?.kind === "farewell").map((event) => event.type === "npc_utterance" ? event.payload.npcId : "");
  return { text: renderSceneOutcome(outcome), repetitions, farewells, events: events.filter(({ seq }) => seq > journal.startSeq) };
}

test("saved turn 17: one goodbye line, no goodbye from escorts who walk on with the party", (t) => {
  const { text, repetitions, farewells } = replaySavedTurn(t, 17);
  assert.equal(text.match(/Que les vaya bien/gu)?.length, 1, text);
  assert.ok(!farewells.includes("vigia") && !farewells.includes("mensajero"), farewells.join());
  assert.match(text, /llega a Bóveda de Raíces junto a Mireya, la Vigía y Lucho, el Mensajero/u);
  assert.ok(repetitions.some(({ kind }) => kind === "repeated_npc_line"), JSON.stringify(repetitions));
});

test("saved turn 17: the second leg home is deferred, not narrated as a dead end", (t) => {
  const { text } = replaySavedTurn(t, 17);
  assert.doesNotMatch(text, /no hay paso/u);
  assert.match(text, /Encrucijada/u);
});

test("saved turn 21: Mireya does not say goodbye before arriving with the party", (t) => {
  const { text, farewells } = replaySavedTurn(t, 21);
  assert.deepEqual(farewells, []);
  assert.doesNotMatch(text, /Que les vaya bien/u);
  assert.match(text, /llega a Encrucijada junto a Mireya, la Vigía/u);
});

test("saved turn 15: Tomás does not repeat a warning the closed seal has settled", (t) => {
  const { text, repetitions } = replaySavedTurn(t, 15);
  assert.doesNotMatch(text, /Si la cierran a tiempo/u);
  assert.match(text, /Tomás, el Rastreador/u);
  assert.ok(repetitions.some(({ kind }) => kind === "stale_npc_line"), JSON.stringify(repetitions));
});

test("saved turn 12: asked again right after the seal closes, Tomás does not repeat the warning", (t) => {
  const { text, repetitions } = replaySavedTurn(t, 12, (saved) => [...saved, { id: "testimonio_tras_cierre", kind: "talk",
    actor: "hero_1", span: "que el rastreador cuente lo que vio", npcId: "rastreador", dialogueKind: "answer", clueId: "falla_del_sello" }]);
  assert.doesNotMatch(text, /Si la cierran a tiempo/u);
  assert.ok(repetitions.some(({ kind }) => kind === "stale_npc_line"), JSON.stringify(repetitions));
});

test("saved turn 3: securing the walkway does not silence Lucho repeating what the letter says", (t) => {
  const { text, repetitions, events } = replaySavedTurn(t, 3, () => [
    { id: "atar_soga", kind: "interact", actor: "hero_1", span: "Ato una soga entre las raíces altas",
      featureId: "pasarela_alta", transitionId: "atar_cuerda" },
    { id: "repetir_carta", kind: "talk", actor: "hero_2", span: "Lucho, ¿qué decía la carta?", dependsOn: ["atar_soga"],
      npcId: "mensajero", dialogueKind: "answer", clueId: "carta_de_contencion" },
  ]);
  assert.ok(events.some((event) => event.type === "feature_transitioned" && event.payload.featureId === "pasarela_alta"), text);
  assert.match(text, /la Reina no nos está atacando/u);
  assert.ok(!repetitions.some(({ kind }) => kind === "stale_npc_line"), JSON.stringify(repetitions));
});
