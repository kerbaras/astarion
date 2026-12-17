import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import {
  createDefaultContextSystem,
  createSummaryCompactionContextSystem,
  REDACTED_CANON_PLACEHOLDER,
  resolveContextSystem,
  sanitizeNarratorBundle,
  sanitizePublicValue,
  tableKnowledge,
} from "../src/context-system.js";
import type {
  BrainContextRequest,
  ContextTranscript,
  DmContextSystem,
  DmContextSystemFactory,
  NarratorContextRequest,
} from "../src/context-system.js";
import type { DmModel, Message, Reply, Tool } from "../src/model.js";
import { MultiplayerGame } from "../src/multiplayer.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { executeTurnPlan, narrateTurnOutcome } from "../src/turn-plan-executor.js";
import { planTurn } from "../src/turn-plan.js";

function goodDraft(outcome: SceneOutcome) {
  return {
    segments: outcome.beats.map((beat) => beat.quote === undefined
      ? { kind: "narration" as const, text: beat.confirmedResult ?? beat.requiredText ?? beat.fact }
      : { kind: "reply" as const, replyId: beat.ref, ...(beat.handoffLead || beat.playerCallout || beat.crossingQuote ? {} : { lead: "Responde:" }) }),
    ambience: null,
    callback: null,
    invitation: outcome.invitation?.question ?? null,
  };
}

function setupSceneGame(t: TestContext) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "ctx-test", actor: "dm" };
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

test("default context system leaves Brain context empty and builds identical narrator context", () => {
  const model: DmModel = { async generate() { return { text: "" }; } };
  const saved = { attemptedThrough: 10, summary: { through: 10, text: "Resumen anterior." } };
  const ctxSys = createDefaultContextSystem({ sessionId: "s1", model, savedState: saved });
  assert.equal(ctxSys.id, "default");
  assert.deepEqual(ctxSys.exportState?.(), saved);
  assert.deepEqual(ctxSys.buildBrainContext({} as BrainContextRequest), {});
});

test("rolling compaction is opt-in, keeps the latest beat verbatim and persists incremental memory", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const inputs: string[] = [];
  const model: DmModel = {
    async generate() { assert.fail("Use the narrator model for compaction"); },
    narrator: { async generate(_system, messages, tools) {
      assert.deepEqual(tools, []);
      const message = messages[0];
      assert.equal(message.role, "user");
      inputs.push(message.text);
      return { text: `Memoria pública ${inputs.length}.` };
    } },
  };
  const init = { sessionId: ctx.sessionId, model };
  const system = resolveContextSystem(createSummaryCompactionContextSystem, init);
  const defaultSystem = resolveContextSystem(undefined, init);
  assert.equal(system.id, "summary-compaction");
  assert.equal(defaultSystem.id, "default");
  const knowledge = tableKnowledge(state, ctx.sessionId);
  let saved: unknown;
  const transcript: ContextTranscript = {
    enteredAt: 0, names: new Map([["ana", "Ana"]]),
    narration: [
      { cursor: 1, kind: "dm", turn: 1, seq: 1, text: "Entrada a la plaza." },
      { cursor: 2, kind: "dm", turn: 1, seq: 5, text: "La vecina asiente." },
      { cursor: 3, kind: "dm", turn: 2, seq: 6, text: "La lluvia cesó." },
      { cursor: 4, kind: "dm", turn: 3, seq: 7, text: "El barro se secó." },
    ],
    players: [
      { afterNarration: 1, afterRoll: 1, playerId: "ana", text: "Saludo a la vecina." },
      { afterNarration: 2, afterRoll: 5, playerId: "ana", text: "Busco refugio." },
    ],
    rolls: [{ seq: 5, text: "Éxito." }, { seq: 6, text: "Fallo." }],
  };
  const request = { ...init, state, events, knowledge, transcript, saveState: (value: unknown) => { saved = value; } };
  const throughFirstBeat = { ...transcript, narration: transcript.narration.slice(0, 2) };
  const throughSecondBeat = { ...transcript, narration: transcript.narration.slice(0, 3) };
  await system.onTurnEnd?.({ ...request, transcript: throughFirstBeat });
  assert.equal(inputs.length, 0);
  await system.onTurnEnd?.({ ...request, transcript: {
    ...throughFirstBeat,
    narration: [...throughFirstBeat.narration,
      { cursor: 3, kind: "dm", isStoryBeat: false, turn: 2, seq: 5, text: "¿Qué hacés, Ana?" }],
  } });
  assert.equal(inputs.length, 0, "an initiative prompt is not a second resolved beat");
  await system.onTurnEnd?.({ ...request, transcript: throughSecondBeat });
  await system.onTurnEnd?.({ ...request, transcript: throughSecondBeat });
  assert.equal(inputs.length, 1);
  assert.match(inputs[0], /Entrada a la plaza.*Saludo a la vecina.*La vecina asiente.*Éxito/);
  assert.doesNotMatch(inputs[0], /Busco refugio|lluvia|Fallo/);

  const resumed = createSummaryCompactionContextSystem({ ...init, savedState: saved });
  const narratorRequest = { ...request, turn: 3, outcome: {} as SceneOutcome, isPublicText: () => true,
    transcript: throughSecondBeat };
  assert.deepEqual((await resumed.buildNarratorContext(narratorRequest)).narrationContext, {
    previousScenesSummary: "Memoria pública 1.",
    currentSceneMessages: [{ speaker: "Ana", text: "Busco refugio." }, { speaker: "DM", text: "La lluvia cesó." }],
    currentSceneRolls: ["Fallo."],
  });
  const brain = await resumed.buildBrainContext({ ...narratorRequest, inputs: [], planContext: {} as BrainContextRequest["planContext"] });
  assert.match(JSON.stringify(brain), /Memoria pública 1.*Busco refugio.*La lluvia cesó/);
  assert.deepEqual(await defaultSystem.buildBrainContext({} as BrainContextRequest), {});
  await resumed.onTurnEnd?.(request);
  assert.equal(inputs.length, 2);
  assert.match(inputs[1], /Memoria pública 1.*Busco refugio.*La lluvia cesó.*Fallo/);
  assert.doesNotMatch(inputs[1], /Entrada a la plaza|vecina|Éxito|barro/);
});

