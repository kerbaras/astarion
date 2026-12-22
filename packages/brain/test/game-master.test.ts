import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { activeEffects, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { createGameMasterContextSystem, createLongQdrantGameMasterContextSystem, tableKnowledge } from "../src/context-system.js";
import type { BrainContextRequest, ContextBundle, ContextTranscript, NarratorContextRequest, StorytellerState } from "../src/context-system.js";
import type { DmModel, Tool } from "../src/model.js";
import { DmTracer, observeGeneration } from "../src/observability.js";
import type { TurnTrace } from "../src/observability.js";
import { buildSceneOutcome } from "../src/scene-outcome.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import { executeTurnPlan, narrateTurnOutcome } from "../src/turn-plan-executor.js";
import { buildPlanContext, planTurn, turnPlanSchema } from "../src/turn-plan.js";
import type { OpenItem } from "../src/open-items.js";
import type { PlanContext, TableActions, TurnPlan } from "../src/turn-plan.js";

const sessionId = "gm-test";
const idle: DmModel = { async generate() { return { text: "" }; } };

function setup(t: TestContext, withHiddenEntity = false) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  if (withHiddenEntity) {
    const location = topology.scenes.find(({ id }) => id === topology.entrySceneId)!;
    topology.entities = [...topology.entities ?? [], {
      id: "hidden_sprite", name: "Unseen Sprite", initialLocationId: location.locationId ?? location.id, hidden: true,
    }];
  }
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const init = { sessionId, actor: "setup" };
  store.initialize(campaign, 43, init, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, init);
  const sheet: CharacterSheet = {
    id: "ana", name: "Ana", job: "guerrero", gender: "femenino", weapon: "mandoble", armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: ["atletismo"], jobSkills: [],
    level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
    inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [], caido: false, zone: "cerca", deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
  store.record({ type: "set_sheet", playerId: "ana", sheet }, init);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, sessionId);
  const hidden = knowledge.hiddenTerms[0] ?? knowledge.withheldNames[0];
  assert.ok(hidden, "the demo scene withholds something");
  const transcript: ContextTranscript = { enteredAt: 1, narration: [], players: [], rolls: [], names: new Map([["ana", "Ana"]]) };
  const isPublicText = (text: string) => knowledge.isPublicTranscriptText(text);
  const brainRequest = (turn: number) => ({ sessionId, turn, state, events, inputs: [], planContext: {} as PlanContext,
    transcript, knowledge } as BrainContextRequest);
  const narratorRequest = (turn: number) => ({ sessionId, turn, state, events, outcome: { beats: [] } as unknown as SceneOutcome,
    transcript, knowledge, isPublicText } as NarratorContextRequest);
  return { store, state, events, knowledge, hidden, isPublicText, brainRequest, narratorRequest };
}

const plan = (turn: number, narratorCue: TurnPlan["narratorCue"]) =>
  ({ runId: sessionId, turn, sequence: 1, inputs: [], intents: [], narratorCue }) as TurnPlan;

