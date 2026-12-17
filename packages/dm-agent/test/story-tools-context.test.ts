import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { createStoryToolsContextSystem, resolveContextSystem, tableKnowledge } from "../src/context-system.js";
import type { ContextBundle, ContextTranscript } from "../src/context-system.js";
import { createStoryToolsContextSystem as publicFactory } from "../src/index.js";
import type { DmModel, Message } from "../src/model.js";
import { MultiplayerGame } from "../src/multiplayer.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import { executeTurnPlan, narrateTurnOutcome } from "../src/turn-plan-executor.js";
import { buildPlanContext, planTurn } from "../src/turn-plan.js";

const sessionId = "story-test";
const context = { sessionId, actor: "setup" };
const inputs = [{ seat: "ana", text: "Observo el sendero." }];
const idle: DmModel = { async generate() { return {}; } };
const tools = ["search_story_transcript", "get_table_knowledge", "get_recent_beats", "get_entity_history"];
const draft = ({ beats, invitation }: SceneOutcome) => JSON.stringify({
  segments: beats.map((beat) => beat.quote === undefined
    ? { kind: "narration", text: beat.confirmedResult ?? beat.requiredText ?? beat.fact }
    : { kind: "reply", replyId: beat.ref, ...(beat.handoffLead || beat.playerCallout || beat.crossingQuote ? {} : { lead: "Responde:" }) }),
  ambience: null, callback: null, invitation: invitation?.question ?? null,
});
const invoke = (bundle: ContextBundle, name: string, args: unknown = {}) =>
  bundle.tools!.find(({ tool }) => tool.name === name)!.execute(args);

function setup(t: TestContext) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  store.initialize(campaign, 43, context, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, context);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: {
      id, name, job: "guerrero", gender: "femenino", weapon: "mandoble", armor: "ninguna",
      stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
      trainedSkills: ["atletismo", "intimidar", "supervivencia"], jobSkills: [],
      level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
      inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
      conditions: [], caido: false, zone: "cerca",
      deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
    } }, context);
  }
  return { store, events: store.read() };
}

