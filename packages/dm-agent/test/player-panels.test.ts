import assert from "node:assert/strict";
import { test } from "node:test";
import { propose, replay, startRun } from "@astarion/engine";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { playerScene } from "../src/player-panels.js";

test("kit panels show only this seat's discovered clues and ungated routes in the active scene", () => {
  const kit: CampaignPackageV2 = {
    schemaVersion: 2, id: "gate_kit", title: "The Gate",
    ruleset: { id: "astarion-d20", version: "0.3.0" },
    language: "es", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "South" }],
      topologies: [{
        id: "gate", entrySceneId: "yard",
        scenes: [
          { id: "yard", name: "Patio", regionId: "south", x: 0, y: 0, question: "DM question",
            sensoryFrame: "Se escucha el agua.", npcIds: ["guard"],
            features: [{ id: "tile", name: "Concealed tile", initialState: "hidden", states: ["hidden"] }],
            clocks: [{ id: "alarm", name: "Secret clock", segments: 2, signal: "Footsteps",
              onFillComplicationId: "bell" }] },
          { id: "gatehouse", name: "Garita oculta", regionId: "south", x: 1, y: 0,
            question: "What next?", terminal: true, npcIds: [], features: [] },
          { id: "bridge", name: "Puente", regionId: "south", x: 0, y: 1,
            question: "Go back?", npcIds: [], features: [] },
        ],
        routes: [
          { id: "fight", from: "yard", to: "gatehouse", method: "combat", npcId: "guard", requires: [] },
          { id: "talk", from: "yard", to: "gatehouse", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "gatehouse", method: "investigation", clueId: "latch", requires: [] },
          { id: "cross", from: "yard", to: "bridge", method: "travel", requires: [] },
          { id: "shortcut", from: "yard", to: "gatehouse", method: "travel", requires: ["search"] },
          { id: "return", from: "bridge", to: "yard", method: "travel", requires: [] },
        ],
      }],
      npcs: [{ id: "guard", name: "Vigía", archetype: "Sentry", want: "Unshared motive", fear: "Flooding",
        boundary: "No breach", voice: "Blunt", offers: [{ id: "proof", terms: "A deal", cost: "Inspect" }] }],
      clues: [{ id: "latch", fact: "La baldosa oculta un pasador.",
        discoveries: [{ topologyId: "gate", sceneId: "yard", method: "inspect", featureId: "tile" }] }],
      objectives: [{ id: "entry", topologyId: "gate", goal: "Get inside", routeIds: ["fight", "talk", "search"] }],
      complications: [{ id: "bell", topologyId: "gate", sceneId: "yard", cue: "A bell rings" }],
      twists: [], bosses: [], palettes: [],
    },
  };
  const context = { sessionId: "game", actor: "dm" };
  const cause = { sourceId: "fixture" };
  const events = startRun(kit, 12, context);
  for (const playerId of ["hero_1", "hero_2"]) {
    events.push(propose(events, { type: "set_sheet", playerId, sheet: { name: playerId } }, context));
  }
  const record = (command: Parameters<typeof propose>[1]) => events.push(propose(events, command, context));
  const scene = (playerId: string, narration?: Parameters<typeof playerScene>[4]) =>
    playerScene(replay(events), context.sessionId, playerId, undefined, narration);
  record({ type: "enter_scene", sceneId: "yard", cause });
  const publicScene = { name: "Patio", frame: "Se escucha el agua.", clues: [], options: ["Seguir por el camino"] };
  assert.deepEqual(scene("hero_1"), publicScene);
  assert.deepEqual(scene("hero_1", [{ text: "El sendero lleva al Puente.", recipients: ["hero_1"] }]), publicScene);
  assert.deepEqual(scene("hero_1", [{ kind: "table", text: "¿Vamos al Puente?" }]), publicScene);
  const heard = [{ text: "El sendero lleva al Puente." }];
  assert.deepEqual(scene("hero_2", heard), { ...publicScene, options: ["Ir a Puente"] });
  record({ type: "reveal_clue", sceneId: "yard", clueId: "latch", method: "inspect", sourceId: "tile",
    recipients: ["hero_1"], cause });
  const searched = { ...publicScene, options: ["Seguir por el camino", "Ir a Puente"] };
  assert.deepEqual(scene("hero_1", heard), { ...searched, clues: ["La baldosa oculta un pasador."] });
  assert.deepEqual(scene("hero_2", heard), searched);
  record({ type: "travel", sceneId: "yard", routeId: "cross", actorIds: ["hero_1", "hero_2"], cause });
  assert.deepEqual(scene("hero_1"), { name: "Puente", frame: undefined, clues: [], options: ["Ir a Patio"] });
  record({ type: "travel", sceneId: "bridge", routeId: "return", actorIds: ["hero_1", "hero_2"], cause });
  assert.deepEqual(scene("hero_1")?.clues, ["La baldosa oculta un pasador."]);
  assert.deepEqual(scene("hero_1")?.options, ["Seguir por el camino", "Ir a Puente"]);
});