test("the Game Master graph fans out to its sub-agents and gives the Brain every delegation tool, each node traced", async (t) => {
  const { brainRequest } = setup(t);
  const traces: TurnTrace[] = [];
  const system = createGameMasterContextSystem({ sessionId, model: idle });
  assert.equal(system.id, "game-master");
  let bundle: ContextBundle = {};
  await new DmTracer((trace) => { traces.push(trace); }).turn(sessionId, "turn-1", async () => {
    bundle = await system.buildBrainContext(brainRequest(1));
    return "done";
  });
  const tools = bundle.tools?.map(({ tool }) => tool.name) ?? [];
  for (const name of ["remember_story", "consult_storyteller", "rules_lookup", "act", "map_overview", "detect", "investigate"]) {
    assert.ok(tools.includes(name), `${name} offered`);
  }
  assert.ok(!tools.includes("describe"), "describe is narrator-only");
  assert.equal(bundle.narratorCue, true);
  assert.ok(!bundle.tools?.some(({ tool }) => tool.name === "rules_preview"), "the commit gate already adjudicates every intent");
  assert.ok(!bundle.tools?.some(({ tool }) => tool.name === "rules_ruling"), "act rules and validates free-form actions in one call");
  assert.equal(bundle.maxToolRounds, 2);
  assert.match(bundle.systemAddendum ?? "", /^## Game Master/u);
  assert.match(bundle.systemAddendum ?? "", /Rulekeeper:.*\n[\s\S]*Cartographer:/u);
  const [brief] = bundle.messages ?? [];
  assert.ok(brief?.role === "user" && JSON.parse(brief.text).cueSheet, "the Storyteller's cue sheet reaches the Brain");
  const spans = traces[0].observations.filter(({ kind }) => kind === "tool").map(({ name }) => name).sort();
  assert.deepEqual(spans, ["game-master.cartographer", "game-master.rulekeeper", "game-master.storyteller"]);
});

test("the narrator reads only this turn's public Game Master cue, with seats by name and one tool round", async (t) => {
  const { hidden, narratorRequest } = setup(t);
  const system = createGameMasterContextSystem({ sessionId, model: idle });
  system.onPlan?.(plan(2, { focus: "Que Ana sienta que la escucharon.", spotlight: ["ana"], pacing: "linger" }));
  const bundle = await system.buildNarratorContext(narratorRequest(2));
  const cue = bundle.messages?.flatMap((message) => message.role === "user" ? [message.text] : [])
    .find((text) => text.includes("gameMasterCue"));
  assert.deepEqual(JSON.parse(cue!), { gameMasterCue: { focus: "Que Ana sienta que la escucharon.", spotlight: ["Ana"], pacing: "linger" } });
  assert.match(bundle.systemAddendum ?? "", /gameMasterCue/u);
  assert.equal(bundle.maxToolRounds, 1);
  const tools = bundle.tools?.map(({ tool }) => tool.name) ?? [];
  assert.ok(tools.includes("describe"), "describe is offered to the narrator");
  assert.ok(!tools.includes("detect"), "detect is Brain-only");
  assert.ok(!JSON.stringify(bundle.messages).includes("gatedCues"));
  assert.ok(!bundle.tools?.some(({ tool }) => tool.name === "investigate"));

  const stale = await system.buildNarratorContext(narratorRequest(3));
  assert.ok(!JSON.stringify(stale.messages ?? []).includes("gameMasterCue"), "a cue belongs to its own turn");

  system.onPlan?.(plan(4, { focus: `Ana descubre ${hidden}.` }));
  const leaked = await system.buildNarratorContext(narratorRequest(4));
  assert.ok(!JSON.stringify(leaked).includes(hidden), "hidden canon never reaches the narrator");
  assert.ok(!JSON.stringify(leaked.messages ?? []).includes("gameMasterCue"));
});

test("long Qdrant memory keeps only the newest public history that fits the configured window", async (t) => {
  const { brainRequest } = setup(t);
  const model: DmModel = { async generate() { return { text: "{}" }; } };
  const factory = createLongQdrantGameMasterContextSystem({
    url: undefined, contextWindowTokens: 1_000, async embed(texts) { return texts.map(() => [1, 0]); },
  });
  const system = factory({ sessionId, model });
  t.after(() => system.close?.());
  const brain = brainRequest(5);
  const lines = [1, 2, 3, 4].map((n) => `Línea ${n}: ${"marea ".repeat(50)}`);
  const transcript: ContextTranscript = {
    enteredAt: 1, names: brain.transcript!.names, players: [], rolls: [],
    narration: lines.map((text, i) => ({ cursor: i + 1, seq: i + 1, text })),
  };
  const context = await system.buildBrainContext({ ...brain, transcript });
  const history = context.messages?.flatMap((message) => message.role === "user" ? [JSON.parse(message.text)] : [])
    .find((payload) => payload.publicTableHistory)?.publicTableHistory;
  assert.deepEqual(history, lines.slice(-2).map((text) => ({ speaker: "DM", text })));
});

test("investigate gets the saved Storyteller gate only on the Brain side", async (t) => {
  const { state, brainRequest, narratorRequest, knowledge, isPublicText } = setup(t);
  const secret = "La firma pertenece a una falsificadora.";
  const savedState: StorytellerState = {
    version: 1, lastUpdatedSeq: state.seq,
    gmBrief: { activeGoals: [], openThreads: [], worldMotion: [], nextFocus: "", frustration: "none" },
    narratorBrief: { storyBeat: "", callbacks: [], avoidRepeating: [], pacingNote: "" },
    cueSheet: { freeCues: [], gatedCues: [{ id: "sello_fractal", trigger: "Revisar la firma", secret }] },
  };
  const system = createGameMasterContextSystem({ sessionId, model: idle, savedState });
  const brain = await system.buildBrainContext(brainRequest(2));
  const tool = brain.tools?.find(({ tool }) => tool.name === "investigate");
  assert.ok(tool);
  const traces: TurnTrace[] = [];
  await new DmTracer((trace) => { traces.push(trace); }).turn(sessionId, "investigate", async () => {
    const result = await tool.execute({ actor: "ana", target: "sello_fractal" });
    assert.match(JSON.stringify(result), /"hiddenFromNarrator":true/u);
    assert.ok(JSON.stringify(result).includes(secret));
    return "done";
  });
  assert.ok(traces[0].observations.some(({ name }) => name === "rulekeeper.investigate"));
  system.onPlan?.(plan(2, { focus: secret, ambience: [secret] }));
  const narrator = await system.buildNarratorContext(narratorRequest(2));
  assert.ok(!narrator.tools?.some(({ tool }) => tool.name === "investigate"));
  assert.ok(!JSON.stringify(narrator.messages).includes(secret));
  assert.ok(!JSON.stringify(system.chimeInCues?.({ sessionId, state, knowledge, isPublicText }) ?? {}).includes(secret));
});

test("long Qdrant memory augments the Game Master, narrator and Storyteller without indexing private text", async (t) => {
  const { brainRequest, narratorRequest, hidden } = setup(t);
  const collections = new Map<string, number[]>();
  const stories: { id: number; revealed: boolean }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname;
    const [, collection, points] = path.match(/^(\/collections\/astarion_[\w-]+)(\/points(?:\/search)?)?$/u)!;
    const body = request.body ? JSON.parse(String(request.body)) : undefined;
    if (collection.startsWith("/collections/astarion_story_")) {
      if (points === "/points" && request.method === "PUT") {
        stories.push(...body.points.map(({ id, payload }: { id: number; payload: { revealed: boolean } }) => ({ id, ...payload })));
      } else if (points === "/points/search") {
        const narrator = body.filter?.must?.[0]?.key === "revealed";
        return Response.json({ result: stories.filter(({ revealed }) => !narrator || revealed).slice(0, body.limit) });
      }
      if (request.method === "DELETE") stories.length = 0;
      return Response.json({ result: true });
    }
    if (!points && request.method === "PUT") {
      assert.deepEqual(body, { vectors: { size: 1536, distance: "Cosine" } });
      assert.ok(!collections.has(collection));
      collections.set(collection, []);
    } else if (points === "/points" && request.method === "PUT") {
      for (const point of body.points) {
        assert.deepEqual(Object.keys(point), ["id", "vector"]);
        collections.get(collection)!.push(point.id);
      }
    } else if (points === "/points/search" && request.method === "POST") {
      const ids: number[] = body.filter.must[0].has_id;
      assert.ok(ids.every((id) => collections.get(collection)!.includes(id)));
      return Response.json({ result: ids.slice(0, 1).map((id) => ({ id })) });
    } else if (!points && request.method === "DELETE") {
      assert.ok(collections.delete(collection));
    } else {
      assert.fail(`Unexpected Qdrant request: ${request.method} ${url}`);
    }
    return Response.json({ result: true });
  });
  const embedded: string[] = [];
  const retrievals: string[] = [];
  const prompts: string[] = [];
  const model: DmModel = { async generate(_system, messages) {
    prompts.push(JSON.stringify(messages));
    return { text: "{}" };
  } };
  const factory = createLongQdrantGameMasterContextSystem({
    url: undefined,
    async embed(texts) {
      embedded.push(...texts);
      return texts.map(() => [1, 0]);
    },
    onRetrieval(role) { retrievals.push(role); },
  });
  const system = factory({ sessionId, model });
  assert.equal(system.id, "gm-long-qdrant");
  const brain = brainRequest(9);
  const transcript: ContextTranscript = {
    enteredAt: 12, names: brain.transcript!.names,
    narration: [
      { cursor: 1, seq: 1, text: "El farol de mica quedó en el muelle." },
      { cursor: 2, seq: 3, text: "¿Te referís al farol?", kind: "table", clarification: true },
      { cursor: 3, seq: 4, text: "Mensaje privado", recipients: ["ana"] },
      { cursor: 4, seq: 5, text: `Un secreto: ${hidden}` },
      { cursor: 5, seq: 6, text: "Diagnóstico interno", kind: "table" },
      { cursor: 6, seq: 12, text: "El mar sigue agitado." },
      { cursor: 7, seq: 13, text: "La lluvia no afloja." },
    ],
    players: [
      { playerId: "ana", afterNarration: 1, afterRoll: 1, text: "Voy a guardar el farol." },
      { playerId: "ana", afterNarration: 7, afterRoll: 13, text: "¿Dónde quedó el farol?" },
    ],
    rolls: [{ seq: 2, text: "Percepción: 17." }],
  };
  system.onPlan?.(plan(9, { focus: "El farol", pacing: "linger" }));
  const [planContext, voice] = await Promise.all([
    system.buildBrainContext({ ...brain, transcript, inputs: [{ seat: "ana", text: "¿Dónde quedó el farol?" }],
      openItems: [{ id: "owed-lantern", kind: "owed_answer", owedBy: "dm", owedTo: ["ana"], what: "¿Dónde quedó el farol?",
        status: "open", span: "¿Dónde quedó el farol?", settleWith: { kind: "replyAnswers" } }] }),
    system.buildNarratorContext({ ...narratorRequest(9), transcript, isPublicText: (text) => !text.includes("lluvia") }),
  ]);
  const payloads = (result: ContextBundle) => result.messages?.flatMap((message) => message.role === "user" ? [JSON.parse(message.text)] : []) ?? [];
  const history = payloads(planContext).find((payload) => payload.publicTableHistory).publicTableHistory;
  assert.deepEqual(history.slice(0, 4), [
    { speaker: "DM", text: "El farol de mica quedó en el muelle." },
    { speaker: "Ana", text: "Voy a guardar el farol." },
    { speaker: "Mesa (tirada)", text: "Percepción: 17." },
    { speaker: "Mesa", text: "¿Te referís al farol?" },
  ]);
  assert.ok(payloads(planContext).some((payload) => payload.storytellerBrief));
  assert.match(planContext.systemAddendum!, /owed-lantern/u);
  assert.equal(payloads(voice).some((payload) => payload.gameMasterCue), true);
  const canon = payloads(voice).find((payload) => payload.grafoHistoria).grafoHistoria;
  assert.ok(canon.nodos.length && canon.nodos.every(({ revealed, secrets }: { revealed: boolean; secrets?: unknown }) => revealed && !secrets),
    "the narrator reads only story entries the players have learned");
  assert.ok(!JSON.stringify(canon).includes(hidden));
  assert.doesNotMatch(JSON.stringify(voice.messages), /lluvia/u);
  for (const bundle of [planContext, voice]) {
    const quotes = payloads(bundle).find((payload) => payload.memoriaPublica).memoriaPublica;
    assert.deepEqual(quotes, [{ speaker: "DM", text: "El farol de mica quedó en el muelle." }]);
    const memory = JSON.stringify(payloads(bundle).filter((payload) => payload.publicTableHistory || payload.memoriaPublica));
    assert.ok(!memory.includes(hidden));
    assert.doesNotMatch(memory, /Mensaje privado|Diagnóstico interno/u);
  }
  await planContext.tools?.find(({ tool }) => tool.name === "consult_storyteller")?.execute({ question: "¿Cómo retomar el farol?" });
  await system.onTurnEnd?.({ ...brain, model, transcript });
  assert.equal(prompts.filter((prompt) => prompt.includes("publicTableHistory") && prompt.includes("memoriaPublica")).length, 2);
  assert.deepEqual(retrievals.sort(), ["brain", "narrator", "narrator", "storyteller", "storyteller", "storyteller", "storyteller"],
    "history and the story graph each answer the narrator and both Storyteller calls");
  assert.ok(!embedded.some((input) => input.includes(hidden) || /Mensaje privado|Diagnóstico interno/u.test(input)));
  assert.equal(embedded.filter((input) => input.includes("El farol de mica quedó en el muelle.")).length, 1);
  assert.equal(collections.size, 1);
  assert.ok(stories.length);
  await system.close?.();
  assert.equal(stories.length, 0);
  assert.equal(collections.size, 0);
});

