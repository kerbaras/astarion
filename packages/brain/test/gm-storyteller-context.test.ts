import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import {
  createGmStorytellerContextSystem,
  tableKnowledge,
} from "../src/context-system.js";
import type {
  BrainContextRequest,
  ContextTranscript,
  NarratorContextRequest,
  StorytellerState,
} from "../src/context-system.js";
import type { DmModel } from "../src/model.js";
import { DmTracer, observeGeneration } from "../src/observability.js";
import type { TurnTrace } from "../src/observability.js";
import { openai } from "../src/providers.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import type { PlanContext } from "../src/turn-plan.js";

function setupSceneGame(t: TestContext) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "gm-st-test", actor: "dm" };
  const init = { ...ctx, actor: "setup" };
  store.initialize(campaign, 43, init, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, init);
  const anaSheet: CharacterSheet = {
    id: "ana", name: "Ana", job: "guerrero", gender: "femenino", weapon: "mandoble", armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: ["atletismo", "intimidar", "supervivencia"], jobSkills: [],
    level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
    inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [], caido: false, zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
  store.record({ type: "set_sheet", playerId: "ana", sheet: anaSheet }, init);
  return { store, ctx, campaign };
}

test("gm-storyteller separates Brain cueSheet (with gatedCues) from Narrator public-only freeCues", (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const model: DmModel = { async generate() { return { text: "" }; } };
  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
  assert.equal(system.id, "gm-storyteller");

  const brainBundle = system.buildBrainContext({
    sessionId: ctx.sessionId,
    turn: 1,
    state,
    events,
    inputs: [],
    planContext: {} as PlanContext,
    knowledge,
  } as BrainContextRequest);
  assert.ok(!(brainBundle instanceof Promise));
  assert.equal(brainBundle.maxToolRounds, 2);
  assert.deepEqual(brainBundle.tools?.map(({ tool }) => tool.name), ["remember_story", "consult_storyteller"]);
  const brainMsg = brainBundle.messages?.[0];
  assert.equal(brainMsg?.role, "user");
  const parsedBrain = JSON.parse(brainMsg.text) as { storytellerBrief: unknown; cueSheet: { freeCues: string[]; gatedCues: unknown[] } };
  assert.ok(Array.isArray(parsedBrain.cueSheet.freeCues));
  assert.ok(Array.isArray(parsedBrain.cueSheet.gatedCues));

  const narratorBundle = system.buildNarratorContext({
    sessionId: ctx.sessionId,
    turn: 1,
    state,
    events,
    outcome: { beats: [] } as unknown as SceneOutcome,
    knowledge,
    isPublicText: (text: string) => knowledge.isPublicTranscriptText(text),
  } as NarratorContextRequest);
  assert.ok(!(narratorBundle instanceof Promise));
  assert.equal(narratorBundle.maxToolRounds, 2);
  assert.deepEqual(narratorBundle.tools?.map(({ tool }) => tool.name), ["remember_story", "get_table_knowledge"]);
  for (const msg of narratorBundle.messages ?? []) {
    assert.equal(msg.role, "user");
    assert.ok(!msg.text.includes("gatedCues"), "Narrator must never receive gatedCues");
  }
});