test("resuming a hosted table does not compact its latest resolved beat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-summary-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, [message]) {
      assert.equal(message.role, "user");
      const { inputs } = JSON.parse(message.text) as { inputs: { seat: string; text: string }[] };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
        intents: inputs.map(({ seat, text }, i) => ({ id: `obs${i}`, kind: "observe", actor: seat, span: text })),
      } }] };
    },
    narrator: { async generate(system, [message]) {
      if (system.startsWith("Actualizá la memoria pública")) return { text: "Resumen de la primera ronda." };
      assert.equal(message.role, "user");
      return { text: JSON.stringify(goodDraft(JSON.parse(message.text) as SceneOutcome)) };
    } },
  };
  const audit: Record<string, unknown>[] = [];
  const auditEvent = (event: Record<string, unknown>) => { audit.push(event); };
  const host = { contextSystem: createSummaryCompactionContextSystem };
  let game = new MultiplayerGame(model, "summary-resume", path, auditEvent, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: loadDemoKitCampaign(),
  }, host);
  t.after(async () => { await game.close(); });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  game.submit(ana.token, 1, "Miro el umbral.");
  game.submit(bea.token, 1, "Escucho el agua.");
  for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === 1; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const before = game.state(0, 0, 0, null);
  assert.equal(before.turn, 2);
  assert.ok(before.narration.filter(({ kind, turn }) => kind === "dm" && turn === 1).length >= 2);
  await game.close();
  assert.equal(audit.filter(({ event }) => event === "summary_compaction_updated").length, 0);

  game = new MultiplayerGame(model, "summary-resume", path, auditEvent, undefined, host);
  game.resume();
  const after = game.state(before.cursor, 0, 0, null);
  assert.ok(after.narration.some(({ kind, turn, text }) => kind === "dm" && turn === 2 && text.startsWith("Hasta acá:")));
  await game.close();
  assert.equal(audit.filter(({ event }) => event === "summary_compaction_updated").length, 0,
    "a resume recap is not a second resolved beat");
});