test("apply previews engine legality and commits timed effects without disclosing hidden targets", async (t) => {
  const { store, state, brainRequest, narratorRequest } = setup(t, true);
  const system = createGameMasterContextSystem({ sessionId, model: idle });
  const brain = await system.buildBrainContext(brainRequest(1));
  const apply = brain.tools?.find(({ tool }) => tool.name === "apply");
  assert.ok(apply, "the Game Master can delegate to apply");
  const ward = { name: "Ward", text: "Ana shimmers.", target: { kind: "hero", id: "ana" }, durationMinutes: 3 } as const;
  const secret = { name: "Hidden beacon", text: "A secret signal pulses.", target: { kind: "entity", id: "hidden_sprite" },
    durationMinutes: 3 } as const;
  const crossReference = { ...ward, name: "Distant glow", text: "The Unseen Sprite lights up Ana." };
  const unknown = { ...ward, target: { kind: "npc", id: "missing" } } as const;
  const proposals = [];
  assert.deepEqual(activeEffects(state), []);
  assert.match(JSON.stringify(await apply.execute({})), /error.*durationMinutes/su);
  assert.deepEqual(await apply.execute(unknown), { error: "Unknown effect target: npc missing" });
  const party = { ...ward, target: { kind: "party" } };
  assert.deepEqual(await apply.execute(party), { proposal: party });
  for (const effect of [ward, secret, crossReference]) {
    const result = await apply.execute(effect);
    assert.deepEqual(result, { proposal: effect });
    proposals.push(effect);
  }
  assert.equal(store.read().at(-1)!.seq, state.seq, "the tool only proposes");

  const context = { sessionId, actor: "dm" };
  const run = (turn: number, tableActions: TableActions) => {
    const accepted = turnPlanSchema.parse({ runId: sessionId, turn, sequence: store.project().seq, inputs: [], intents: [], tableActions });
    const execution = executeTurnPlan(accepted, store, context);
    const outcome = buildSceneOutcome({ events: store.read(), state: store.project(), sessionId, execution, delivered: [] });
    return { accepted, execution, outcome };
  };
  const { accepted, execution, outcome } = run(1, { applyEffects: [...proposals, unknown] });
  assert.deepEqual(execution.tableRejections, [{ action: "applyEffects", reason: "Unknown effect target: npc missing" }]);
  assert.ok(outcome.beats.some(({ fact }) => fact === ward.text));
  assert.ok(!JSON.stringify(outcome).includes(secret.text));
  assert.ok(!JSON.stringify(outcome).includes("Unseen Sprite"));
  const effects = buildPlanContext(store.project(), store.read(), sessionId, []).tables!.effects;
  assert.deepEqual(effects.map(({ name, minutesLeft }) => [name, minutesLeft]),
    [[ward.name, 3], [secret.name, 3], [crossReference.name, 3]]);
  executeTurnPlan(accepted, store, context);
  assert.equal(store.read().filter(({ type }) => type === "effect_applied").length, 3);

  const request = narratorRequest(1);
  const knowledge = tableKnowledge(store.project(), sessionId);
  system.onPlan?.({ ...accepted, narratorCue: { focus: secret.text } });
  const narrator = await system.buildNarratorContext({ ...request, outcome, state: store.project(), events: store.read(), knowledge,
    isPublicText: knowledge.isPublicTranscriptText });
  assert.ok(!narrator.tools?.some(({ tool }) => tool.name === "apply"));
  assert.ok(!JSON.stringify(narrator).includes(secret.text), "the cue cannot relay a private effect, even without naming the entity");

  const expired = run(2, { passTime: { minutes: 3, reason: "The party waits" } });
  assert.deepEqual(activeEffects(store.project()), []);
  assert.ok(expired.outcome.beats.some(({ fact }) => fact === "Ward se termina."));
  assert.ok(!JSON.stringify(expired.outcome).includes(secret.name));
});