test("gm-storyteller onTurnEnd updates state asynchronously, traces under storyteller role, and scrubs hidden canon", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const secretName = knowledge.withheldNames[0] ?? knowledge.privateNpcTerms[0] ?? "secreto_oculto";
  const traces: TurnTrace[] = [];
  const tracer = new DmTracer((trace) => { traces.push(trace); });

  const model: DmModel = {
    generate: observeGeneration("Test", "test-medium", {}, async () => ({
      text: JSON.stringify({
        gmBrief: {
          activeGoals: ["Investigar la plaza"],
          openThreads: ["Ana preguntó por las huellas"],
          worldMotion: [`Tensión relacionada con ${secretName}`],
          nextFocus: "Responder a la inspección de Ana",
          frustration: "none",
        },
        narratorBrief: {
          storyBeat: "La lluvia cae despacio mientras la plaza guarda silencio.",
          callbacks: [`Mencionar a ${secretName} en secreto`, "Ana revisó el suelo con calma."],
          avoidRepeating: ["El olor a tierra húmeda"],
          pacingNote: "Dejá espacio para que el grupo decida.",
        },
        cueSheet: {
          freeCues: ["Se escuchan martillazos lejanos.", `Susurro sobre ${secretName}`],
          gatedCues: [{ id: "g1", trigger: "arbustos", requiredCheck: "PER CD 12", secret: "Un conejo escondido" }],
        },
      }),
    })),
  };

  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
  const saved: unknown[] = [];
  const transcript: ContextTranscript = {
    enteredAt: 1,
    narration: [{ cursor: 1, seq: 1, text: "Llegan a la plaza bajo la lluvia." }],
    players: [{ afterNarration: 1, afterRoll: 1, playerId: "ana", text: "Miro las huellas en el barro." }],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
  };

  await tracer.turn(ctx.sessionId, "turn-1", async () => {
    await system.onTurnEnd?.({
      sessionId: ctx.sessionId,
      model,
      state,
      events,
      transcript,
      knowledge,
      saveState: (next) => saved.push(next),
    });
    return "done";
  });

  assert.equal(saved.length, 1);
  const persisted = saved[0] as StorytellerState;
  assert.equal(persisted.version, 1);
  assert.equal(persisted.lastUpdatedSeq, state.seq);
  assert.deepEqual(persisted.gmBrief.openThreads, ["Ana preguntó por las huellas"]);
  assert.equal(persisted.cueSheet.gatedCues.length, 1);

  if (knowledge.withheldNames.length || knowledge.privateNpcTerms.length) {
    assert.ok(!persisted.narratorBrief.callbacks.some((line) => line.includes(secretName)), "Hidden term must be scrubbed from callbacks");
    assert.ok(!persisted.cueSheet.freeCues.some((line) => line.includes(secretName)), "Hidden term must be scrubbed from freeCues");
  }
  assert.ok(persisted.cueSheet.freeCues.includes("Se escuchan martillazos lejanos."));
  assert.ok(persisted.narratorBrief.callbacks.includes("Ana revisó el suelo con calma."));

  // Verify Langfuse / DmTracer recorded the storyteller role
  assert.equal(traces.length, 1);
  assert.ok(traces[0].observations.some((obs) => obs.kind === "generation" && obs.name === "storyteller"));

  // Verify savedState round-trip restoration
  const restored = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model, savedState: persisted });
  assert.deepEqual(restored.exportState?.(), persisted);
});

test("gm-storyteller keeps updates with overlong brief items or a stray closing brace, dropping only those items", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const longThread = `Ana preguntó por las huellas del barro ${"y por el rastro que se pierde junto al pozo ".repeat(5)}`.trim();
  const update = {
    gmBrief: {
      activeGoals: ["Investigar la plaza"],
      openThreads: [longThread, ...Array.from({ length: 6 }, (_, index) => `Hilo pendiente ${index + 1}`)],
      worldMotion: [],
      nextFocus: "Responder a la inspección de Ana",
      frustration: "none",
    },
    narratorBrief: { storyBeat: "La plaza guarda silencio.", callbacks: [], avoidRepeating: [], pacingNote: "" },
    cueSheet: {
      freeCues: [],
      gatedCues: [
        { id: "g1", trigger: "pozo", requiredCheck: `Revisar ${"el brocal y las piedras ".repeat(6)}PER CD 15`, secret: "Hay marcas" },
        { id: "g2", trigger: "barro", requiredCheck: "PER CD 12", secret: "Huellas frescas" },
      ],
    },
  };
  const transcript: ContextTranscript = {
    enteredAt: 1,
    narration: [{ cursor: 1, seq: 1, text: "Llegan a la plaza bajo la lluvia." }],
    players: [{ afterNarration: 1, afterRoll: 1, playerId: "ana", text: "Miro las huellas en el barro." }],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
  };

  for (const text of [JSON.stringify(update), `${JSON.stringify(update)}}`]) {
    const model: DmModel = { async generate() { return { text }; } };
    const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
    const saved: StorytellerState[] = [];
    const audits: Record<string, unknown>[] = [];
    await system.onTurnEnd?.({
      sessionId: ctx.sessionId, model, state, events, transcript, knowledge,
      saveState: (next) => saved.push(next as StorytellerState),
      audit: (event) => audits.push(event),
    });

    assert.deepEqual(audits.filter(({ event }) => event === "storyteller_update_skipped"), []);
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0].gmBrief.openThreads, Array.from({ length: 6 }, (_, index) => `Hilo pendiente ${index + 1}`));
    assert.deepEqual(saved[0].cueSheet.gatedCues.map(({ id }) => id), ["g2"]);
  }
});

