import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { buildSceneOutcome, renderSceneOutcome } from "../src/scene-outcome.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import type { TurnPlan, TurnPlanIntent } from "../src/turn-plan.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import type { PlanExecutionResult } from "../src/turn-plan-executor.js";
import { makeSheet } from "./sluice-fixtures.js";

// Shapes from the 19 Dec canon-demo game (compuerta_inundada): a healer and a mage at the flooded Vault and the Portal chamber.
const healer: CharacterSheet = {
  ...makeSheet("hero_1", "Tomasa"), job: "sanador", jobSkills: ["curar"], mp: 10, maxMp: 10,
  stats: { FUE: -1, AGI: 0, PER: 2, VIT: 1, INT: 3 },
};
const mage: CharacterSheet = {
  ...makeSheet("hero_2", "Tadeo"), job: "mago", jobSkills: ["proyectil_arcano"], mp: 10, maxMp: 10,
  stats: { FUE: -1, AGI: 2, PER: 1, VIT: 0, INT: 3 }, trainedSkills: ["saber_arcano", "investigar", "percibir"],
};

function floodedGame(t: TestContext, scene: "boveda_de_raices" | "camara_del_portal") {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  const cause = { sourceId: "setup" };
  store.initialize(loadDemoKitCampaign(), 7, ctx, { topologyId: "compuerta_inundada" });
  store.record({ type: "enter_scene", sceneId: "crossroads", cause }, ctx);
  store.record({ type: "set_sheet", playerId: "hero_1", sheet: healer }, ctx);
  store.record({ type: "set_sheet", playerId: "hero_2", sheet: mage }, ctx);
  const party = ["hero_1", "hero_2"];
  store.record({ type: "transition_feature", sceneId: "crossroads", featureId: "pasarela_alta", transitionId: "atar_cuerda", cause }, ctx);
  store.record({ type: "travel", sceneId: "crossroads", routeId: "cruzar_pasarela", actorIds: party, cause }, ctx);
  if (scene === "camara_del_portal") {
    for (const transitionId of ["forzar_reja", "abrir_reja"]) {
      store.record({ type: "transition_feature", sceneId: "boveda_de_raices", featureId: "reja_boveda", transitionId, cause }, ctx);
    }
    store.record({ type: "travel", sceneId: "boveda_de_raices", routeId: "colarse_por_reja", actorIds: party, cause }, ctx);
  }
  return { store, ctx };
}

/** Executes a plan with table dice, answering each roll with the next faces in order. */
function play(store: SqliteCanonLog, ctx: { sessionId: string; actor: string }, intents: TurnPlanIntent[], faces: number[][] = []) {
  const plan: TurnPlan = {
    runId: "run_1", turn: 1, sequence: store.project().seq, intents,
    inputs: [...new Set(intents.map(({ actor }) => actor))]
      .map((seat) => ({ seat, text: intents.filter(({ actor }) => actor === seat).map(({ span }) => span).join(" ") })),
  };
  let execution: PlanExecutionResult = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  const rolls: string[] = [];
  while (execution.pendingRoll && faces.length) {
    rolls.push(execution.pendingRoll.intentId);
    execution = executeTurnPlan(plan, store, ctx, { manualRolls: true, existingResults: execution.results,
      resumedRoll: { rollId: execution.pendingRoll.rollId, answer: { faces: faces.shift()! } } });
  }
  const state = store.project();
  const text = execution.pendingRoll ? ""
    : renderSceneOutcome(buildSceneOutcome({ events: store.read(), state, sessionId: ctx.sessionId, execution, delivered: [] }));
  const status = Object.fromEntries(execution.results.map(({ intentId, status }) => [intentId, status]));
  return { execution, rolls, state, text, status };
}

/** Mireya warns the table about the trap under the threshold, as she did before the latch was first refused. */
function pointOutLatch(store: SqliteCanonLog, ctx: { sessionId: string; actor: string }) {
  play(store, ctx, [{ id: "aviso", kind: "talk", actor: "hero_2", span: "¿Qué hay bajo el agua?", npcId: "vigia",
    dialogueKind: "answer", clueId: "mecanismo_baldosa" }]);
}

const featureState = (state: ReturnType<SqliteCanonLog["project"]>, featureId: string) =>
  projectScene(state, "run_1")?.features.get(featureId)?.state;