test("the Narrator voices a Game Master beat from public direction and scene context, and traces a repair", async (t) => {
  const { state, events, hidden } = setup(t);
  const storyteller: StorytellerState = {
    version: 1, lastUpdatedSeq: state.seq,
    gmBrief: { activeGoals: [], openThreads: [], worldMotion: ["El reloj secreto del Director."], nextFocus: "", frustration: "none" },
    narratorBrief: { storyBeat: "Sostené el silencio después de la pregunta.", callbacks: [], avoidRepeating: [], pacingNote: "" },
    cueSheet: { freeCues: [], gatedCues: [{ id: "private", trigger: "Apertura", secret: hidden }] },
  };
  const transcript: ContextTranscript = {
    enteredAt: 2,
    narration: [
      { cursor: 1, seq: 1, text: "El camino se perdió entre los árboles." },
      { cursor: 2, seq: 2, text: "La lluvia repica sobre la piedra." },
      { cursor: 3, seq: 2, text: "Mensaje privado.", recipients: ["ana"] },
    ],
    players: [{ afterNarration: 2, afterRoll: 2, playerId: "ana", text: "¿Hay alguien ahí?" }],
    rolls: [{ seq: 2, text: "Ana sacó 14 en Percepción." }],
    names: new Map([["ana", "Ana"]]),
    publishedSummary: "Ana buscó refugio y decidió seguir el camino.",
  };
  const prompts: { system: string; lines: string[] }[] = [];
  const model: DmModel = {
    async generate() { assert.fail("narration must use the dedicated model"); },
    narrator: { generate: observeGeneration("fake", "voice", {}, async (system, messages) => {
      const lines = messages.flatMap((message) => message.role === "user" ? [message.text] : []);
      prompts.push({ system, lines });
      if (prompts.length === 1) return { text: "No es un borrador JSON." };
      return { text: JSON.stringify({ ambience: null, segments: [], callback: null, invitation: "Ana, ¿qué hacés ahora?" }) };
    }) },
  };
  const contextSystem = createGameMasterContextSystem({ sessionId, model, savedState: storyteller });
  const turnPlan = { ...plan(2, { focus: "Dejá espacio para Ana.", spotlight: ["ana"], pacing: "linger" }), sequence: state.seq };
  contextSystem.onPlan?.(turnPlan);
  const traces: TurnTrace[] = [];
  const text = await new DmTracer((trace) => { traces.push(trace); }).turn(sessionId, "turn-2", async () => {
    const narration = await narrateTurnOutcome(model, {
      sessionId, state, events, transcript, contextSystem,
      execution: { plan: turnPlan, results: [], committedSeqs: [] },
    });
    assert.equal(narration.fallback, false);
    return narration.text;
  });

  assert.equal(text, "Ana, ¿qué hacés ahora?");
  assert.equal(prompts.length, 2);
  assert.match(prompts[0].system, /no la nombres, digas ni parafrasees como nota de dirección/u);
  const [facts, scene, story, cue] = prompts[0].lines.map((line) => JSON.parse(line));
  assert.ok(facts.invitation, "the agent receives the sealed outcome");
  assert.deepEqual(scene, {
    previousScenesSummary: transcript.publishedSummary,
    currentSceneMessages: [
      { speaker: "DM", text: "La lluvia repica sobre la piedra." },
      { speaker: "Ana", text: "¿Hay alguien ahí?" },
    ],
    currentSceneRolls: ["Ana sacó 14 en Percepción."],
  });
  assert.equal(story.storytellerDirection.storyBeat, storyteller.narratorBrief.storyBeat);
  assert.deepEqual(cue.gameMasterCue, { focus: "Dejá espacio para Ana.", spotlight: ["Ana"], pacing: "linger" });
  const input = JSON.stringify(prompts);
  for (const secret of [hidden, "El reloj secreto del Director.", "Mensaje privado."]) assert.ok(!input.includes(secret));
  assert.deepEqual(prompts[1].lines.slice(0, 4), prompts[0].lines, "repair uses the same public evidence");
  const observations = traces[0].observations;
  assert.deepEqual(observations.filter(({ name }) => name === "narrator.draft")
    .map(({ input, failed }) => [input, failed]), [[{ attempt: 1 }, true], [{ attempt: 2 }, false]]);
  assert.deepEqual(observations.filter(({ kind }) => kind === "generation").map(({ name }) => name), ["narrator", "narrator"]);
});