test("gm-storyteller tools (remember_story, get_table_knowledge, consult_storyteller) work and stay public-safe", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const secretName = knowledge.withheldNames[0] ?? knowledge.privateNpcTerms[0];
  let consultCalls = 0;

  const model: DmModel = {
    async generate() {
      consultCalls++;
      return { text: "Priorizá la conversación con la gente local y sostené la tensión de la plaza." };
    },
  };

  const transcript: ContextTranscript = {
    enteredAt: 5,
    narration: [
      { cursor: 1, seq: 2, text: "Antes pasaron por el camino embarrado." },
      { cursor: 2, seq: 6, text: "Ahora están en la plaza bajo la lluvia." },
      ...(secretName ? [{ cursor: 3, seq: 7, text: `Nota privada sobre ${secretName}.` }] : []),
    ],
    players: [{ afterNarration: 2, afterRoll: 6, playerId: "ana", text: "Quiero revisar el tablón de encargos." }],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
  };

  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
  const brainBundle = await system.buildBrainContext({
    sessionId: ctx.sessionId,
    turn: 2,
    state,
    events,
    inputs: [],
    planContext: {} as PlanContext,
    transcript,
    knowledge,
  } as BrainContextRequest);

  const consult = brainBundle.tools?.find(({ tool }) => tool.name === "consult_storyteller");
  assert.ok(consult);
  const guidance = await consult.execute({ question: "¿Qué hilo conviene empujar ahora?" }) as { guidance?: string };
  assert.equal(consultCalls, 1);
  assert.ok(guidance.guidance?.includes("tensión"));

  const narratorBundle = await system.buildNarratorContext({
    sessionId: ctx.sessionId,
    turn: 2,
    state,
    events,
    outcome: { beats: [] } as unknown as SceneOutcome,
    transcript,
    knowledge,
    isPublicText: (text: string) => knowledge.isPublicTranscriptText(text),
  } as NarratorContextRequest);

  const remember = narratorBundle.tools?.find(({ tool }) => tool.name === "remember_story");
  const tableInfo = narratorBundle.tools?.find(({ tool }) => tool.name === "get_table_knowledge");
  assert.ok(remember && tableInfo);

  const memResult = await remember.execute({ query: "tablón", scope: "current", limit: 4 }) as { count: number; entries: { text: string }[] };
  assert.equal(memResult.count, 1);
  assert.ok(memResult.entries[0].text.includes("tablón"));
  if (secretName) {
    const allMem = await remember.execute({ scope: "all", limit: 10 }) as { entries: { text: string }[] };
    assert.ok(!allMem.entries.some((entry) => entry.text.includes(secretName)));
  }

  const infoResult = await tableInfo.execute({}) as { party: { name: string }[]; knownNpcs: { label: string }[] };
  assert.ok(infoResult.party.some((hero) => hero.name === "Ana"));
  if (secretName) {
    assert.ok(!JSON.stringify(infoResult).includes(secretName));
  }
});