test("the four tools search ordered shared story, track multi-seat beats, and expose only public canon", async (t) => {
  const { events } = setup(t);
  const state = replay(events, d20Ruleset);
  const world = state.sceneWorld!;
  const npc = world.npcs.get("vigia")!;
  const speaker = world.npcs.get("rastreador")!;
  const feature = world.scenes.get("crossroads")!.features.get("hito_del_sur")!;
  feature.state = "oculto";
  const announced = world.scenes.get("boveda_de_raices")!.definition.name;
  const unheard = world.scenes.get("camara_del_portal")!.definition.name;
  const previousNarration = `Ana cruzó el puente. El sendero lleva a ${announced}.`;
  const clue = world.clues.get("paso_de_la_compuerta")!;
  const secretClue = world.clues.get("mecanismo_baldosa")!;
  const provenance = { sessionId, seq: 2, actor: "dm", cause: { sourceId: "test" }, sceneId: "crossroads" };
  clue.discoveries.push({ ...provenance, recipients: ["ana"], method: "inspect", sourceId: "compuerta_lateral" },
    { ...provenance, recipients: ["bea"], method: "inspect", sourceId: "compuerta_lateral" });
  secretClue.discoveries.push({ ...provenance, recipients: ["ana"], method: "inspect", sourceId: "baldosa" },
    { ...provenance, sessionId: "other", recipients: ["bea"], method: "inspect", sourceId: "baldosa" });
  npc.utterances.push(
    { ...provenance, recipients: ["ana", "bea"], gist: "La piedra está fría.", disclosures: [] },
    { ...provenance, recipients: ["ana"], gist: "La contraseña es trébol.", disclosures: [] },
    { ...provenance, sessionId: "other", recipients: ["ana", "bea"], gist: "El mensaje de la otra mesa.", disclosures: [] },
    { ...provenance, recipients: ["ana", "bea"], gist: "Todavía estamos negociando.", disclosures: [],
      response: { kind: "deal", offerId: "salvoconducto_contencion" } },
  );
  const secretTexts = [npc.name.split(", ")[0], speaker.name.split(", ")[0], npc.want, npc.fear, npc.boundary,
    feature.name, secretClue.definition.fact, unheard, "La contraseña es trébol.", "El mensaje de la otra mesa.", "Mensaje privado.", "Dato fuera del narrador."];
  const transcript: ContextTranscript = {
    enteredAt: 10,
    narration: [
      { cursor: 1, seq: 5, text: previousNarration },
      { cursor: 2, seq: 14, text: "Ana encuentra el pasador; Bea oye agua." },
      { cursor: 3, seq: 15, text: "Mensaje privado.", recipients: ["ana"], kind: "table" },
      ...secretTexts.slice(0, 7).map((text, i) => ({ cursor: i + 4, seq: i + 16, text })),
      { cursor: 11, seq: 23, text: unheard, recipients: ["ana"], kind: "table" },
      { cursor: 12, seq: 24, text: "Dato fuera del narrador." },
    ],
    players: [
      { afterNarration: 1, afterRoll: 11, playerId: "ana", text: "¿Dónde está el pasador?" },
      { afterNarration: 1, afterRoll: 12, playerId: "bea", text: "¿Se oye agua?" },
    ],
    rolls: [{ seq: 13, text: "Ana · Investigar: 14" }],
    names: new Map([["ana", "Ana"], ["bea", "Bea"]]),
  };
  const knowledge = tableKnowledge(state, sessionId, undefined, transcript.narration);
  assert.equal(knowledge.sceneName("boveda_de_raices"), announced);
  assert.ok(knowledge.withheldSceneNames.includes(unheard));
  const system = createStoryToolsContextSystem({ sessionId, model: idle });
  const request = { sessionId, turn: 2, state, events, transcript, knowledge };
  const brain = await system.buildBrainContext({ ...request, inputs, planContext: buildPlanContext(state, events, sessionId, inputs) });
  const narrator = await system.buildNarratorContext({
    ...request, outcome: {} as SceneOutcome,
    isPublicText: (text) => text !== "Dato fuera del narrador.",
  });
  assert.equal(brain.maxToolRounds, 2);
  assert.equal(narrator.maxToolRounds, 2);
  assert.match(narrator.systemAddendum!, /llamá a get_recent_beats con scope:"current"/u);
  for (const bundle of [narrator, brain]) {
    assert.deepEqual(bundle.tools?.map(({ tool }) => tool.name), tools);
    assert.deepEqual(await invoke(bundle, tools[0], { query: "PASADOR", scope: "current", speaker: "ana" }),
      { matches: [{ kind: "player", speaker: "Ana", text: "¿Dónde está el pasador?" }] });
    assert.deepEqual(await invoke(bundle, tools[0], { scope: "previous", limit: 1 }),
      { matches: [{ kind: "dm", speaker: "DM", text: previousNarration }] });
  }
  const table = await invoke(narrator, tools[1]);
  assert.deepEqual(table, {
    currentScene: { name: "Encrucijada", features: [
      { name: "Cadena de Hierro", state: "tendida" }, { name: "Compuerta de Servicio", state: "trabada" },
    ], exits: [announced] },
    visitedScenes: ["Encrucijada"],
    knownNpcs: [
      { name: knowledge.npcLabel(npc.id), here: true, utterances: [
        { kind: "utterance", text: "La piedra está fría." },
        { kind: "deal", text: npc.offers.find(({ id }) => id === "salvoconducto_contencion")!.seal },
      ] },
      { name: knowledge.npcLabel(speaker.id), here: true, utterances: [] },
    ],
    discoveredClues: [clue.definition.fact],
    party: ["Ana", "Bea"].map((name) => ({ name, job: "guerrero", hp: 10, maxHp: 10, conditions: [], zone: "cerca" })),
  });
  const beats = await invoke(narrator, tools[2], { limit: 1 });
  assert.deepEqual(beats, { beats: [{ exchanges: [
    { kind: "player", speaker: "Ana", text: "¿Dónde está el pasador?" },
    { kind: "player", speaker: "Bea", text: "¿Se oye agua?" },
    { kind: "roll", speaker: "Tirada", text: "Ana · Investigar: 14" },
    { kind: "dm", speaker: "DM", text: "Ana encuentra el pasador; Bea oye agua." },
  ] }] });
  assert.deepEqual(await invoke(narrator, tools[2], { scope: "current" }), beats);
  assert.deepEqual(await invoke(narrator, tools[2], { scope: "previous" }),
    { beats: [{ exchanges: [{ kind: "dm", speaker: "DM", text: previousNarration }] }] });
  const history = await invoke(narrator, tools[3], { name: "aNa", limit: 2 });
  assert.deepEqual(history, {
    knownNpcs: [], party: [{ name: "Ana", job: "guerrero", hp: 10, maxHp: 10, conditions: [], zone: "cerca" }],
    visitedScenes: [], discoveredClues: [],
    matches: [{ kind: "roll", speaker: "Tirada", text: "Ana · Investigar: 14" },
      { kind: "dm", speaker: "DM", text: "Ana encuentra el pasador; Bea oye agua." }],
  });
  const results = JSON.stringify([table, beats, history, await invoke(narrator, tools[0], { limit: 20 })]);
  for (const hidden of secretTexts) {
    assert.ok(!results.includes(hidden), hidden);
    const result = await invoke(narrator, tools[3], { name: hidden });
    assert.ok(!JSON.stringify(result).includes(hidden), hidden);
  }
  const brainResults = JSON.stringify(await invoke(brain, tools[0], { limit: 20 }));
  for (const hidden of secretTexts.slice(0, -1)) assert.ok(!brainResults.includes(hidden), hidden);
  assert.equal(feature.state, "oculto");
  assert.equal(npc.utterances.length, 4);
});