test("chime-ins hear the Game Master's public ambience first, and the cue survives a save", (t) => {
  const { state, knowledge, hidden, isPublicText } = setup(t);
  const system = createGameMasterContextSystem({ sessionId, model: idle });
  system.onPlan?.(plan(5, { ambience: ["Un carro cruje en la calle.", `Algo se mueve junto a ${hidden}.`] }));
  const cues = system.chimeInCues?.({ sessionId, state, knowledge, isPublicText });
  assert.equal(cues?.freeCues[0], "Un carro cruje en la calle.");
  assert.ok(!JSON.stringify(cues).includes(hidden));

  const saved = system.exportState?.();
  assert.deepEqual((saved as { cue: unknown }).cue, { turn: 5, cue: { ambience: ["Un carro cruje en la calle.", `Algo se mueve junto a ${hidden}.`] } });
  const restored = createGameMasterContextSystem({ sessionId, model: idle, savedState: saved });
  assert.deepEqual(restored.exportState?.(), saved);
});

test("a Storyteller refresh saves the whole Game Master state, narrator cue included", async (t) => {
  const { state, events, knowledge } = setup(t);
  const model: DmModel = { async generate() { return { text: JSON.stringify({
    gmBrief: { activeGoals: ["Cruzar el puente"], openThreads: [], worldMotion: [], nextFocus: "", frustration: "none" },
    narratorBrief: { storyBeat: "", callbacks: [], avoidRepeating: [], pacingNote: "" },
    cueSheet: { freeCues: [], gatedCues: [] },
  }) }; } };
  const system = createGameMasterContextSystem({ sessionId, model });
  system.onPlan?.(plan(4, { focus: "Ana cruza el puente." }));
  const transcript: ContextTranscript = {
    enteredAt: 1, narration: [{ cursor: 1, seq: 1, text: "El puente cruje." }],
    players: [{ afterNarration: 1, afterRoll: 1, playerId: "ana", text: "Cruzo." }], rolls: [], names: new Map([["ana", "Ana"]]),
  };
  const saves: unknown[] = [];
  await system.onTurnEnd?.({ sessionId, model, state, events, transcript, knowledge, saveState: (next) => saves.push(next) });

  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0], system.exportState?.());
  const resumed = createGameMasterContextSystem({ sessionId, model: idle, savedState: saves[0] });
  const { cue, storyteller } = resumed.exportState?.() as { cue: unknown; storyteller: StorytellerState };
  assert.deepEqual(cue, { turn: 4, cue: { focus: "Ana cruza el puente." } });
  assert.deepEqual(storyteller.gmBrief.activeGoals, ["Cruzar el puente"]);
});

