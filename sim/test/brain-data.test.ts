import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { brainPrompt, checkDraft, replayLivePlan, savedTurns } from "../src/brain-data.js";
import { fixtureModels } from "../src/eval-fixture.js";
import { playTable } from "../src/eval-table.js";

async function savedGame(t: { after: (cleanup: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-brain-data-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  let tick = 0;
  const table = await playTable(fixtureModels(2), new EvalBudget(1), {
    path, seed: 43, turns: 1, personas: ["cautious", "social"], timeoutMs: 1000, now: () => tick++,
  });
  assert.deepEqual(table.issues, []);
  return path;
}

test("a saved beat yields the exact Brain request and replays external drafts through the runtime validator", async (t) => {
  const save = await savedGame(t);
  const [beat] = savedTurns(save);
  assert.ok(beat);
  const prompt = await brainPrompt(save, "fixture", beat.turn);
  assert.equal(prompt.id, `fixture:t${beat.turn}`);
  assert.match(prompt.system, /submit_turn_plan/u);
  assert.ok(prompt.tools.some(({ name }) => name === "submit_turn_plan"));
  const request = JSON.parse(prompt.messages[0].role === "user" ? prompt.messages[0].text : "{}") as { inputs: { text: string }[] };
  assert.deepEqual(request.inputs.map(({ text }) => text), beat.inputs.map(({ text }) => text));
  const db = new DatabaseSync(save, { readOnly: true });
  const [opening] = (JSON.parse(String(db.prepare("SELECT checkpoint FROM hosted_game").get()?.checkpoint)) as { entries: { text: string }[] }).entries;
  db.close();
  assert.ok(opening && JSON.stringify(prompt.messages).includes(JSON.stringify(opening.text).slice(1, -1)), "the lobby opening reaches the first beat");

  const draft = { intents: beat.inputs.map(({ seat, text }, i) =>
    ({ id: `travel_${i}`, kind: "travel", actor: seat, span: text, routeId: "bajar_al_umbral" })) };
  const accepted = await checkDraft(save, beat.turn, draft);
  assert.equal(accepted.accepted, true, accepted.feedback.join("\n"));
  assert.deepEqual(accepted.results?.map(({ kind, status }) => [kind, status]), beat.inputs.map(() => ["travel", "applied"]));
  assert.ok(accepted.outcome);

  const rejected = await checkDraft(save, beat.turn, { intents: [] });
  assert.equal(rejected.accepted, false);
  assert.match(rejected.feedback[0] ?? "", /falló la validación/u);
});

test("synthetic inputs replace only the beat's player messages and the live plan replays on the rebuilt state", async (t) => {
  const save = await savedGame(t);
  const [beat] = savedTurns(save);
  assert.ok(beat);
  const inputs = beat.inputs.map(({ seat }, i) => ({ id: `s${i + 1}`, seat, text: "Bajo al umbral con cuidado." }));
  const prompt = await brainPrompt(save, "fixture", beat.turn, { id: `fixture:t${beat.turn}:v1`, inputs });
  assert.equal(prompt.id, `fixture:t${beat.turn}:v1`);
  const request = JSON.parse(prompt.messages[0].role === "user" ? prompt.messages[0].text : "{}") as { inputs: { id: string; text: string }[] };
  assert.deepEqual(request.inputs.map(({ id, text }) => [id, text]), inputs.map(({ id, text }) => [id, text]));

  const draft = { intents: inputs.map(({ id, seat, text }) => ({ id: `travel_${id}`, kind: "travel", actor: seat, span: text, routeId: "bajar_al_umbral" })) };
  const synthetic = await checkDraft(save, beat.turn, draft, inputs);
  assert.equal(synthetic.accepted, true, synthetic.feedback.join("\n"));
  assert.equal((await checkDraft(save, beat.turn, draft)).accepted, false);

  const live = await replayLivePlan(save, beat.turn);
  assert.deepEqual(live.plan, beat.livePlan);
  assert.ok(live.results?.length);
});