test("an accessible route stays masked until its unvisited destination is heard", async (t) => {
  const { events } = setup(t);
  const state = replay(events, d20Ruleset);
  const destination = state.sceneWorld!.scenes.get("boveda_de_raices")!.definition.name;
  const transcript: ContextTranscript = { enteredAt: 0, narration: [], rolls: [], names: new Map([["ana", "Ana"]]),
    players: [{ afterNarration: 0, afterRoll: 0, playerId: "ana", text: `¿Podemos ir a ${destination}?` }] };
  const knowledge = tableKnowledge(state, sessionId, undefined, transcript.narration);
  assert.ok(knowledge.withheldSceneNames.includes(destination));
  const system = createStoryToolsContextSystem({ sessionId, model: idle });
  const bundle = await system.buildBrainContext({
    sessionId, turn: 1, state, events, transcript, knowledge, inputs, planContext: buildPlanContext(state, events, sessionId, inputs),
  });
  assert.deepEqual((await invoke(bundle, tools[1]) as { currentScene: { exits: string[] } }).currentScene.exits, ["ese lugar"]);
  assert.deepEqual(await invoke(bundle, tools[0], { query: destination }), { matches: [] });
});

test("a clarification-only turn is a separate beat from the following turn", async (t) => {
  const { events } = setup(t);
  const state = replay(events, d20Ruleset);
  const transcript: ContextTranscript = {
    enteredAt: 0,
    narration: [
      { cursor: 1, seq: 12, kind: "table", text: "¿Cuál de los dos senderos?" },
      { cursor: 2, seq: 14, kind: "dm", text: "El sendero del sur baja." },
    ],
    players: [
      { afterNarration: 0, afterRoll: 11, playerId: "ana", text: "Miro el sendero." },
      { afterNarration: 1, afterRoll: 13, playerId: "ana", text: "El del sur." },
    ],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
  };
  const system = createStoryToolsContextSystem({ sessionId, model: idle });
  const bundle = await system.buildNarratorContext({
    sessionId, turn: 3, state, events, transcript, knowledge: tableKnowledge(state, sessionId, undefined, transcript.narration),
    outcome: {} as SceneOutcome, isPublicText: () => true,
  });
  assert.deepEqual(await invoke(bundle, tools[2]), { beats: [
    { exchanges: [
      { kind: "player", speaker: "Ana", text: "Miro el sendero." },
      { kind: "table", speaker: "Mesa", text: "¿Cuál de los dos senderos?" },
    ] },
    { exchanges: [
      { kind: "player", speaker: "Ana", text: "El del sur." },
      { kind: "dm", speaker: "DM", text: "El sendero del sur baja." },
    ] },
  ] });
});