test("rolling compaction excludes seat-only text and hidden canon, including rejected summaries", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const secret = knowledge.withheldSceneNames[0];
  assert.ok(secret);
  let prompt = "";
  let output = `El grupo debe ir a ${secret}.`;
  const model: DmModel = { async generate(_system, [message]) {
    assert.equal(message.role, "user");
    prompt = message.text;
    return { text: output };
  } };
  const system = createSummaryCompactionContextSystem({ sessionId: ctx.sessionId, model });
  const transcript: ContextTranscript = {
    enteredAt: 0, names: new Map(),
    narration: [
      { cursor: 1, kind: "dm", turn: 1, seq: 1, text: "Solo para Ana.", recipients: ["ana"] },
      { cursor: 2, kind: "dm", turn: 1, seq: 2, text: "La vecina espera." },
      { cursor: 3, kind: "dm", turn: 2, seq: 3, text: "Baja el sol." },
    ],
    players: [{ playerId: "ana", afterNarration: 1, afterRoll: 1, text: `Busco ${secret}.` }],
    rolls: [],
  };
  const request = { sessionId: ctx.sessionId, model, state, events, transcript, knowledge };
  await system.onTurnEnd?.(request);
  assert.match(prompt, /La vecina espera/);
  assert.ok(!prompt.includes(secret));
  assert.doesNotMatch(prompt, /Solo para Ana/);
  assert.equal(system.exportState?.(), undefined);

  output = "La vecina sigue en la plaza.";
  const latest = { ...transcript, narration: [...transcript.narration,
    { cursor: 4, kind: "dm", turn: 3, seq: 4, text: "Oscurece." } as const] };
  await system.onTurnEnd?.({ ...request, transcript: latest });
  assert.match(prompt, /La vecina espera.*Baja el sol/);
  const blocked = await system.buildNarratorContext({ ...request, transcript: latest, turn: 4, outcome: {} as SceneOutcome,
    isPublicText: (text) => text !== output });
  assert.deepEqual(blocked.narrationContext?.previousScenesSummary, []);
  assert.match(JSON.stringify(blocked), /La vecina espera/);
});

test("swappable context system injects async Brain memory and read-only Brain tools without changing engine validation", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const seenBrainCalls: { system: string; messages: readonly Message[]; tools: readonly Tool[] }[] = [];
  let toolQueries = 0;

  const customContext: DmContextSystem = {
    id: "custom-brain-memory",
    async buildBrainContext(req: BrainContextRequest) {
      assert.equal(req.sessionId, ctx.sessionId);
      assert.equal(req.turn, 1);
      assert.equal(req.inputs.length, 1);
      assert.ok(req.planContext.scene);
      return {
        systemAddendum: "Usá la memoria del grupo para mantener continuidad.",
        messages: [{ role: "user", text: JSON.stringify({ memoryLedger: ["El grupo prometió vigilar el sendero."] }) }],
        tools: [{
          tool: {
            name: "lookup_table_memory",
            description: "Busca recuerdos públicos de la mesa.",
            parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
          },
          execute(args) {
            toolQueries++;
            return { query: args, matches: ["Ana ya revisó el sendero en el turno anterior."] };
          },
        }],
      };
    },
    buildNarratorContext() {
      return {};
    },
  };

  let callCount = 0;
  const model: DmModel = {
    async generate(system, messages, tools): Promise<Reply> {
      seenBrainCalls.push({ system, messages: [...messages], tools: [...tools] });
      callCount++;
      if (callCount === 1) {
        return { calls: [{ id: "mem-1", name: "lookup_table_memory", args: { query: "sendero" } }] };
      }
      return {
        calls: [{
          id: "plan-1",
          name: "submit_turn_plan",
          args: {
            declarations: [{ actor: "ana", kind: "observe", span: "Observo el sendero." }],
            intents: [{
              id: "i1", kind: "observe", actor: "ana", span: "Observo el sendero.",
            }],
          },
        }],
      };
    },
  };

  const plan = await planTurn(model, {
    runId: ctx.sessionId,
    turn: 1,
    sessionId: ctx.sessionId,
    state,
    events,
    inputs: [{ seat: "ana", text: "Observo el sendero." }],
    contextSystem: customContext,
  });

  assert.equal(toolQueries, 1);
  assert.ok(seenBrainCalls.length >= 2);
  assert.match(seenBrainCalls[0].system, /Usá la memoria del grupo/);
  assert.ok(seenBrainCalls[0].tools.some((tool) => tool.name === "lookup_table_memory"));
  assert.ok(seenBrainCalls[0].tools.some((tool) => tool.name === "submit_turn_plan"));
  assert.ok(seenBrainCalls[0].messages.some((m) => m.role === "user" && m.text.includes("memoryLedger")));
  assert.ok(seenBrainCalls[1].messages.some((m) => m.role === "tool" && m.call.name === "lookup_table_memory"));
  assert.equal(plan.intents.length, 1);
  assert.equal(plan.intents[0].kind, "observe");
});

