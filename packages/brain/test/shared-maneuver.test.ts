import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel } from "../src/model.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import { planTurn } from "../src/turn-plan.js";
import type { TurnPlanIntent } from "../src/turn-plan.js";

/** The 19 Dec public canon-demo game, cut to the start of turn 14: both heroes already missed the latch check alone. */
const SAVE = new URL("../../test/fixtures/shared-maneuver-19dec.sqlite", import.meta.url);
const sessionId = "game_483a5cedc928a200cb6c7a3b7d07db47";

/** The Brain's first draft for turn 14: each hero wedges the same latch with her own iron. */
const draft = {
  decision: "advance",
  consumedInputIds: ["m26", "m27"],
  intents: [
    { id: "confirmar_indicacion", kind: "scene_question", actor: "hero_1", span: "Mireya dijo hierro o piedra, ¿no?",
      clueId: "mecanismo_baldosa", questionOutcome: { status: "answered" } },
    { id: "calzar_con_punal", kind: "stunt", actor: "hero_1",
      span: "Saco mi puñal y clavo la hoja de hierro en la junta, trabando el pasador izquierdo, y la dejo ahí metida aunque lo pierda.",
      featureId: "baldosa_umbral", stuntSource: { kind: "feature", id: "baldosa_umbral", transitionId: "desactivar_baldosa" } },
    { id: "calzar_con_hebilla", kind: "stunt", actor: "hero_2",
      span: "Saco la hebilla de hierro de mi armadura y la meto en la junta para calzar el pasador izquierdo.",
      featureId: "baldosa_umbral", stuntSource: { kind: "feature", id: "baldosa_umbral", transitionId: "desactivar_baldosa" } },
    { id: "avisar_a_lucia", kind: "callout", actor: "hero_2", targetId: "hero_1",
      span: "«Lu, si esto no funca, cruzamos igual y que suene la campana.»" },
    { id: "cruzar_si_no_funca", kind: "travel", actor: "hero_2", span: "si esto no funca, cruzamos igual y que suene la campana.",
      routeId: "irrupcion_forzada", fallbackFor: { intentId: "calzar_con_hebilla", onRejection: ["gate_closed", "rule_rejected"] } },
  ],
  dispositions: [{ input: 1, span: "Mireya dijo hierro o piedra, y la piedra no anduvo.", status: "acknowledged",
    reason: "Explica por qué prueba con la hebilla; no declara otra acción." }],
};

function savedTurn14(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-shared-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(SAVE, path);
  const db = new DatabaseSync(path);
  const journal = JSON.parse(String(db.prepare("SELECT journal FROM turn_journal WHERE turn = 14").get()!.journal)) as {
    inboxInputs: { id: string; playerId: string; text: string }[];
  };
  db.exec("DELETE FROM turn_journal");
  db.close();
  const store = new SqliteCanonLog(path, d20Ruleset);
  t.after(() => store.close());
  return { store, inputs: journal.inboxInputs.map(({ id, playerId: seat, text }) => ({ id, seat, text })) };
}

test("saved turn 14: two heroes wedging the same latch make one attempt, one leads and the other helps", async (t) => {
  const { store, inputs } = savedTurn14(t);
  const ctx = { sessionId, actor: "dm" };
  const events = store.read();
  const feedback: string[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      const last = messages.at(-1);
      if (messages.length > 1 && last?.role === "user") feedback.push(last.text);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: draft }] };
    },
  };
  const planned = await planTurn(model, { runId: sessionId, turn: 14, sessionId, state: replay(events), events, inputs });
  assert.deepEqual(feedback, []);
  const latch = planned.intents.filter(({ id }) => ["calzar_con_punal", "calzar_con_hebilla"].includes(id));
  assert.deepEqual(latch.map(({ id, kind, actor, checkId, helpedPlayerId }: TurnPlanIntent) => [id, kind, actor, checkId, helpedPlayerId]), [
    ["calzar_con_hebilla", "help", "hero_2", "desactivar_pasador", "hero_1"],
    ["calzar_con_punal", "stunt", "hero_1", undefined, undefined],
  ]);
  assert.equal(planned.intents.find(({ id }) => id === "cruzar_si_no_funca")?.fallbackFor?.intentId, "calzar_con_punal");

  let execution = executeTurnPlan(planned, store, ctx, { manualRolls: true });
  const roll = store.read().filter((event) => event.type === "roll_requested").at(-1);
  assert.ok(roll?.type === "roll_requested" && roll.payload.rollId === execution.pendingRoll?.rollId);
  assert.deepEqual([roll.payload.request.roller, roll.payload.request.count, roll.payload.request.keep], ["hero_1", 2, "highest"]);
  execution = executeTurnPlan(planned, store, ctx, { manualRolls: true, existingResults: execution.results,
    resumedRoll: { rollId: execution.pendingRoll!.rollId, answer: { faces: [4, 12] } } });
  const status = Object.fromEntries(execution.results.map(({ intentId, status }) => [intentId, status]));
  assert.equal(status.calzar_con_hebilla, "applied");
  assert.equal(status.calzar_con_punal, "applied");
  assert.equal(status.cruzar_si_no_funca, "not_chosen");
  assert.equal(projectScene(store.project(), sessionId)?.features.get("baldosa_umbral")?.state, "desactivada");
});