const wedge: TurnPlanIntent = {
  id: "calzar_pasador", kind: "interact", actor: "hero_1", featureId: "baldosa_umbral", transitionId: "desactivar_baldosa",
  span: "Vuelvo a meter las manos en el agua y calzo el pasador de la izquierda.",
};

test("wedging the latch an NPC pointed out rolls the search for the tile and wedges it on a success", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  pointOutLatch(store, ctx);
  const { rolls, state, status, text } = play(store, ctx, [wedge], [[18]]);
  assert.deepEqual(rolls, ["calzar_pasador"]);
  assert.equal(status.calzar_pasador, "applied");
  assert.equal(featureState(state, "baldosa_umbral"), "desactivada");
  assert.doesNotMatch(text, /sigue sin aparecer|no calza/u);
});

test("a failed search while wedging the latch has its cost, leaves the latch unwedged and is not rerolled unchanged", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  pointOutLatch(store, ctx);
  const alarm = (state: ReturnType<SqliteCanonLog["project"]>) =>
    state.sceneWorld!.scenes.get("boveda_de_raices")!.clocks.get("la_reina_se_entera")?.progress ?? 0;
  const before = alarm(store.project());
  const { rolls, state, status } = play(store, ctx, [wedge], [[2]]);
  assert.deepEqual(rolls, ["calzar_pasador"]);
  assert.equal(status.calzar_pasador, "applied");
  assert.equal(featureState(state, "baldosa_umbral"), "oculta");
  assert.equal(alarm(state), before + 1);
  const again = play(store, ctx, [{ ...wedge, id: "calzar_otra_vez" }], [[18]]);
  assert.deepEqual(again.rolls, []);
  assert.equal(again.execution.results[0]?.rejection?.code, "invalid_timing");
  assert.match(again.text, /Tomasa: Baldosa del Umbral sigue sin aparecer: antes hay que ubicar la baldosa trampa bajo el agua del umbral, y como ya falló una vez, hace falta otro héroe o una nueva Ayuda\./u);
});

test("fresh help lets the hero who missed the search retry it while wedging the latch", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  pointOutLatch(store, ctx);
  play(store, ctx, [wedge], [[2]]);
  const { rolls, state, status } = play(store, ctx, [
    { id: "alumbrar", kind: "help", actor: "hero_2", checkId: "examinar_baldosa_inundada", helpedPlayerId: "hero_1",
      participation: "Alumbra el agua con el bastón para que Tomasa vea las burbujas.",
      span: "Alumbro el agua con el bastón para que Tomasa vea dónde burbujea." },
    { ...wedge, id: "calzar_con_ayuda" },
  ], [[3, 18]]);
  assert.deepEqual(rolls, ["calzar_con_ayuda"]);
  assert.equal(status.calzar_con_ayuda, "applied");
  assert.equal(featureState(state, "baldosa_umbral"), "desactivada");
});

test("after missing the search alone and again with help, the refusal no longer offers another Ayuda", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  pointOutLatch(store, ctx);
  play(store, ctx, [wedge], [[2]]);
  play(store, ctx, [
    { id: "alumbrar", kind: "help", actor: "hero_2", checkId: "examinar_baldosa_inundada", helpedPlayerId: "hero_1",
      participation: "Alumbra el agua con el bastón para que Tomasa vea las burbujas.",
      span: "Alumbro el agua con el bastón para que Tomasa vea dónde burbujea." },
    { ...wedge, id: "calzar_con_ayuda" },
  ], [[3, 2]]);
  const { rolls, text } = play(store, ctx, [{ ...wedge, id: "calzar_otra_vez" }], [[18]]);
  assert.deepEqual(rolls, []);
  assert.match(text, /como ya falló una vez, hace falta otro héroe\./u);
  assert.doesNotMatch(text, /Ayuda/u);
});

test("a latch nobody has pointed out is still refused without naming the hidden trap", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  const { rolls, execution, text } = play(store, ctx, [wedge], [[18]]);
  assert.deepEqual(rolls, []);
  assert.equal(execution.results[0]?.rejection?.code, "invalid_timing");
  assert.doesNotMatch(text, /baldosa|trampa|campana/iu);
});

test("finding the tile and wedging the latch in one declaration wedges it after a successful search", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  const { state, status } = play(store, ctx, [
    { id: "buscar_pasador", kind: "check", actor: "hero_1", checkId: "examinar_baldosa_inundada",
      span: "Me agacho en el agua y busco el pasador de la izquierda" },
    { ...wedge, id: "calzar_tomasa", dependsOn: ["buscar_pasador"], span: "y lo calzo bien firme antes de que nadie empuje la reja." },
  ], [[18]]);
  assert.deepEqual(status, { buscar_pasador: "applied", calzar_tomasa: "applied" });
  assert.equal(featureState(state, "baldosa_umbral"), "desactivada");
});