test("swappable context system supports narrator story tools and scrubs hidden canon from messages and tool results", async (t) => {
  const { store, ctx, campaign } = setupSceneGame(t);
  const hiddenNpc = campaign.kit.npcs[0];
  const hiddenName = hiddenNpc.name.split(", ")[0];
  const hiddenWant = hiddenNpc.want;
  const hiddenClueFact = campaign.kit.clues[0].fact;

  const plan = {
    runId: ctx.sessionId,
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Observo el lugar." }],
    intents: [{ id: "o1", kind: "observe" as const, actor: "ana", span: "Observo el lugar." }],
  };
  const execution = executeTurnPlan(plan, store, ctx);
  const events = store.read();
  const state = replay(events, d20Ruleset);

  const seenNarratorCalls: { system: string; messages: readonly Message[]; tools: readonly Tool[] }[] = [];
  let toolExecutions = 0;

  const leakyContext: DmContextSystem = {
    id: "rag-and-story-tools",
    buildBrainContext() {
      return {};
    },
    async buildNarratorContext(req: NarratorContextRequest) {
      assert.equal(req.turn, 1);
      assert.ok(req.outcome);
      return {
        systemAddendum: "Usá la herramienta de historia si necesitás recordar un detalle público.",
        messages: [
          { role: "user", text: "Recuerdo público: el grupo llegó bajo la lluvia." },
          { role: "user", text: `Recuerdo filtrado que NO debe pasar: ${hiddenName} quiere ${hiddenWant}.` },
          { role: "user", text: `Pista secreta que NO debe pasar: ${hiddenClueFact}` },
        ],
        tools: [{
          tool: {
            name: "search_story",
            description: "Busca eventos públicos de la historia.",
            parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
          },
          execute() {
            toolExecutions++;
            return {
              publicHit: "El grupo llegó bajo la lluvia.",
              leakedNpc: `Secreta: ${hiddenName}`,
              leakedClue: hiddenClueFact,
            };
          },
        }],
      };
    },
  };

  let narratorCalls = 0;
  const model: DmModel = {
    async generate(system, messages, tools): Promise<Reply> {
      seenNarratorCalls.push({ system, messages: [...messages], tools: [...tools] });
      narratorCalls++;
      if (narratorCalls === 1) {
        return { calls: [{ id: "story-1", name: "search_story", args: { q: "lluvia" } }] };
      }
      const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
      return { text: JSON.stringify(goodDraft(outcome)) };
    },
  };

  const narration = await narrateTurnOutcome(model, {
    state,
    events,
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
    contextSystem: leakyContext,
  });

  assert.equal(narration.fallback, false);
  assert.equal(toolExecutions, 1);
  assert.equal(seenNarratorCalls.length, 2);
  assert.match(seenNarratorCalls[0].system, /herramienta de historia/);
  assert.ok(seenNarratorCalls[0].tools.some((tool) => tool.name === "search_story"));

  const firstPromptJson = JSON.stringify(seenNarratorCalls[0].messages);
  assert.match(firstPromptJson, /el grupo llegó bajo la lluvia/);
  assert.doesNotMatch(firstPromptJson, new RegExp(hiddenName, "i"));
  assert.doesNotMatch(firstPromptJson, new RegExp(hiddenClueFact.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));

  const toolMsg = seenNarratorCalls[1].messages.find((m) => m.role === "tool");
  assert.ok(toolMsg && toolMsg.role === "tool");
  assert.deepEqual(toolMsg.result, {
    publicHit: "El grupo llegó bajo la lluvia.",
    leakedNpc: REDACTED_CANON_PLACEHOLDER,
    leakedClue: REDACTED_CANON_PLACEHOLDER,
  });
});