test("saved turn 14: the hero who helps may have declared the latch check outright", async (t) => {
  const { store, inputs: [lucia] } = savedTurn14(t);
  const span = "Calzo el pasador izquierdo para dejar muda la campana.";
  const inputs = [lucia, { id: "b", seat: "hero_2", text: span }];
  const events = store.read();
  const feedback: string[] = [];
  const [question, dagger, buckle] = draft.intents;
  const model: DmModel = {
    async generate(_system, messages) {
      const last = messages.at(-1);
      if (messages.length > 1 && last?.role === "user") feedback.push(last.text);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [question, dagger, { ...buckle, span }] } }] };
    },
  };
  const planned = await planTurn(model, { runId: sessionId, turn: 14, sessionId, state: replay(events), events, inputs });
  assert.deepEqual(feedback, []);
  assert.deepEqual(planned.intents.slice(1).map(({ kind, actor, helpedPlayerId }) => [kind, actor, helpedPlayerId]), [
    ["help", "hero_2", "hero_1"], ["stunt", "hero_1", undefined],
  ]);
});

test("saved turn 14: two heroes who both declare the latch check roll it once, with Ayuda", async (t) => {
  const { store } = savedTurn14(t);
  const span = "Calzo el pasador izquierdo para dejar muda la campana.";
  const inputs = [{ id: "a", seat: "hero_1", text: span }, { id: "b", seat: "hero_2", text: span }];
  const events = store.read();
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: inputs.map(({ seat }) => ({
        id: `calzar_${seat}`, kind: "check", actor: seat, span, checkId: "desactivar_pasador",
      })) } }] };
    },
  };
  const planned = await planTurn(model, { runId: sessionId, turn: 14, sessionId, state: replay(events), events, inputs });
  assert.deepEqual(planned.intents.map(({ kind, actor, helpedPlayerId }) => [kind, actor, helpedPlayerId]), [
    ["help", "hero_2", "hero_1"], ["check", "hero_1", undefined],
  ]);
  const ctx = { sessionId, actor: "dm" };
  let execution = executeTurnPlan(planned, store, ctx, { manualRolls: true });
  execution = executeTurnPlan(planned, store, ctx, { manualRolls: true, existingResults: execution.results,
    resumedRoll: { rollId: execution.pendingRoll!.rollId, answer: { faces: [4, 12] } } });
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  assert.equal(projectScene(store.project(), sessionId)?.features.get("baldosa_umbral")?.state, "desactivada");
});

test("saved turn 14: a helper's crossing waits for the joint maneuver, not for her own claim", async (t) => {
  const { store, inputs: [lucia] } = savedTurn14(t);
  const wedge = "Saco la hebilla de hierro de mi armadura y la meto en la junta para calzar el pasador izquierdo.";
  const cross = "Cuando quede calzado, cruzamos.";
  const inputs = [lucia, { id: "b", seat: "hero_2", text: `${wedge} ${cross}` }];
  const events = store.read();
  const [question, dagger, buckle] = draft.intents;
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [question, dagger, buckle,
        { id: "cruzar", kind: "travel", actor: "hero_2", span: cross, routeId: "irrupcion_forzada", departureCondition: [
          { kind: "feature_changed", featureId: "baldosa_umbral", state: "desactivada", intentId: "calzar_con_hebilla" }] },
      ] } }] };
    },
  };
  const planned = await planTurn(model, { runId: sessionId, turn: 14, sessionId, state: replay(events), events, inputs });
  assert.deepEqual(planned.intents.find(({ id }) => id === "cruzar")?.departureCondition,
    [{ kind: "feature_changed", featureId: "baldosa_umbral", state: "desactivada", intentId: "calzar_con_punal" }]);
  const ctx = { sessionId, actor: "dm" };
  let execution = executeTurnPlan(planned, store, ctx, { manualRolls: true });
  execution = executeTurnPlan(planned, store, ctx, { manualRolls: true, existingResults: execution.results,
    resumedRoll: { rollId: execution.pendingRoll!.rollId, answer: { faces: [4, 12] } } });
  const status = Object.fromEntries(execution.results.map(({ intentId, status }) => [intentId, status]));
  assert.equal(status.calzar_con_punal, "applied");
  assert.equal(status.cruzar, "applied", JSON.stringify(execution.results));
});

test("saved turn 14: the hero spending Inspiration on the shared maneuver is the one who rolls", async (t) => {
  const { store, inputs } = savedTurn14(t);
  const events = store.read();
  const [question, dagger, buckle] = draft.intents;
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { ...draft,
        intents: [question, dagger, { ...buckle, inspiration: true }, ...draft.intents.slice(3)] } }] };
    },
  };
  const planned = await planTurn(model, { runId: sessionId, turn: 14, sessionId, state: replay(events), events, inputs });
  assert.deepEqual(planned.intents.slice(1, 3).map(({ id, kind, actor, helpedPlayerId, inspiration }) =>
    [id, kind, actor, helpedPlayerId, inspiration]), [
    ["calzar_con_punal", "help", "hero_1", "hero_2", undefined],
    ["calzar_con_hebilla", "stunt", "hero_2", undefined, true],
  ]);
});