test("games saved by the single Brain or the Storyteller arm resume under the Game Master", (t) => {
  const { state } = setup(t);
  const compaction = { attemptedThrough: 3, summary: { through: 3, text: "Ana llegó a la plaza." } };
  const legacy = createGameMasterContextSystem({ sessionId, model: idle, savedState: compaction });
  const legacyState = (legacy.exportState?.() as { storyteller?: StorytellerState }).storyteller;
  assert.deepEqual(legacyState?.sceneCompaction ?? (legacyState as unknown), compaction);

  const storyteller: StorytellerState = {
    version: 1, lastUpdatedSeq: state.seq,
    gmBrief: { activeGoals: ["Cruzar el puente"], openThreads: [], worldMotion: [], nextFocus: "", frustration: "none" },
    narratorBrief: { storyBeat: "", callbacks: [], avoidRepeating: [], pacingNote: "" },
    cueSheet: { freeCues: [], gatedCues: [] },
  };
  const resumed = createGameMasterContextSystem({ sessionId, model: idle, savedState: storyteller });
  assert.deepEqual((resumed.exportState?.() as { storyteller: StorytellerState }).storyteller, storyteller);
});

test("only a Brain bundle that reads it is offered narratorCue, and the plan carries it", async (t) => {
  const { state, events } = setup(t);
  const offered: Tool[][] = [];
  const cue = { focus: "Que la charla siga.", ambience: ["Un perro ladra."] };
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      offered.push([...tools ?? []]);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [], decision: "wait", narratorCue: cue } }] };
    },
  };
  const params = { runId: sessionId, turn: 1, sessionId, state, events, inputs: [{ id: "m1", seat: "ana", text: "Jaja, qué día." }] };
  const single = await planTurn(model, { ...params, brainContext: {} });
  const gameMaster = await planTurn(model, { ...params, brainContext: { narratorCue: true } });
  const cueProperty = (tools: Tool[]) => Object.hasOwn((tools[0].parameters as { properties: object }).properties, "narratorCue");
  assert.equal(cueProperty(offered[0]), false);
  assert.equal(cueProperty(offered[1]), true);
  assert.equal(single.narratorCue, undefined);
  assert.deepEqual(gameMaster.narratorCue, cue);
});