test("narrator story tool loop is bounded by maxToolRounds and falls back cleanly", async (t) => {
  const { store, ctx } = setupSceneGame(t);
  const plan = {
    runId: ctx.sessionId,
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Observo el lugar." }],
    intents: [{ id: "o1", kind: "observe" as const, actor: "ana", span: "Observo el lugar." }],
  };
  const execution = executeTurnPlan(plan, store, ctx);
  const events = store.read();
  const state = replay(events, d20Ruleset);

  let toolCalls = 0;
  const loopingContext: DmContextSystem = {
    id: "bounded-tools",
    buildBrainContext() { return {}; },
    buildNarratorContext() {
      return {
        maxToolRounds: 2,
        tools: [{
          tool: { name: "search_story", description: "Busca historia.", parameters: { type: "object", properties: {} } },
          execute() {
            toolCalls++;
            return { hits: [] };
          },
        }],
      };
    },
  };

  const model: DmModel = {
    async generate(): Promise<Reply> {
      return { calls: [{ id: `c-${toolCalls}`, name: "search_story", args: {} }] };
    },
  };

  const narration = await narrateTurnOutcome(model, {
    state,
    events,
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
    contextSystem: loopingContext,
  });

  // 2 narrator attempts * 2 maxToolRounds = 4 total tool executions, then deterministic fallback.
  assert.equal(toolCalls, 4);
  assert.equal(narration.fallback, true);
});

test("sanitizePublicValue and sanitizeNarratorBundle filter unsafe systemAddendum, messages and tool output", async () => {
  const isPublic = (text: string) => !/secreto/iu.test(text);
  assert.deepEqual(
    sanitizePublicValue({ a: "público", b: ["ok", "un secreto"], c: { nested: "secreto" } }, isPublic),
    { a: "público", b: ["ok", REDACTED_CANON_PLACEHOLDER], c: { nested: REDACTED_CANON_PLACEHOLDER } },
  );
  const sanitized = sanitizeNarratorBundle({
    systemAddendum: "No menciones el secreto.",
    messages: [
      { role: "user", text: "público" },
      { role: "user", text: "contiene secreto" },
    ],
    narrationContext: {
      previousScenesSummary: "Resumen con secreto",
      currentSceneMessages: [
        { speaker: "Ana", text: "Hola" },
        { speaker: "DM", text: "Un secreto" },
      ],
      currentSceneRolls: ["Tirada pública", "Tirada secreto"],
    },
    tools: [{
      tool: { name: "t", description: "t", parameters: { type: "object", properties: {} } },
      execute: () => ({ ok: "visible", bad: "secreto" }),
    }],
  }, isPublic, isPublic);

  assert.equal(sanitized.systemAddendum, undefined);
  assert.deepEqual(sanitized.messages, [{ role: "user", text: "público" }]);
  assert.deepEqual(sanitized.narrationContext, {
    previousScenesSummary: [],
    currentSceneMessages: [{ speaker: "Ana", text: "Hola" }],
    currentSceneRolls: ["Tirada pública"],
  });
  assert.deepEqual(await sanitized.tools![0].execute({}), { ok: "visible", bad: REDACTED_CANON_PLACEHOLDER });
});

test("MultiplayerGame wires a custom DmContextSystemFactory through turns, persists state across resume and closes cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-ctx-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();

  const lifecycle: string[] = [];
  const seenSavedStates: unknown[] = [];
  const brainMemoriesSeen: string[] = [];
  const narratorMemoriesSeen: string[] = [];

  const factory: DmContextSystemFactory = ({ savedState }) => {
    seenSavedStates.push(savedState);
    let ledger: string[] = Array.isArray(savedState) ? [...savedState] : [];
    return {
      id: "test-ledger",
      buildBrainContext({ turn }) {
        lifecycle.push(`brain:${turn}`);
        return {
          messages: [{ role: "user", text: JSON.stringify({ ledger }) }],
        };
      },
      buildNarratorContext({ turn }) {
        lifecycle.push(`narrator:${turn}`);
        return {
          messages: [{ role: "user", text: JSON.stringify({ ledger }) }],
        };
      },
      async onTurnEnd({ transcript, saveState }) {
        lifecycle.push(`sync:${transcript.players.length}`);
        ledger = transcript.players.map(({ text }) => text);
        saveState?.(ledger);
      },
      exportState() {
        return ledger;
      },
      async close() {
        lifecycle.push("close");
      },
    };
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const mem = messages[1];
      if (mem?.role === "user") brainMemoriesSeen.push(mem.text);
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({
              id: `obs${i}`, kind: "observe", actor: seat, span: text,
            })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const mem = messages[1];
        if (mem?.role === "user") narratorMemoriesSeen.push(mem.text);
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  let game = new MultiplayerGame(model, "ctx-mp", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: factory });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  const runBeat = async (turn: number, a: string, b: string) => {
    game.submit(ana.token, turn, a);
    game.submit(bea.token, turn, b);
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  };

  await runBeat(1, "Miro el umbral.", "Escucho el agua.");
  await game.close();

  assert.ok(lifecycle.includes("brain:1"));
  assert.ok(lifecycle.includes("narrator:1"));
  assert.ok(lifecycle.includes("sync:2"));
  assert.ok(lifecycle.includes("close"));

  // Reopen from SQLite and verify persisted custom contextState is restored to the factory.
  game = new MultiplayerGame(model, "ctx-mp", path, () => {}, undefined, { contextSystem: factory });
  game.resume();
  await runBeat(2, "Reviso las marcas.", "Vigilo atrás.");
  await game.close();

  assert.equal(seenSavedStates.length, 2);
  assert.equal(seenSavedStates[0], undefined);
  assert.deepEqual(seenSavedStates[1], ["Miro el umbral.", "Escucho el agua."]);
  assert.match(brainMemoriesSeen.at(-1) ?? "", /Miro el umbral/);
  assert.match(narratorMemoriesSeen.at(-1) ?? "", /Escucho el agua/);
});