test("openai routes reasoning_effort + tools requests through Responses API and keeps tool-free on Chat Completions", async (t) => {
  const urls: string[] = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    if (url.endsWith("/v1/responses")) {
      return new Response(JSON.stringify({
        status: "completed",
        model: "gpt-6.1-terra",
        output: [{ type: "message", content: [{ type: "output_text", text: "ok-responses" }] }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      model: "gpt-6.1-terra",
      choices: [{ message: { content: "ok-chat" } }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const client = openai("sk-test", "gpt-6.1-terra", "medium");
  const plain = await client.generate("sys", [{ role: "user", text: "hola" }], []);
  assert.equal(plain.text, "ok-chat");
  assert.equal(urls[0], "https://api.openai.com/v1/chat/completions");

  const withTool = await client.generate("sys", [{ role: "user", text: "hola" }], [{
    name: "remember_story",
    description: "test",
    parameters: { type: "object", properties: {} },
  }]);
  assert.equal(withTool.text, "ok-responses");
  assert.equal(urls[1], "https://api.openai.com/v1/responses");
});

test("Storyteller receives kit NPC answers/clues in hiddenForGmOnly and gates refreshes until K=4 or state change", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const baseState = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(baseState, ctx.sessionId);
  const payloads: unknown[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      payloads.push(JSON.parse(messages[0]?.role === "user" ? messages[0].text : "{}"));
      return {
        text: JSON.stringify({
          gmBrief: {
            activeGoals: ["Resolver el encargo principal"],
            openThreads: ["Saldar la pregunta pendiente con el NPC"],
            worldMotion: [],
            nextFocus: "Priorizar la pregunta diferida antes que relleno.",
            frustration: "none",
          },
          narratorBrief: { storyBeat: "Pulso público.", callbacks: [], avoidRepeating: [], pacingNote: "" },
          cueSheet: { freeCues: [], gatedCues: [] },
        }),
      };
    },
  };
  const transcript: ContextTranscript = {
    enteredAt: 0,
    narration: [{ cursor: 1, seq: 1, text: "Llegan a la plaza." }],
    players: [],
    rolls: [],
    names: new Map([["ana", "Ana"]]),
  };
  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
  const runBeat = async (seq: number, stateOverride: typeof baseState = baseState) => {
    const beatState = { ...stateOverride, seq };
    await system.onTurnEnd?.({
      sessionId: ctx.sessionId,
      state: beatState,
      events,
      transcript,
      knowledge,
      model,
    });
  };

  // Beat 1: initial refresh fires and includes hiddenForGmOnly.npcs[].answers + sceneClues
  await runBeat(baseState.seq + 1);
  assert.equal(payloads.length, 1);
  const firstPayload = payloads[0] as {
    world?: {
      hiddenForGmOnly?: {
        npcs?: { answers?: unknown[]; offers?: unknown[] }[];
        sceneClues?: { id: string; discovered: boolean; fact?: string; gateOpen?: boolean }[];
      };
    };
  };
  assert.ok(Array.isArray(firstPayload.world?.hiddenForGmOnly?.sceneClues));
  for (const clue of firstPayload.world?.hiddenForGmOnly?.sceneClues ?? []) {
    if (!clue.discovered) assert.equal(clue.fact, undefined);
  }
  for (const npc of firstPayload.world?.hiddenForGmOnly?.npcs ?? []) {
    assert.ok(Array.isArray(npc.answers));
    assert.ok(Array.isArray(npc.offers));
  }

  // Beats 2, 3, 4: unchanged scene/features/clues -> skipped (cadence K=4)
  await runBeat(baseState.seq + 2);
  await runBeat(baseState.seq + 3);
  await runBeat(baseState.seq + 4);
  assert.equal(payloads.length, 1);

  // Beat 5: 4th beat since last refresh -> refreshes
  await runBeat(baseState.seq + 5);
  assert.equal(payloads.length, 2);

  // Beat 6: feature state changes -> refreshes immediately
  const sceneId = baseState.sessions.get(ctx.sessionId)?.sceneId;
  const scene = sceneId ? baseState.sceneWorld?.scenes.get(sceneId) : undefined;
  const firstFeature = scene ? [...scene.features.values()][0] : undefined;
  if (scene && firstFeature) {
    const mutatedFeatures = new Map(scene.features);
    mutatedFeatures.set(firstFeature.id, { ...firstFeature, state: `${firstFeature.state}_changed` });
    const mutatedScenes = new Map(baseState.sceneWorld!.scenes);
    mutatedScenes.set(sceneId!, { ...scene, features: mutatedFeatures });
    const mutatedState = {
      ...baseState,
      sceneWorld: { ...baseState.sceneWorld!, scenes: mutatedScenes },
    };
    await runBeat(baseState.seq + 6, mutatedState);
    assert.equal(payloads.length, 3);
  }
});

test("gm-storyteller chime-in cues carry free cues and direction but never gated cues or hidden terms", (t) => {
  const { store, ctx } = setupSceneGame(t);
  const state = replay(store.read(), d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const hidden = knowledge.hiddenTerms[0] ?? knowledge.withheldNames[0];
  assert.ok(hidden, "the demo scene withholds something");
  const savedState: StorytellerState = {
    version: 1, lastUpdatedSeq: state.seq,
    gmBrief: { activeGoals: [], openThreads: [], worldMotion: [], nextFocus: "", frustration: "none" },
    narratorBrief: { storyBeat: "La tarde se estira en la plaza.", callbacks: [], avoidRepeating: ["la lluvia"], pacingNote: "" },
    cueSheet: {
      freeCues: ["Martillazos de obreros a lo lejos.", `Algo brilla cerca de ${hidden}`],
      gatedCues: [{ id: "g1", trigger: "arbustos", requiredCheck: "PER CD 12", secret: "Un conejo escondido" }],
    },
  };
  const model: DmModel = { async generate() { return { text: "" }; } };
  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model, savedState });
  const cues = system.chimeInCues?.({ sessionId: ctx.sessionId, state, knowledge,
    isPublicText: (text) => knowledge.isPublicTranscriptText(text) });
  assert.deepEqual(cues, {
    freeCues: ["Martillazos de obreros a lo lejos."],
    storytellerDirection: { storyBeat: "La tarde se estira en la plaza.", callbacks: [], avoidRepeating: ["la lluvia"], pacingNote: "" },
  });
  assert.ok(!JSON.stringify(cues).includes("conejo"));
  const moved = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model,
    savedState: { ...savedState, lastSceneId: "a-scene-the-party-left" } });
  assert.equal(moved.chimeInCues?.({ sessionId: ctx.sessionId, state, knowledge,
    isPublicText: (text) => knowledge.isPublicTranscriptText(text) }), undefined, "cues from another scene are stale");
});

test("gm-storyteller shows the Storyteller the scene map and hands its valid scene edits to the host", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const sceneId = state.sessions.get(ctx.sessionId)!.sceneId!;
  const revise = { type: "revise_scene", sceneId, set: { mood: "Tenso" }, reason: "La plaza reacciona al robo" };
  type SceneMap = { currentSceneId: string; locations: { partyHere: boolean; scenes: string[] }[]; npcIds: string[] };
  let sceneMap: SceneMap | undefined;
  const model: DmModel = {
    async generate(_system, messages) {
      const { world } = JSON.parse((messages.at(-1) as { text: string }).text) as { world: { hiddenForGmOnly: { sceneMap: SceneMap } } };
      sceneMap = world.hiddenForGmOnly.sceneMap;
      return {
        text: JSON.stringify({
          gmBrief: { nextFocus: "Que el pueblo reaccione" },
          narratorBrief: {},
          cueSheet: {},
          sceneEdits: [revise, { type: "delete_scene", sceneId }, { ...revise, set: { mood: "Fuera de cupo" } }],
        }),
      };
    },
  };
  const system = createGmStorytellerContextSystem({ sessionId: ctx.sessionId, model });
  const saved: unknown[] = [];
  const proposed: unknown[][] = [];
  const audited: Record<string, unknown>[] = [];
  const transcript: ContextTranscript = {
    enteredAt: 1, narration: [], players: [], rolls: [], names: new Map([["ana", "Ana"]]),
  };

  await system.onTurnEnd?.({
    sessionId: ctx.sessionId, model, state, events, transcript, knowledge,
    saveState: (next) => saved.push(next),
    audit: (event) => audited.push(event),
    proposeSceneEdits: (commands) => proposed.push([...commands]),
  });

  assert.equal(sceneMap?.currentSceneId, sceneId);
  const here = sceneMap!.locations.filter(({ partyHere }) => partyHere);
  assert.equal(here.length, 1);
  assert.ok(here[0].scenes.includes(sceneId));
  assert.ok(sceneMap!.npcIds.length > 0);
  assert.deepEqual(proposed, [[revise]]);
  assert.deepEqual(audited.filter(({ event }) => event === "storyteller_scene_edit_skipped").map(({ count }) => count), [1]);
  assert.equal(saved.length, 1);
  assert.ok(!("sceneEdits" in (saved[0] as object)));
});
