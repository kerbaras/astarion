import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import type { DmModel } from "@astarion/brain/model";
import { buildSceneOutcome } from "@astarion/brain/scene-outcome";
import type { TurnPlanDraft } from "@astarion/brain/turn-plan";
import { MultiplayerGame } from "../src/multiplayer.js";

// 19 Dec full game on canon-demo: turn 12 sealed the rune seal (seq 111), opening `umbral_estabilizado` to the terminal
// Portal del Sur, but the table was walked back to the Encrucijada and asked what was left without ever being pointed at it.
const fixture = new URL("../../test/fixtures/turn25-noending.sqlite", import.meta.url);
const gameId = "game_4fa6d9052666a135373925f40cc5a59f";
const seats = ["hero_1", "hero_2"];
const progressQuestion = "offroll ¿Terminó la aventura o falta algo?";
const hops: Record<string, string> = {
  "Volvemos a la Bóveda de Raíces": "escoltar_mensajero",
  "Bajamos a la Cámara del Portal": "entregar_sello_mensajero",
  "Cruzamos el umbral hacia el Portal del Sur": "umbral_estabilizado",
};

function saved(path: string | URL) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const events = db.prepare("SELECT event_json FROM canon_events ORDER BY seq").all()
      .map(({ event_json }) => JSON.parse(String(event_json)) as CanonEvent);
    const journals = new Map(db.prepare("SELECT turn, journal FROM turn_journal").all()
      .map(({ turn, journal }) => [Number(turn), JSON.parse(String(journal))]));
    const journal = (turn: number) => journals.get(turn);
    const { tokenKey } = JSON.parse(String(db.prepare("SELECT checkpoint FROM hosted_game").get()!.checkpoint)) as { tokenKey: string };
    return { events, journal, tokenKey };
  } finally {
    db.close();
  }
}

/** Resumes the save at turn 25 with a Brain that plans whatever the seats said last and records every plan prompt. */
async function resumeSave(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-noending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  copyFileSync(fixture, path);
  const { tokenKey } = saved(path);
  const prompts: string[] = [];
  const said = new Map<string, string>();
  const plan = (): TurnPlanDraft => ({ intents: seats.flatMap((actor): Record<string, unknown>[] => {
    const span = said.get(actor);
    if (span === progressQuestion) {
      return [{ id: `pregunta_${actor}`, kind: "query", actor, span, question: "¿Terminó la aventura o falta algo?", progressQuery: true }];
    }
    const routeId = span && hops[span];
    return routeId ? [{ id: `viaje_${actor}`, kind: "travel", actor, span, routeId }] : [];
  }) } as TurnPlanDraft);
  const model: DmModel = {
    narrator: { async generate() { return { text: "" }; } },
    async generate(_system, messages, tools) {
      if (!tools?.some(({ name }) => name === "submit_turn_plan")) return { text: "" };
      prompts.push(messages.map((message) => "text" in message ? message.text : "").join("\n"));
      return { text: "", calls: [{ id: `plan-${prompts.length}`, name: "submit_turn_plan", args: plan() }] };
    },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, gameId, path, (event) => audit.push(event), undefined, { checkpointsDir: dir });
  t.after(() => game.close());
  const settled = async (turn: number) => {
    for (let i = 0; i < 500 && !audit.some((event) => (event.event === "round_checkpoint" && event.turn === turn)
      || event.event === "turn_error" || event.event === "game_paused"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(!audit.some(({ event }) => event === "turn_error" || event === "game_paused"), JSON.stringify(audit.filter(({ event }) => event !== "narration")));
  };
  const token = (seat: string) => createHmac("sha256", tokenKey).update(seat).digest("hex");
  const play = async (turn: number, ...texts: string[]) => {
    for (const [index, seat] of seats.entries()) {
      const text = texts[index] ?? texts[0];
      said.set(seat, text);
      game.submit(token(seat), turn, text);
    }
    await settled(turn);
  };
  game.resume();
  await settled(25);
  return { game, prompts, play, token };
}

test("the sealed rune seal's turn offers the crossing to the Portal del Sur", () => {
  const { events: all, journal } = saved(fixture);
  const turn = journal(12);
  const events = all.filter(({ seq }) => seq <= 112);
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: events[0].sessionId, delivered: [],
    execution: { plan: turn.plan, results: turn.planResults, committedSeqs: [110, 111, 112] } });
  assert.ok(outcome.beats.some(({ ref }) => ref === "e111"), "the seal closes in this outcome");
  const offer = outcome.beats.find(({ ref }) => ref === "ending-open:umbral_estabilizado");
  assert.ok(offer, JSON.stringify(outcome.beats.map(({ ref, fact }) => ({ ref, fact }))));
  assert.equal(offer.requiredText, "Queda abierto el paso que cierra la aventura.");
});

test("the Brain sees the open ending route from the Encrucijada at turn 25 of the no-ending save", async (t) => {
  const { prompts } = await resumeSave(t);
  assert.ok(prompts.length > 0);
  assert.match(prompts[0], /"openEnding":\{"routeId":"umbral_estabilizado","from":"camara_del_portal","fromName":"Cámara del Portal","to":"portal_del_sur","toName":"El Portal del Sur","here":false\}/u);
});

test("an off-roll «¿terminó la aventura?» gets a true answer pointing at the open crossing, not a request to rephrase", async (t) => {
  const { game, play, token } = await resumeSave(t);
  await play(26, progressQuestion);
  for (const seat of seats) {
    const answers = game.playerState(0, 0, 0, token(seat)).narration.filter(({ turn }) => turn === 26).map(({ text }) => text);
    assert.ok(answers.includes("La aventura todavía no terminó: lo que hacía falta ya está resuelto y el paso final los espera en Cámara del Portal; cruzarlo la cierra."),
      JSON.stringify(answers));
    assert.ok(!answers.some((text) => /¿Me lo cuentan de otra forma\?|No encontré una respuesta/u.test(text)), JSON.stringify(answers));
  }
});

test("walking back to the Cámara del Portal and crossing the stabilized threshold ends the adventure", async (t) => {
  const { game, play, token } = await resumeSave(t);
  const [back, down, cross] = Object.keys(hops);
  await play(26, back);
  await play(27, down);
  await play(28, cross, progressQuestion);
  const state = game.state(0, 0, 0, null);
  assert.equal(state.sceneId, "portal_del_sur");
  assert.equal(state.phase, "finished");
  assert.equal(state.ending?.outcome, "completed");
  const answer = game.playerState(0, 0, 0, token("hero_2")).narration.filter(({ turn, kind }) => turn === 28 && kind === "table");
  assert.deepEqual(answer.map(({ text }) => text), ["Sí: la aventura terminó al llegar a El Portal del Sur, con el objetivo cumplido."],
    "a progress question asked in the beat that crosses is answered from where the beat leaves the party");
});
