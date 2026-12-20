import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { TurnPlanIntent } from "../src/turn-plan.js";
import { replaySavedTurn as replaySaved } from "./saved-turn-replay.js";

/** The 19 Dec canon-demo game, saved after turn 21: canon and turn journals as the host wrote them. */
const SAVE = new URL("../../test/fixtures/settled-facts-19dec.sqlite", import.meta.url);
const sessionId = "game_4fa6d9052666a135373925f40cc5a59f";

function replaySavedTurn(t: TestContext, turn: number, intents?: (saved: TurnPlanIntent[]) => TurnPlanIntent[]) {
  const replayed = replaySaved(t, SAVE, sessionId, turn, intents);
  const farewells = replayed.events.filter((event) => event.type === "npc_utterance"
    && event.payload.response?.kind === "farewell").map((event) => event.type === "npc_utterance" ? event.payload.npcId : "");
  return { ...replayed, farewells };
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
