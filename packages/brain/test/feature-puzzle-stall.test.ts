import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnPlanIntent } from "../src/turn-plan.js";
import { replaySavedTurn } from "./saved-turn-replay.js";

/** The 19 Dec public canon-demo game (main 96e37601): the Baldosa del Umbral held the table from turn 7 to 15. */
const SAVE = new URL("../../test/fixtures/puzzle-stall-19dec.sqlite", import.meta.url);
const sessionId = "game_483a5cedc928a200cb6c7a3b7d07db47";

test("saved turn 10: the jump over the found tile is refused naming the way that is already open, not only what is missing", (t) => {
  const { text, execution } = replaySavedTurn(t, SAVE, sessionId, 10);
  const jump = execution.results.find(({ intentId }) => intentId === "saltar_hacia_la_bajada");
  assert.equal(jump?.status, "rejected");
  assert.match(text, /para pasar por Baldosa del Umbral todavía falta calzar el pasador izquierdo para dejar muda la campana; igual, el paso a .+ ya está abierto por otro camino/u);
});

test("saved turn 13: asked whether the pommel held, the table hears it did not and what would let it work", (t) => {
  const { text, execution } = replaySavedTurn(t, SAVE, sessionId, 13);
  const pommel = execution.results.find(({ intentId }) => intentId === "calzar_con_pomo");
  assert.equal(pommel?.status, "rejected");
  assert.doesNotMatch(text, /ese camino sigue cerrado|no se ve a quién te referís/u);
  assert.match(text, /Brunilda no llegó a trabar el pasador con el pomo/u);
  assert.match(text, /no hace falta para bajar por la reja/u);
  assert.match(text, /trabar el pasador de la baldosa sin disparar la campana/u);
  assert.match(text, /Sujeto la losa para que no baje de golpe/u);
  assert.match(text, /el paso a .+ ya está abierto/u);
});

// The browser replay of turn 10 planned Brunilda's jump as an improvise after her Ayuda, and Lucia's wedge after her search.
const spentTurn10: TurnPlanIntent[] = [
  { id: "agua_en_las_juntas", kind: "help", actor: "hero_2", checkId: "buscar_baldosa", helpedPlayerId: "hero_1",
    span: "Echo un poco de agua del canal sobre el umbral: donde el agua se cuele rápido entre las juntas, ahí está la losa floja.",
    participation: "Vierto agua del canal sobre el umbral para que Lucía vea por qué junta se filtra más rápido." },
  { id: "seguir_filtracion", kind: "check", actor: "hero_1", span: "Yo miro bien dónde se filtra el agua", checkId: "buscar_baldosa",
    dependsOn: ["agua_en_las_juntas"] },
  { id: "calzar_pasador", kind: "stunt", actor: "hero_1", dependsOn: ["seguir_filtracion"],
    span: "y, cuando la veo, meto mi piedra chata en la junta del pasador izquierdo para trabarlo antes de que pisemos.",
    stuntSource: { kind: "feature", id: "baldosa_umbral", transitionId: "desactivar_baldosa" } },
  { id: "saltar", kind: "improvise", actor: "hero_2", span: "Si la veo, salto por encima de ella hacia la bajada.",
    dependsOn: ["seguir_filtracion"], targetId: "baldosa_umbral", involves: [],
    improvisation: { id: "saltar_por_encima_de_la_losa_hacia_la_bajada", name: "Saltar por encima de la losa hacia la bajada", target: "any",
      roll: "check", stat: "FUE", difficulty: "media", skill: "atletismo",
      onFailure: { cost: "Brunilda resbala al impulsarse sobre la piedra mojada y cae de rodillas contra el umbral.", harm: "leve" } } },
];

test("saved turn 10 planned as a second action: the refused jump says what the hero was busy with and the way already open", (t) => {
  const { text, execution } = replaySavedTurn(t, SAVE, sessionId, 10, () => spentTurn10);
  const refused = execution.results.filter(({ rejection }) => rejection?.code === "action_budget_exhausted").map(({ intentId }) => intentId);
  assert.deepEqual(refused.sort(), ["calzar_pasador", "saltar"]);
  assert.match(text, /Brunilda no llega a saltar por encima de la losa hacia la bajada mientras ayuda a Lucia/u);
  assert.match(text, /Lucia no llega a calzar el pasador izquierdo para dejar muda la campana mientras se ocupa de revisar el umbral de piedra/u);
  assert.equal(text.match(/igual, el paso a .+? ya está abierto por otro camino/gu)?.length, 1);
  assert.doesNotMatch(text, /Entre una cosa y otra/u);
});

test("saved turn 10 with the wedge planned as a second check: the refused check says what the hero was busy with", (t) => {
  const asCheck = spentTurn10.map((intent): TurnPlanIntent => intent.id !== "calzar_pasador" ? intent
    : { id: intent.id, kind: "check", actor: intent.actor, span: intent.span, dependsOn: intent.dependsOn,
      checkId: "desactivar_pasador" });
  const { text } = replaySavedTurn(t, SAVE, sessionId, 10, () => asCheck);
  assert.match(text, /Lucia no llega a trabar el pasador de la baldosa sin disparar la campana mientras se ocupa de revisar el umbral de piedra/u);
  assert.match(text, /mientras se ocupa de revisar el umbral de piedra[^.]*; igual, el paso a .+? ya está abierto por otro camino/u);
  assert.doesNotMatch(text, /se concentra en lo primero/u);
});
