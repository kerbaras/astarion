import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { createDefaultContextSystem } from "../src/context-system.js";
import type { BrainContextRequest } from "../src/context-system.js";
import type { DmModel } from "../src/model.js";
import { tableKnowledge } from "../src/table-knowledge.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import { turnPlanSchema } from "../src/turn-plan.js";
import { gmNoteChunks, searchGmNotes } from "../src/world-lore.js";

const SECRET = "The mayor owes the gnomes forty gold and hides the ledger under the well.";

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "temple_kit", title: "The Temple",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          { id: "town", name: "Town", regionId: "vale", x: 0, y: 0, initialSceneId: "square",
            description: "Low roofs around a muddy square.", gmNotes: `${SECRET}\n\nThe bell tower is hollow.` },
          { id: "temple", name: "Hollow Temple", regionId: "vale", x: 3, y: 1, initialSceneId: "nave",
            images: [{ id: "crypt", audience: "gm", src: "crypt.png", caption: "The crypt beneath the altar holds the gnome envoy." }] },
        ],
        connections: [{ id: "temple_road", between: ["town", "temple"], kind: "road" }],
        scenes: [
          { id: "square", locationId: "town", name: "Square", regionId: "vale", x: 0, y: 0, question: "Who needs help?",
            npcIds: ["warden"], features: [{ id: "gate", name: "Gate", initialState: "shut", states: ["shut"] }] },
          { id: "nave", locationId: "temple", name: "Nave", regionId: "vale", x: 3, y: 1, question: "Can the altar be saved?",
            npcIds: [], features: [] },
          { id: "nave_fallen", locationId: "temple", name: "Fallen nave", regionId: "vale", x: 3, y: 1,
            question: "What is left?", terminal: true, npcIds: [], features: [] },
        ],
        routes: [
          { id: "fight", from: "square", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "square", to: "nave", method: "social", npcId: "warden", offerId: "escort", requires: [] },
          { id: "search", from: "square", to: "nave", method: "investigation", clueId: "key", requires: [] },
          { id: "on", from: "nave", to: "nave_fallen", method: "travel", requires: [] },
        ],
      }],
      npcs: [{ id: "warden", name: "Warden", archetype: "Guard", want: "Keep the road shut", fear: "Raiders",
        boundary: "No strangers at night", voice: "Gruff", offers: [{ id: "escort", terms: "Escort us", cost: "Pay the toll" }] }],
      clues: [{ id: "key", fact: "The gate key hangs inside",
        discoveries: [{ topologyId: "vale", sceneId: "square", featureId: "gate", method: "inspect" }] }],
      objectives: [{ id: "save", topologyId: "vale", goal: "Save the temple", routeIds: ["fight", "talk", "search"] }],
      complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

function table(t: TestContext) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const context = { sessionId: "run_1", actor: "dm" };
  store.initialize(kit(), 7, { ...context, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "square", cause: { sourceId: "setup" } }, context);
  return { store, context };
}

const silentModel: DmModel = { generate: () => Promise.reject(new Error("no model in this test")) };

test("GM notes are chunked by paragraph and only the Brain gets the lookup tool", async (t) => {
  const { store, context } = table(t);
  const state = replay(store.read());
  assert.deepEqual(gmNoteChunks(state).map(({ id }) => id), ["location:town:1", "location:town:2", "location:temple:1"]);

  const system = createDefaultContextSystem({ sessionId: context.sessionId, model: silentModel });
  const knowledge = tableKnowledge(state, context.sessionId);
  const brain = system.buildBrainContext({ sessionId: context.sessionId, turn: 1, state, events: store.read(), inputs: [],
    planContext: {} as BrainContextRequest["planContext"], knowledge });
  assert.ok(!(brain instanceof Promise));
  const lookup = brain.tools?.find(({ tool }) => tool.name === "lookup_gm_notes");
  assert.ok(lookup);
  const found = await lookup.execute({ query: "ledger" }) as ReturnType<typeof searchGmNotes>;
  assert.deepEqual(found.notes.map(({ text }) => text), [SECRET]);
  const here = await lookup.execute({}) as ReturnType<typeof searchGmNotes>;
  assert.deepEqual(here.notes.map(({ placeId }) => placeId), ["town", "town"]);

  const narrator = await system.buildNarratorContext({ sessionId: context.sessionId, turn: 1, state, events: store.read(),
    outcome: { beats: [] } as never, knowledge, isPublicText: knowledge.isPublicTranscriptText });
  const narratorText = JSON.stringify(narrator);
  assert.ok(!narratorText.includes("ledger") && !narratorText.includes("crypt"), narratorText);
});

test("the prose gate refuses GM-only text and unvisited location names", (t) => {
  const { store, context } = table(t);
  const knowledge = tableKnowledge(replay(store.read()), context.sessionId);
  assert.equal(knowledge.isPublicFactText(`Everyone knows ${SECRET.toLowerCase()}`), false);
  assert.equal(knowledge.isPublicFactText("The crypt beneath the altar holds the gnome envoy."), false);
  assert.equal(knowledge.isPublicFactText("Low roofs around a muddy square."), true);
  assert.ok(knowledge.withheldSceneNames.includes("Hollow Temple"));
  assert.ok(!knowledge.withheldSceneNames.includes("Town"));
  assert.equal(knowledge.routeText("The road to Hollow Temple"), "The road to ese lugar");
});

test("a Brain-proposed off-screen scene change commits through the engine; an on-screen one is refused", (t) => {
  const { store, context } = table(t);
  const plan = turnPlanSchema.parse({
    runId: context.sessionId, turn: 1, sequence: store.read().at(-1)!.seq, inputs: [], intents: [],
    sceneChanges: [
      { locationId: "temple", sceneId: "nave_fallen", reason: "The cultists finish the rite while the party dawdles." },
      { locationId: "town", sceneId: "square", reason: "No-op on the party's own location." },
    ],
  });
  const result = executeTurnPlan(plan, store, context);
  const switched = store.read().filter(({ type }) => type === "location_scene_changed");
  assert.equal(switched.length, 1);
  assert.deepEqual(switched[0]!.payload, {
    locationId: "temple", fromSceneId: "nave", toSceneId: "nave_fallen",
    cause: { kind: "proposal", reason: "The cultists finish the rite while the party dawdles." },
  });
  assert.ok(result.committedSeqs.includes(switched[0]!.seq));
  assert.deepEqual(result.sceneChangeRejections?.map(({ locationId }) => locationId), ["town"]);

  executeTurnPlan(plan, store, context);
  assert.equal(store.read().filter(({ type }) => type === "location_scene_changed").length, 1);
  assert.equal(replay(store.read()).sceneWorld?.atlas.locations.get("temple")?.currentSceneId, "nave_fallen");
});
