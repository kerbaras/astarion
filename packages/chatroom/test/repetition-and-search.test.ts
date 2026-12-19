import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectScene, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { MultiplayerGame } from "../src/multiplayer.js";
import type { DmModel } from "@astarion/brain/model";
import type { SceneOutcome } from "@astarion/brain/scene-outcome";
import { templeKit, goodDraft } from "@astarion/brain/test/repetition-and-search-fixtures";

test("strict hosted game completes and replays cleanly when planner returns a quoted or contradictory targetless observationResult", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-observe-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "game.sqlite");
  const kit = templeKit();
  kit.kit.topologies[0].scenes[0].features.push({
    id: "service_gate",
    name: "Compuerta de servicio",
    initialState: "closed",
    states: ["closed", "open"],
    transitions: [{ id: "open_gate", from: "closed", to: "open", action: "Abrir la compuerta de servicio" }],
  });
  const audit: Record<string, unknown>[] = [];
  let anaId = "";
  let beaId = "";
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        return {
          calls: [{
            id: "plan",
            name: "submit_turn_plan",
            args: {
              declarations: [
                { actor: anaId, span: "Busco marcas en las paredes.", kind: "observe" },
                { actor: beaId, span: "Miro por dónde pasar.", kind: "observe" },
              ],
              intents: [
                {
                  id: "obs_quoted",
                  kind: "observe",
                  actor: anaId,
                  span: "Busco marcas en las paredes.",
                  observationResult: 'Ana revisa el grabado "Norte" y no encuentra ninguna puerta secreta.',
                },
                {
                  id: "obs_contradict",
                  kind: "observe",
                  actor: beaId,
                  span: "Miro por dónde pasar.",
                  observationResult: "Bea ve que la compuerta de servicio está abierta.",
                },
              ],
            },
          }],
        };
      }
      if (!payload.beats) return { text: "" };
      const draft = goodDraft(payload as SceneOutcome);
      draft.callback = null;
      if (payload.invitation?.destination) draft.invitation = payload.invitation.question;
      return { text: JSON.stringify(draft) };
    },
  };
  const game = new MultiplayerGame(model, "observe-strict-replay", dbPath, (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit,
  }, { strictNarration: true });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  anaId = ana.playerId;
  beaId = bea.playerId;
  const openingCursor = game.state(0, 0, 0, null).cursor;
  game.submit(ana.token, 1, "Busco marcas en las paredes.");
  game.submit(bea.token, 1, "Miro por dónde pasar.");

  let settled = game.state(0, 0, 0, null);
  for (let i = 0; i < 300 && !(settled.phase === "waiting" && settled.turn === 2) && settled.phase !== "retryable"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    settled = game.state(0, 0, 0, null);
  }
  assert.equal(settled.phase, "waiting", "hosted turn must not pause in retryable state");
  assert.equal(settled.paused, false, "hosted turn must not pause on quoted targetless observationResult");
  assert.equal(settled.turn, 2);
  assert.ok(!audit.some(({ event }) => event === "narration_fallback"), "no narration_fallback should occur");

  const dmLines = settled.narration.filter(({ kind, cursor }) => kind === "dm" && cursor > openingCursor).map(({ text }) => text).join(" ");
  assert.match(dmLines, /Ana mira alrededor y no distingue nada nuevo a simple vista/iu);
  assert.doesNotMatch(dmLines, /["«»“”]/u);
  assert.doesNotMatch(dmLines, /compuerta.*abierta/iu);
  assert.match(dmLines, /Bea mira alrededor y no distingue nada nuevo a simple vista/iu);

  const verifyStore = new SqliteCanonLog(dbPath, d20Ruleset, { readOnly: true });
  t.after(() => verifyStore.close());
  const replayed = replay(verifyStore.read(), d20Ruleset);
  assert.equal(projectScene(replayed, "observe-strict-replay")?.features.get("service_gate")?.state, "closed");
});
