import assert from "node:assert/strict";
import { test } from "node:test";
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