test("empty data and malformed arguments return stable results without enabling the default arm", async () => {
  const init = { sessionId, model: idle, savedState: { attemptedThrough: 10 } };
  const state = { party: new Map(), sessions: new Map(), world: { locations: new Map() }, run: {} } as ReturnType<typeof replay>;
  const knowledge = tableKnowledge(state, sessionId);
  const system = publicFactory(init);
  const baseline = resolveContextSystem(undefined, init);
  const request = { sessionId, turn: 1, state, events: [], knowledge };
  const brainRequest = { ...request, inputs: [], planContext: {} as ReturnType<typeof buildPlanContext> };
  const narratorRequest = { ...request, outcome: {} as SceneOutcome, isPublicText: () => true,
    transcript: { enteredAt: 0, narration: [], players: [], rolls: [], names: new Map() } };
  assert.equal(system.id, "story-tools");
  assert.equal(baseline.id, "default");
  assert.deepEqual(await baseline.buildBrainContext(brainRequest), {});
  const armNarrator = await system.buildNarratorContext(narratorRequest);
  assert.doesNotMatch(armNarrator.systemAddendum!, /llamá a get_recent_beats/u);
  assert.match(armNarrator.systemAddendum!, /llamá a get_table_knowledge/u);
  assert.deepEqual(await baseline.buildNarratorContext(narratorRequest), { narrationContext: armNarrator.narrationContext });
  assert.deepEqual(system.exportState?.(), baseline.exportState?.());
  const bundle = await system.buildBrainContext(brainRequest);
  assert.deepEqual(await invoke(bundle, tools[0]), { matches: [] });
  assert.deepEqual(await invoke(bundle, tools[1]), { currentScene: null, visitedScenes: [], knownNpcs: [], discoveredClues: [], party: [] });
  assert.deepEqual(await invoke(bundle, tools[2]), { beats: [] });
  assert.deepEqual(await invoke(bundle, tools[3], { name: "nadie" }),
    { visitedScenes: [], knownNpcs: [], discoveredClues: [], party: [], matches: [] });
  for (const [i, input] of [[0, { scope: "secret" }], [1, { private: true }], [2, { limit: 11 }], [3, { name: " " }]] as const) {
    assert.deepEqual(await invoke(bundle, tools[i], input), { ok: false, error: "Argumentos inválidos." });
  }
  await system.close?.();
});

function observingModel() {
  const brainResults: object[] = [];
  const narratorResults: object[] = [];
  const used = (messages: readonly Message[]) => messages.find((message): message is Extract<Message, { role: "tool" }> =>
    message.role === "tool" && message.call.id === "memory");
  const model: DmModel = {
    async generate(system, messages, offered) {
      assert.match(system, /get_recent_beats/);
      assert.deepEqual(offered.slice(-4).map(({ name }) => name), tools);
      const result = used(messages);
      if (!result) return { calls: [{ id: "memory", name: tools[2], args: {} }] };
      if (messages.at(-1) === result) brainResults.push(result.result);
      const { inputs } = JSON.parse((messages[0] as { text: string }).text) as { inputs: { seat: string; text: string }[] };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
        intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
      } }] };
    },
    narrator: {
      async generate(system, messages, offered) {
        assert.match(system, /No inventes hechos/);
        assert.deepEqual(offered.map(({ name }) => name), tools);
        const result = used(messages);
        if (!result) return { calls: [{ id: "memory", name: tools[1], args: {} }] };
        if (messages.at(-1) === result) narratorResults.push(result.result);
        return { text: draft(JSON.parse((messages[0] as { text: string }).text)) };
      },
    },
  };
  return { model, brainResults, narratorResults };
}

test("planTurn and narrateTurnOutcome expose and execute the selected story tools", async (t) => {
  const { store, events } = setup(t);
  const { model, brainResults, narratorResults } = observingModel();
  const contextSystem = createStoryToolsContextSystem({ sessionId, model });
  const plan = await planTurn(model, {
    sessionId, runId: sessionId, turn: 1, state: replay(events, d20Ruleset), events, inputs, contextSystem,
  });
  assert.equal(plan.intents[0].kind, "observe");
  assert.deepEqual(brainResults, [{ beats: [] }]);
  const execution = executeTurnPlan(plan, store, context);
  const narration = await narrateTurnOutcome(model, {
    sessionId, state: replay(store.read(), d20Ruleset), events: store.read(), execution, contextSystem,
  });
  assert.equal(narration.fallback, false);
  assert.match(JSON.stringify(narratorResults), /Encrucijada/);
});

test("MultiplayerGame accepts the factory and reads previous player asks across hosted beats", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-story-tools-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { model, brainResults, narratorResults } = observingModel();
  const game = new MultiplayerGame(model, sessionId, join(dir, "game.sqlite"), () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: loadDemoKitCampaign(),
  }, { contextSystem: createStoryToolsContextSystem });
  t.after(async () => { await game.close(); });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  for (const [turn, a, b] of [[1, "Observo la cadena.", "Escucho el agua."], [2, "Miro el hito.", "Vigilo atrás."]] as const) {
    game.submit(ana.token, turn, a);
    game.submit(bea.token, turn, b);
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  }
  assert.deepEqual(brainResults.length, 2);
  assert.match(JSON.stringify(brainResults[1]), /Escucho el agua\./);
  assert.equal(narratorResults.length, 2);
});