test("tracing the closure on the unstable Seal rolls the stabilization with the helper and seals it", (t) => {
  const { store, ctx } = floodedGame(t, "camara_del_portal");
  const { rolls, state, status, text } = play(store, ctx, [
    { id: "sostener_glifo", kind: "help", actor: "hero_1", checkId: "estabilizar_sello", helpedPlayerId: "hero_2",
      participation: "Sostiene el glifo exterior con las dos palmas mientras Tadeo trabaja sobre la grieta.",
      span: "Apoyo las dos palmas sobre el glifo exterior para sostenerlo." },
    { id: "trazar_cierre", kind: "interact", actor: "hero_2", featureId: "sello_de_raices", transitionId: "invertir_sello",
      span: "Con la punta del bastón brillando trazo el cierre sobre la grieta." },
  ], [[15, 17]]);
  assert.deepEqual(rolls, ["trazar_cierre"]);
  assert.equal(status.trazar_cierre, "applied");
  assert.equal(featureState(state, "sello_de_raices"), "sellado");
  assert.doesNotMatch(text, /primero hace falta|todavía no cede/u);
});

test("a natural 20 that carries the Seal past the reading counts as reaching what the hero asked for", (t) => {
  const { store, ctx } = floodedGame(t, "camara_del_portal");
  const { execution, state, status } = play(store, ctx, [
    { id: "leer", kind: "interact", actor: "hero_2", featureId: "sello_de_raices", transitionId: "leer_runas",
      span: "Leo las runas del Sello." },
    { id: "avisar", kind: "improvise", actor: "hero_2", dependsOn: ["leer"], span: "y le aviso a Tomasa que ya está.",
      targetId: "hero_1", involves: [{ kind: "person", name: "Tomasa", id: "hero_1" }],
      improvisation: { id: "avisar", name: "Avisarle a Tomasa", target: "ally", roll: "none" } },
  ], [[20]]);
  assert.equal(featureState(state, "sello_de_raices"), "sellado");
  assert.equal(execution.results.find(({ intentId }) => intentId === "leer")?.gateFailed, undefined);
  assert.equal(status.avisar, "applied");
});

test("a roll-free gesture does not use up the hero's action for what she declares next", (t) => {
  const { store, ctx } = floodedGame(t, "boveda_de_raices");
  pointOutLatch(store, ctx);
  const { status } = play(store, ctx, [
    { id: "escurrir_falda", kind: "improvise", actor: "hero_1", span: "Me escurro la falda", involves: [],
      improvisation: { id: "escurrir_falda", name: "Escurrirse la falda", target: "self", roll: "none" } },
    { id: "tomar_del_brazo", kind: "improvise", actor: "hero_1", span: "Agarro a Lucho del brazo:", targetId: "mensajero",
      involves: [{ kind: "person", name: "Lucho", id: "mensajero" }],
      improvisation: { id: "tomar_del_brazo", name: "Agarrar del brazo a Lucho", target: "any", roll: "none" } },
    { ...wedge, id: "calzar_pasador" },
  ], [[18]]);
  assert.deepEqual(status, { escurrir_falda: "applied", tomar_del_brazo: "applied", calzar_pasador: "applied" });
});

test("bandaging the Queen and healing her scrapes both resolve out of combat and the healing spends mana", (t) => {
  const { store, ctx } = floodedGame(t, "camara_del_portal");
  const { state, status } = play(store, ctx, [
    { id: "vendar", kind: "improvise", actor: "hero_1", span: "Le vendo las manos a la Reina", targetId: "queen",
      involves: [{ kind: "person", name: "Reina Druida", id: "queen" }, { kind: "common_gear", name: "vendas" }],
      improvisation: { id: "vendarle_las_manos", name: "Vendarle las manos a la Reina", target: "any", roll: "none" } },
    { id: "curar_reina", kind: "skill", actor: "hero_1", span: "y le paso mi magia curativa por las raspaduras.",
      targetId: "queen", abilityId: "curar" },
  ]);
  assert.deepEqual(status, { vendar: "applied", curar_reina: "applied" });
  assert.equal(state.party.get("hero_1")?.sheet.mp, 9);
});