test("the Game Master can request a local asset by ID, but cannot invent one", async (t) => {
  const { store, state, events } = setup(t);
  const picks = ["invented", "crossroads_chart"];
  const model: DmModel = {
    async generate(_system, messages) {
      const first = messages[0];
      assert.equal(first.role, "user");
      const parsed = JSON.parse(first.text);
      assert.deepEqual(parsed.availableAssets.map(({ id }: { id: string }) => id), ["crossroads_chart"]);
      assert.equal(Object.hasOwn(parsed.availableAssets[0], "src"), false);
      const showAssetId = picks.shift();
      assert.ok(showAssetId, "the valid correction should be accepted");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [], showAssetId } }] };
    },
  };
  const contextSystem = createGameMasterContextSystem({ sessionId, model: idle });
  const chosen = await planTurn(model, { runId: sessionId, turn: 1, sessionId, state, events, inputs: [], contextSystem, canShowAssets: true });
  assert.equal(chosen.showAssetId, "crossroads_chart");
  assert.deepEqual(picks, []);
  const ctx = { sessionId, actor: "dm" };
  executeTurnPlan(chosen, store, ctx);
  executeTurnPlan(chosen, store, ctx);
  assert.equal(store.read().filter(({ type }) => type === "asset_shown").length, 1);
});

