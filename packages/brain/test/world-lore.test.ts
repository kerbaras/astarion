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
import { buildSceneOutcome } from "../src/scene-outcome.js";
import { tableKnowledge } from "../src/table-knowledge.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import { buildPlanContext, turnPlanSchema } from "../src/turn-plan.js";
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

function table(t: TestContext, campaign = kit()) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const context = { sessionId: "run_1", actor: "dm" };
  store.initialize(campaign, 7, { ...context, actor: "setup" });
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

test("the prose gate refuses a hidden clue or GM note quoted mid-sentence without its closing period", (t) => {
  const campaign = kit();
  campaign.kit.clues[0].fact = "The gate key hangs inside.";
  const { store, context } = table(t, campaign);
  const knowledge = tableKnowledge(replay(store.read()), context.sessionId);
  assert.equal(knowledge.isPublicFactText("So the gate key hangs inside, and nobody knows."), false);
  assert.equal(knowledge.isPublicFactText(`${SECRET.slice(0, -1)}, and you know it.`), false);
  assert.equal(knowledge.isPublicFactText("Low roofs around a muddy square, and nobody knows."), true);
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

test("visiting an affected location does not turn hidden effect events into callbacks", (t) => {
  const { store, context } = table(t);
  const applied = store.record({ type: "apply_effect", target: { kind: "location", id: "temple" },
    name: "Silent mark", text: "An invisible mark burns on the altar.", durationMinutes: 1 }, context);
  const ended = store.record({ type: "end_effect", effectId: `effect-${applied.seq}`, reason: "Dispelled" }, context);
  const entered = store.record({ type: "enter_scene", sceneId: "nave", routeId: "search", cause: { sourceId: "setup" } }, context);
  const events = store.read();
  const state = store.project();
  const plan = turnPlanSchema.parse({ runId: context.sessionId, turn: 2, sequence: entered.seq, inputs: [], intents: [] });
  const execution = executeTurnPlan(plan, store, context);
  const outcome = buildSceneOutcome({ events, state, sessionId: context.sessionId, execution, delivered: [] });
  assert.equal(outcome.scene?.name, "Nave", "the formerly unvisited location is now visible");
  assert.ok(!outcome.callbacks.some(({ ref }) => ref === `callback:e${applied.seq}` || ref === `callback:e${ended.seq}`));
});

test("NPC directions to an unvisited location remain public transcript text", (t) => {
  const { store, context } = table(t);
  const knowledge = tableKnowledge(store.project(), context.sessionId);
  assert.ok(knowledge.withheldSceneNames.includes("Hollow Temple"));
  assert.equal(knowledge.isPublicTranscriptText("Follow the eastern road to Hollow Temple."), true);
});

test("private off-screen effects do not hide a known NPC's name", (t) => {
  const { store, context } = table(t);
  const cause = { sourceId: "setup" };
  store.record({ type: "record_npc_utterance", sceneId: "square", npcId: "warden", cause,
    gist: "I am the Warden.", disclosures: [], recipients: ["ana"] }, context);
  store.record({ type: "enter_scene", sceneId: "nave", routeId: "search", cause }, context);
  const effect = { name: "Silent mark", text: "A secret mark burns.", endsWhen: "The bell tolls twice" };
  const applied = store.record({ type: "apply_effect", target: { kind: "npc", id: "warden" },
    durationMinutes: 1, ...effect }, context);
  const check = () => {
    const state = store.project();
    const knowledge = tableKnowledge(state, context.sessionId, ["ana"]);
    assert.equal(state.sessions.get(context.sessionId)?.sceneId, "nave");
    assert.equal(knowledge.knowsName("warden"), true);
    assert.equal(knowledge.isPublicTranscriptText("The Warden can help."), true);
    for (const term of Object.values(effect)) assert.equal(knowledge.isPublicTranscriptText(term), false, term);
  };
  check();
  store.record({ type: "end_effect", effectId: `effect-${applied.seq}`, reason: "Dispelled" }, context);
  check();
});

test("a wait expires a timed effect applied in the same plan", (t) => {
  const { store, context } = table(t);
  const plan = turnPlanSchema.parse({
    runId: context.sessionId, turn: 1, sequence: store.project().seq, inputs: [], intents: [],
    tableActions: {
      applyEffects: [{ target: { kind: "party" }, name: "Ward", text: "A warm light surrounds the party.", durationMinutes: 3 }],
      passTime: { minutes: 3, reason: "The party waits" },
    },
  });
  const execution = executeTurnPlan(plan, store, context);
  const committed = store.read().filter(({ seq }) => execution.committedSeqs.includes(seq));
  assert.deepEqual(committed.map(({ type }) => type), ["effect_applied", "time_passed", "effect_ended"]);
  assert.deepEqual(committed[2].payload, { effectId: `effect-${committed[0].seq}`, cause: { kind: "expired" } });
  assert.deepEqual(buildPlanContext(store.project(), store.read(), context.sessionId, []).tables?.effects, []);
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

const MILLER = "The miller saw lights at the temple last night.";
const WARDEN = "A peddler sells cursed charms by the old mill.";

function tablesTable(t: TestContext) {
  const input = kit();
  input.kit.topologies[0].tables = [
    { id: "town_tales", name: "Town Tales", die: 2, scope: { kind: "location", locationId: "town" },
      triggers: [{ on: "gather_rumors" }], skipHeard: true,
      entries: [{ range: [1, 1], kind: "cue", cue: MILLER }, { range: [2, 2], kind: "cue", cue: WARDEN }] },
    { id: "temple_omen", name: "Temple Omen", die: 4, scope: { kind: "location", locationId: "temple" },
      entries: [{ range: [1, 4], kind: "cue", cue: "The altar candles gutter all at once." }] },
  ];
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const context = { sessionId: "run_1", actor: "dm" };
  store.initialize(input, 7, { ...context, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "square", cause: { sourceId: "setup" } }, context);
  return { store, context };
}

test("the Game Master's table rolls commit through the engine once, and a rumor is public only once it is told", (t) => {
  const { store, context } = tablesTable(t);
  const gate = () => tableKnowledge(replay(store.read()), context.sessionId);
  assert.equal(gate().isPublicFactText(MILLER), false, "unrolled rumors are GM-only");
  const view = buildPlanContext(replay(store.read()), store.read(), context.sessionId, []).tables!;
  assert.deepEqual(view.rollable.map(({ id }) => id), ["town_tales"], "the Brain sees only tables valid here");
  const plan = turnPlanSchema.parse({
    runId: context.sessionId, turn: 1, sequence: store.read().at(-1)!.seq, inputs: [], intents: [],
    tableActions: { rolls: [
      { rumors: true, reveal: true, reason: "Ana asks the barkeep" },
      { tableId: "temple_omen", reason: "Not here" },
    ] },
  });
  const result = executeTurnPlan(plan, store, context);
  const [rolled] = store.read().filter((event) => event.type === "kit_table_rolled");
  const revealed = store.read().filter((event) => event.type === "table_result_revealed");
  assert.equal(revealed.length, 1);
  assert.ok(result.committedSeqs.includes(rolled!.seq) && result.committedSeqs.includes(revealed[0]!.seq));
  assert.deepEqual(result.tableRejections, [{ action: "rolls", reason: "Table temple_omen cannot be rolled where the party is" }]);
  const told = rolled!.type === "kit_table_rolled" && rolled!.payload.entryIndex === 0 ? MILLER : WARDEN;
  const untold = told === MILLER ? WARDEN : MILLER;
  assert.equal(gate().isPublicFactText(told), true, "a told rumor is public");
  assert.equal(gate().isPublicFactText(untold), false, "the other rumor stays GM-only");
  assert.deepEqual(buildPlanContext(replay(store.read()), store.read(), context.sessionId, []).tables!.recentRolls,
    [{ rollSeq: rolled!.seq, tableId: "town_tales", face: rolled!.type === "kit_table_rolled" ? rolled!.payload.face : 0,
      result: told, known: true }]);

  executeTurnPlan(plan, store, context);
  assert.equal(store.read().filter((event) => event.type === "kit_table_rolled").length, 1, "a replayed plan rolls nothing new");
});