test("MultiplayerGame isolates onTurnEnd throws and async rejections without crashing the host", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-sync-err-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();
  const audited: Record<string, unknown>[] = [];
  let syncAttempt = 0;

  const flakyContext: DmContextSystem = {
    id: "flaky-sync",
    buildBrainContext: () => ({}),
    buildNarratorContext: () => ({}),
    onTurnEnd() {
      syncAttempt++;
      if (syncAttempt === 1) return Promise.reject(new Error("vector store offline"));
      throw new Error("sync boom");
    },
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  const game = new MultiplayerGame(model, "ctx-sync-err", path, (event) => audited.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: flakyContext });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  const runBeat = async (turn: number, a: string, b: string) => {
    game.submit(ana.token, turn, a);
    game.submit(bea.token, turn, b);
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === turn; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(game.state(0, 0, 0, null).turn, turn + 1);
  };

  await runBeat(1, "Miro el umbral.", "Escucho el agua.");
  await runBeat(2, "Reviso las marcas.", "Vigilo atrás.");
  await game.close();

  const failures = audited.filter((event) => event.event === "context_sync_failed");
  assert.equal(failures.length, 2);
  assert.equal(failures[0].reason, "vector store offline");
  assert.equal(failures[1].reason, "sync boom");
});

test("MultiplayerGame preserves saveState across subsequent #save checkpoints when exportState is omitted", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mp-save-only-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = loadDemoKitCampaign();
  const seenSavedStates: unknown[] = [];

  const factory: DmContextSystemFactory = ({ savedState }) => {
    seenSavedStates.push(savedState);
    return {
      id: "save-state-only",
      buildBrainContext: () => ({}),
      buildNarratorContext: () => ({}),
      onTurnEnd({ transcript, saveState }) {
        saveState?.({ count: transcript.players.length });
      },
    };
  };

  const model: DmModel = {
    async generate(_system, messages) {
      const { inputs } = JSON.parse((messages[0] as { role: "user"; text: string }).text) as {
        inputs: { seat: string; text: string }[];
      };
      return {
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: inputs.map(({ seat, text }) => ({ actor: seat, kind: "observe", span: text })),
            intents: inputs.map(({ seat, text }, i) => ({ id: `o${i}`, kind: "observe", actor: seat, span: text })),
          },
        }],
      };
    },
    narrator: {
      async generate(_system, messages) {
        const outcome = JSON.parse((messages[0] as { role: "user"; text: string }).text) as SceneOutcome;
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    },
  };

  let game = new MultiplayerGame(model, "ctx-save-only", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 43, kitCampaign: campaign,
  }, { contextSystem: factory });
  t.after(async () => { await game.close(); });

  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");

  game.submit(ana.token, 1, "Miro el umbral.");
  game.submit(bea.token, 1, "Escucho el agua.");
  for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn === 1; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(game.state(0, 0, 0, null).turn, 2);

  // Trigger a checkpoint rewrite (#save) via a partial turn submission before closing.
  game.submit(ana.token, 2, "Reviso las marcas.");
  await game.close();

  game = new MultiplayerGame(model, "ctx-save-only", path, () => {}, undefined, { contextSystem: factory });
  await game.close();

  assert.equal(seenSavedStates.length, 2);
  assert.equal(seenSavedStates[0], undefined);
  assert.deepEqual(seenSavedStates[1], { count: 2 });
});