test("showing a handout does not require executing a player's unresolved intent", (t) => {
  const { store, state } = setup(t);
  const clarification = { seat: "ana", question: "¿Querés subir o esperar?", readings: ["Subir", "Esperar"] };
  const result = executeTurnPlan({
    runId: sessionId, turn: 1, sequence: state.seq, inputs: [], intents: [], clarification, showAssetId: "crossroads_chart",
  }, store, { sessionId, actor: "dm" });
  assert.deepEqual(result.results, []);
  assert.deepEqual(result.plan.clarification, clarification);
  assert.equal(store.read().at(-1)?.type, "asset_shown");
  assert.deepEqual(result.committedSeqs, [state.seq + 1]);
});

test("without a handout-capable client, the Game Master cannot spend a local asset", async (t) => {
  const { state, events } = setup(t);
  let calls = 0;
  const model: DmModel = {
    async generate(system, messages, tools) {
      const first = messages[0];
      assert.equal(first.role, "user");
      assert.equal(Object.hasOwn(JSON.parse(first.text), "availableAssets"), false);
      assert.equal(Object.hasOwn((tools[0].parameters as { properties: object }).properties, "showAssetId"), false);
      assert.doesNotMatch(system, /showAssetId/);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [], ...(calls++ === 0 && { showAssetId: "crossroads_chart" }),
      } }] };
    },
  };
  const plan = await planTurn(model, { runId: sessionId, turn: 1, sessionId, state, events, inputs: [] });
  assert.equal(calls, 2);
  assert.equal(plan.showAssetId, undefined);
});

test("the Brain bundle lists each open item with who owes it, its status and how to settle it, beside the answers an NPC here may now give", async (t) => {
  const { brainRequest, hidden } = setup(t);
  const system = createGameMasterContextSystem({ sessionId, model: idle });
  const request = brainRequest(41);
  const planContext = { scene: { npcs: [{ name: "Inés", askClues: [
    { clueId: "destinataria", fact: "La destinataria es Mara del Molino.", gateOpen: true },
    { clueId: "sello", fact: "El sello es falso.", gateOpen: false },
    { clueId: "secreto", fact: hidden, gateOpen: true },
  ] }] } } as unknown as PlanContext;
  const reply = { kind: "replyAnswers" } as const;
  const openItems: OpenItem[] = [
    { id: "m6:17:39", kind: "owed_answer", owedBy: "dm", owedTo: ["ana"], status: "open", settleWith: reply,
      what: "¿Quién recibe el envío? Si no sabés, respondeme al volver.", span: "Si no sabés, respondeme al volver." },
    { id: "m7:0:24", kind: "gated_question", owedBy: "ines", owedTo: ["ana"], status: "waiting", waitingOn: "Sobre de despacho: abierto",
      what: "¿Quién firmó la carta?", span: "¿Quién firmó la carta?", heard: ["La firma está corrida.", hidden], settleWith: reply },
    { id: "promise:ines:farol", kind: "promise", owedBy: "ines", owedTo: ["ana"], status: "due",
      what: "Te presto el farol cuando vuelvas.", settleWith: { kind: "handoff", clueId: "farol", fromId: "ines", targetId: "ana" } },
  ];
  const bundle: ContextBundle = await system.buildBrainContext({ ...request, planContext, openItems });
  const section = (bundle.systemAddendum ?? "").split("## Pendientes de la mesa")[1] ?? "";
  assert.match(section, /m6:17:39 \[owed_answer, open\], la mesa le debe a Ana: «¿Quién recibe el envío\? Si no sabés, respondeme al volver\.»; se salda con replyAnswers con id m6:17:39 y span «Si no sabés, respondeme al volver\.»/u);
  assert.match(section, /Inés \(destinataria\): La destinataria es Mara del Molino\./u);
  assert.match(section, /m7:0:24 \[gated_question, waiting: espera Sobre de despacho: abierto\], ines le debe a Ana: «¿Quién firmó la carta\?» \(la mesa ya escuchó: «La firma está corrida\.»; repetirlo no la salda\)/u);
  assert.match(section, /promise:ines:farol \[promise, due\], ines le debe a Ana: «Te presto el farol cuando vuelvas\.»; se salda con kind:"handoff" con clueId farol y fromId ines a ana/u);
  assert.ok(!section.includes(hidden), "a heard line the table could not have heard stays out");
  assert.doesNotMatch(section, /sello/u, "a closed gate is not an answer yet");
  assert.doesNotMatch(section, /secreto/u, "an open gate the table has not heard yet is not an answer either");
  const quiet: ContextBundle = await system.buildBrainContext({ ...request, planContext });
  assert.doesNotMatch(quiet.systemAddendum ?? "", /Pendientes de la mesa/u);
});
