import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { CURRENT_RUNTIME_VERSION, inspirationBalance, LEGACY_RUNTIME_VERSION, projectScene, replay, resumeRule } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import { createMonster, d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet, ZoneId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { advanceCombat, openEncounter } from "../src/combat-driver.js";
import { d20Canon } from "../src/d20.js";
import type { DmModel, Reply } from "../src/model.js";
import { heldItems, lootNamed } from "../src/loot.js";
import { MultiplayerGame } from "../src/multiplayer.js";
import { createGameServer } from "../src/serve.js";
import { tableRollResults } from "../src/table-display.js";
import {
  buildPlanContext,
  departureStayVetoes,
  heldDepartures,
  pendingClarification,
  spotlightSeats,
  planTurn,
  TURN_PLAN_KINDS,
  turnPlanIntentSchema,
} from "../src/turn-plan.js";
import type { MessageReply, PlanCritique, TurnPlan } from "../src/turn-plan.js";
import { buildSceneOutcome, checkNarration, renderSceneOutcome } from "../src/scene-outcome.js";
import { executeTurnPlan, heldTripTime, narrateTurnOutcome } from "../src/turn-plan-executor.js";
import type { DeparturePlan, PlanExecutionResult } from "../src/turn-plan-executor.js";
import type { IntentResult, TurnPlanIntent } from "../src/turn-plan.js";
import { loadDemoKitCampaign, restoreKitCampaign, textSnapshot } from "../src/text-session.js";

test("private motives and fears may be explicitly unanswered in a talk intent", () => {
  for (const dialogueKind of ["agenda", "fear"] as const) {
    const parsed = turnPlanIntentSchema.safeParse({ id: "ask", actor: "ana", kind: "talk", npcId: "guard",
      span: "¿Qué temés?", dialogueKind, questionOutcome: { status: "unknown", reason: "El centinela no quiere hablar de eso." } });
    assert.equal(parsed.success, true);
  }
});

test("local guidance names the place or the person being asked about", () => {
  const ask = { id: "ask", actor: "ana", kind: "talk", npcId: "guard", span: "¿Dónde está Ilse?", dialogueKind: "local_guidance" };
  const parsed = turnPlanIntentSchema.safeParse(ask);
  assert.equal(parsed.success, false);
  assert.match(parsed.error!.issues[0].message, /targetId/u);
  assert.equal(turnPlanIntentSchema.safeParse({ ...ask, targetId: "herbalist" }).success, true);
  assert.equal(turnPlanIntentSchema.safeParse({ ...ask, routeId: "walk" }).success, true);
});

test("a motive question repair names the outcome its dialogue kind accepts", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const span = "¿Y por qué entrarías vos?";
  const inputs = [{ id: "ask", seat: "ana", text: span }];
  const intent = (questionOutcome: TurnPlanIntent["questionOutcome"]) => ({
    id: "why", kind: "talk", actor: "ana", npcId: "guard", span, dialogueKind: "agenda", questionOutcome });
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      if (++attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /intents\.0\.questionOutcome: [^;]*dialogueKind:"agenda"[^;]*status:"unknown"/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["ask"], intents: [attempts === 1
        ? intent({ status: "partially_answered", unresolved: "No dice qué buscan adentro." })
        : intent({ status: "unknown", reason: "Prefiero guardarme mis motivos." })] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(attempts, 2);
  assert.equal(plan.intents[0]?.questionOutcome?.status, "unknown");
});

function sluiceKit(dc = 12): CampaignPackageV2 {
  const door = { type: "feature" as const, featureId: "door" };
  const failure = [{ type: "clock" as const, clockId: "alarm", amount: 1 }];
  return {
    schemaVersion: 2,
    id: "sluice_kit",
    title: "La Compuerta",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es",
    toneNotes: ["Rioplatense voseo"],
    contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "Sur" }],
      topologies: [{
        id: "sluice",
        entrySceneId: "yard",
        scenes: [
          {
            id: "yard",
            name: "Patio de la compuerta",
            regionId: "south",
            x: 0,
            y: 0,
            sensoryFrame: "El agua golpea la reja oxidada bajo una lluvia fina.",
            question: "¿Cómo entran a la compuerta?",
            npcIds: ["guard"],
            features: [
              {
                id: "door",
                name: "Puerta trabada",
                initialState: "locked",
                states: ["locked", "forced", "open"],
                transitions: [
                  { id: "force", from: "locked", to: "forced", action: "Forzar la puerta" },
                  { id: "open", from: "forced", to: "open", action: "Empujar la puerta" },
                ],
              },
              {
                id: "lantern",
                name: "Farol del patio",
                initialState: "unlit",
                states: ["unlit", "lit"],
                transitions: [
                  { id: "light", from: "unlit", to: "lit", action: "Encender el farol" },
                ],
              },
            ],
            clocks: [{
              id: "alarm",
              name: "Alarma",
              segments: 2,
              signal: "Pasos apresurados resuenan adentro.",
              onFillComplicationId: "bell",
            }],
            checks: [{
              id: "force_door",
              target: door,
              stat: "FUE",
              dc,
              reason: "Forzar la puerta trabada",
              help: "Sostengo la hoja para hacer palanca",
              success: [{ ...door, transitionId: "force" }],
              failure,
              natural20: [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }],
              natural1: failure,
            }],
          },
          {
            id: "inside",
            name: "Sala de cadenas",
            regionId: "south",
            x: 0,
            y: -1,
            sensoryFrame: "Cadenas húmedas cuelgan sobre el canal negro.",
            question: "¿Qué hacen ahora?",
            npcIds: ["guard"],
            features: [{ id: "door", name: "Puerta interior", initialState: "locked", states: ["locked"] }],
          },
          {
            id: "end",
            name: "Salida del dique",
            regionId: "south",
            x: 0,
            y: -2,
            sensoryFrame: "La compuerta cede y el paso hacia el valle queda despejado.",
            question: "¿Qué hacen ahora?",
            terminal: true,
            npcIds: [],
            features: [],
          },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "talk", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
          { id: "enter_travel", from: "yard", to: "inside", method: "travel", requires: [] },
          { id: "back", from: "inside", to: "yard", method: "travel", requires: [] },
          { id: "walk", from: "inside", to: "end", method: "travel", requires: [] },
          { id: "shortcut", from: "yard", to: "end", method: "travel", requires: ["search"] },
        ],
      }],
      npcs: [{
        id: "guard",
        name: "Sereno",
        archetype: "Centinela",
        want: "Mantener el dique seguro",
        fear: "Inundación",
        boundary: "No abrir la brecha sin garantía",
        voice: "Seco",
        offers: [{ id: "proof", terms: "Demostrar que el dique está firme", cost: "Esperar inspección" }],
      }],
      clues: [{
        id: "latch",
        fact: "El pestillo oculto abre la puerta trabada",
        discoveries: [
          { topologyId: "sluice", sceneId: "yard", featureId: "door", method: "inspect" },
          { topologyId: "sluice", sceneId: "yard", npcId: "guard", method: "ask", gate: { featureId: "door", state: "forced", refusal: "Primero aseguren la puerta." } },
        ],
      }],
      objectives: [{ id: "entry", topologyId: "sluice", goal: "Entrar al dique", routeIds: ["fight", "talk", "search"] }],
      complications: [{ id: "bell", topologyId: "sluice", sceneId: "yard", cue: "Suena una campana." }],
      twists: [],
      bosses: [],
      palettes: [],
    },
  };
}

function makeSheet(id: string, name: string): CharacterSheet {
  return {
    id,
    name,
    job: "guerrero",
    weapon: "mandoble",
    armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo"],
    jobSkills: [],
    level: 1,
    xp: 0,
    hp: 10,
    maxHp: 10,
    mp: 1,
    maxMp: 1,
    inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [],
    caido: false,
    zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
}

function setupStore(t: TestContext, dc = 12, kit = sluiceKit(dc)) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  store.initialize(kit, 7, { ...ctx, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, { ...ctx, actor: "setup" });
  return { store, ctx };
}

test("clause bookkeeping preserves both seats without presenting disposition reasons as answers", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { id: "msg-ana", seat: "ana", text: "Estoy hablando y no me están escuchando." },
    { id: "msg-bea", seat: "bea", text: "¿Qué hace el sereno? ¿Por qué vino Ana?" },
  ];
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        consumedInputIds: inputs.map(({ id }) => id),
        intents: [{ id: "yard", kind: "scene_question", actor: "bea", span: "¿Qué hace el sereno?", targetId: "guard",
          questionOutcome: { status: "visible", description: "El sereno vigila la entrada." } }],
        dispositions: [
          { input: 0, span: inputs[0].text, status: "acknowledged", reason: "Ana, te escucho. Vamos por partes." },
          { input: 1, span: "¿Por qué vino Ana?", status: "held", reason: "Bea, solo Ana puede decir por qué vino." },
        ],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  const execution = executeTurnPlan(plan, store, ctx);
  const outcome = buildSceneOutcome({ events: store.read(), state: replay(store.read()),
    sessionId: ctx.sessionId, execution, delivered: [] });
  assert.deepEqual(plan.messageReplies?.map(({ seat, status }) => [seat, status]), [
    ["ana", "table_talk"], ["bea", "intent"], ["bea", "held"],
  ]);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Ana, te escucho/);
  assert.match(renderSceneOutcome(outcome), /vigila la entrada/);
  assert.doesNotMatch(renderSceneOutcome(outcome), /solo Ana puede decir por qué vino/);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Estoy hablando y no me están escuchando|¿Por qué vino Ana\?/);
  const draft = { ambience: null, callback: null, invitation: outcome.invitation?.question,
    segments: outcome.beats.map(({ fact }) => ({ kind: "narration", text: fact })) };
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[outcome.beats.findIndex(({ fact }) => fact.includes("vigila la entrada"))].text = "Sigue lloviendo.";
  assert.ok(checkNarration(outcome, draft).some((problem) => problem.includes("falta el resultado confirmado")));
});

test("the Brain is instructed to treat chat as onroll unless it is explicitly marked offroll", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { seat: "ana", text: "Bea, ¿escuchás algo detrás de la puerta?" },
    { seat: "bea", text: "offroll: enseguida vuelvo." },
  ];
  let instructions = "";
  const plan = await planTurn({
    async generate(system) {
      instructions = system;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "ask", kind: "callout", actor: "ana", targetId: "bea", span: inputs[0].text, calloutMode: "ask" }],
        dispositions: [{ input: 1, span: inputs[1].text, status: "ooc", reason: "Bea anuncia una pausa." }],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.match(instructions, /onroll por defecto.*solo.*marcador literal «offroll»/u);
  assert.deepEqual(plan.intents.map(({ kind, span }) => [kind, span]), [["callout", inputs[0].text]]);
  assert.deepEqual(plan.messageReplies?.map(({ status }) => status), ["intent", "ooc"]);
});

test("an uncited clause requires planner repair, without answering messages left in the inbox", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { id: "now", seat: "ana", text: "Bueno, miro al sereno. ¿Por qué vino Bea?" },
    { id: "later", seat: "bea", text: "Ya les voy a contar." },
  ];
  const observed = "Bueno, miro al sereno.";
  const questioned = "¿Por qué vino Bea?";
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      attempts++;
      if (attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /inputs\[0\] «¿Por qué vino Bea\?»/u);
        assert.doesNotMatch(repair.text, /«Bueno|Ya les voy a contar/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        consumedInputIds: ["now"],
        intents: [{ id: "look", kind: "observe", actor: "ana", span: observed,
          observationResult: "El centinela sigue en la entrada." }],
        declarations: [{ kind: "observe", actor: "ana", span: observed }],
        ...(attempts === 2 && { dispositions: [
          { input: 0, span: questioned, status: "held", reason: "Bea puede contarte por qué vino cuando quiera." },
        ] }),
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.deepEqual(plan.dispositions?.map(({ seat, span, status }) => [seat, span, status]), [
    ["ana", "¿Por qué vino Bea?", "held"],
  ]);
  assert.equal(attempts, 2);
});

test("an uncovered short command before a question requires planner repair", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const command = "Huyo";
  const question = "¿qué dado tiro?";
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      if (++attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /inputs\[0\] «Huyo,»/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "die", kind: "query", actor: "ana", span: question, question }],
        ...(attempts === 2 && { dispositions: [
          { input: 0, span: command, status: "held", reason: "Primero decime por dónde querés salir." },
        ] }),
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: `${command}, ${question}` }] });
  assert.equal(attempts, 2);
  assert.deepEqual(plan.dispositions?.map(({ span }) => span), [command]);
});

test("only after exhausting planner repair does an uncovered clause get held", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [{ seat: "ana", text: "¿Por qué vino Bea?" }, { seat: "bea", text: "Examino la puerta trabada." }];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "look", kind: "observe", actor: "bea", span: inputs[1].text, featureId: "door" }],
        declarations: [{ kind: "observe", actor: "bea", span: inputs[1].text }],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(attempts, 3);
  assert.deepEqual(plan.dispositions?.map(({ seat, span, status }) => [seat, span, status]), [
    ["ana", inputs[0].text, "held"],
  ]);
  const execution = executeTurnPlan(plan, store, ctx);
  const outcome = buildSceneOutcome({ events: store.read(), state: replay(store.read()), sessionId: ctx.sessionId, execution, delivered: [] });
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /Bea examina la puerta trabada\./);
  assert.doesNotMatch(narration, /¿Lo retomamos\?/);
  assert.ok(!narration.includes(inputs[0].text));
});

test("exhausted repairs keep the partial draft with the most covered input", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { seat: "ana", text: "Examino la puerta trabada." },
    { seat: "bea", text: "Miro el farol." },
    { seat: "bea", text: "¿Por qué vino Ana?" },
  ];
  const observations = inputs.slice(0, 2).map(({ seat, text }, i) => ({
    id: `look${i}`, kind: "observe", actor: seat, span: text, featureId: i === 0 ? "door" : "lantern",
  }));
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const intents = ++attempts === 2 ? observations : observations.slice(0, 1);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents,
        declarations: intents.map(({ kind, actor, span }) => ({ kind, actor, span })),
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(attempts, 3);
  assert.deepEqual(plan.intents.map(({ id }) => id), ["look0", "look1"]);
  assert.deepEqual(plan.dispositions?.map(({ span, status }) => [span, status]), [[inputs[2].text, "held"]]);
});

test("exhausted repairs prefer executing an action to holding the same words", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const action = "Examino la puerta trabada.";
  const question = "¿Por qué vino Ana?";
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const execute = ++attempts === 2;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: execute ? {
        intents: [{ id: "look", kind: "observe", actor: "ana", span: action, featureId: "door" }],
        declarations: [{ kind: "observe", actor: "ana", span: action }],
      } : {
        intents: [], dispositions: [
          { input: 0, span: action, status: "held", reason: "Primero hay que acercarse a la puerta." },
        ],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: action }, { seat: "bea", text: question }] });
  assert.equal(attempts, 3);
  assert.deepEqual(plan.intents.map(({ id }) => id), ["look"]);
  assert.deepEqual(plan.dispositions?.map(({ span, status }) => [span, status]), [[question, "held"]]);
});

test("exhausted repairs prefer total coverage over intent coverage and favor the later draft on a tie", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { seat: "ana", text: "Examino la puerta trabada." },
    { seat: "bea", text: "Miro alrededor." },
    { seat: "bea", text: "¿Por qué vino Ana?" },
  ];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const first = ++attempts === 1;
      const { seat: actor, text: span } = inputs[first ? 0 : 1];
      const declaration = { kind: "observe", actor, span };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ ...declaration, id: `look${attempts}` }],
        declarations: [declaration],
        ...(first ? {} : { dispositions: [
          { input: 0, span: inputs[0].text, status: "held", reason: "Primero hay que acercarse a la puerta." },
        ] }),
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(attempts, 3);
  assert.deepEqual(plan.intents.map(({ id }) => id), ["look3"]);
  assert.deepEqual(plan.dispositions?.map(({ span, status }) => [span, status]), [
    [inputs[0].text, "held"], [inputs[2].text, "held"],
  ]);
});

test("a targetless search gets a result without disclosing hidden contents", (t) => {
  const { store, ctx } = setupStore(t);
  const inputs = [{ seat: "ana", text: "Busco un pasadizo oculto." }, { seat: "bea", text: "Me quedo acá." }];
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq, inputs,
    intents: [
      { id: "search", kind: "observe", actor: "ana", span: inputs[0].text },
      { id: "stay", kind: "stay", actor: "bea", span: inputs[1].text },
    ],
  }, store, ctx);
  const events = store.read();
  assert.deepEqual(execution.committedSeqs, []);
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /Ana .*no distingue nada nuevo a simple vista/);
  assert.match(narration, /Bea dice que quiere quedarse/);
  assert.doesNotMatch(narration, /pestillo oculto/);
});

test("a beat cannot consume authored transitions as observation or unrelated dialogue", async (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.push({
    id: "seal", name: "Sello de Raíces", initialState: "read", states: ["read", "closed"],
    transitions: [{ id: "invert", from: "read", to: "closed", action: "Invertir el pulso del sello para estabilizar el portal" }],
  });
  const { store, ctx } = setupStore(t, 12, kit);
  store.record({ type: "set_sheet", playerId: "ivo", sheet: makeSheet("ivo", "Ivo") }, ctx);
  const inputs = ["ana", "bea", "ivo"].map((seat) => ({
    id: seat, seat, text: "—Intento invertir el pulso del sello siguiendo la grieta de la runa partida para cerrar el arco.",
  }));
  const events = store.read();
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const intents = inputs.map(({ seat, text }) => ({
        id: seat, actor: seat, span: text,
        ...(attempts === 0 ? { kind: "move_local", targetId: "seal" }
          : { kind: "interact", featureId: "seal", transitionId: "invert" }),
      }));
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        decision: "advance", consumedInputIds: inputs.map(({ id }) => id), intents,
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(attempts, 2);
  const execution = executeTurnPlan(plan, store, ctx);
  assert.deepEqual(execution.results.map(({ status, rejection }) => [status, rejection?.code]), [
    ["applied", undefined], ["rejected", "already_resolved"], ["rejected", "already_resolved"],
  ]);
  assert.equal(projectScene(replay(store.read()), ctx.sessionId)?.features.get("seal")?.state, "closed");
});

test("the planner decides whether a paraphrased declaration is the authored seal action", async (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.push({
    id: "seal", name: "Sello", initialState: "read", states: ["read", "closed"],
    transitions: [{ id: "invert", from: "read", to: "closed", action: "Invertir el pulso del sello para estabilizar el portal" }],
  });
  const { store, ctx } = setupStore(t, 12, kit);
  const events = store.read();
  const text = "Invierto el pulso del sello";
  const draft = (intent: Omit<TurnPlanIntent, "id" | "actor" | "span">) => planTurn({
    async generate(system) {
      assert.match(system, /aunque la abrevie o parafrasee/u);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ id: "seal", actor: "ana", span: text, ...intent }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }] });
  const generic = await draft({ kind: "improvise", involves: [], improvisation: {
    id: "invertir_pulso", name: "Invertir el pulso del sello", target: "self", roll: "none",
  } });
  assert.equal(generic.intents[0].kind, "improvise");
  const plan = await draft({ kind: "interact", featureId: "seal", transitionId: "invert" });
  assert.equal(plan.intents[0].transitionId, "invert");
  assert.equal(executeTurnPlan(plan, store, ctx).results[0].status, "applied");
  assert.equal(projectScene(replay(store.read()), ctx.sessionId)?.features.get("seal")?.state, "closed");
});

for (const staleGuard of [false, true]) {
  test(staleGuard ? "a carried-over guard cannot spend the action of a fresh declared skill"
    : "a beat cannot skip a declared skill in favour of another hero's dialogue", async (t) => {
    const { store, ctx } = setupStore(t);
    store.record({ type: "set_sheet", playerId: "ana", sheet: {
      ...makeSheet("ana", "Noa"), job: "sanador", jobSkills: ["curar"], mp: 5, maxMp: 5,
    } }, ctx);
    store.record({ type: "set_sheet", playerId: "bea", sheet: {
      ...makeSheet("bea", "Mara"), hp: 0, caido: true,
    } }, ctx);
    store.record({ type: "set_sheet", playerId: "ivo", sheet: makeSheet("ivo", "Ivo") }, ctx);
    const guard = { id: "previous", seat: "ana", text: "Me mantengo en guardia.", carriedOver: true as const };
    const aside = { id: "aside", seat: "ana", text: "Sereno, no venimos por tu llave. Mara se nos muere ahí." };
    const heal = { id: "heal", seat: "ana", text: "—Uso Curar sobre Mara." };
    const question = { id: "talk", seat: "ivo", text: "Sereno, ¿qué querés que hagamos?" };
    const inputs = [staleGuard ? guard : aside, heal, question];
    const events = store.read();
    let attempts = 0;
    const plan = await planTurn({
      async generate() {
        attempts++;
        const intents = [
          { id: "talk", actor: "ivo", span: question.text, kind: "talk", npcId: "guard", dialogueKind: "agenda" },
          ...(staleGuard && attempts === 1
            ? [{ id: "guard", actor: "ana", span: guard.text, kind: "support", supportAction: "guard" }] : []),
          ...(!staleGuard && attempts === 2
            ? [{ id: "aside", actor: "ana", span: aside.text, kind: "talk", npcId: "guard", dialogueKind: "banter" }] : []),
          ...(staleGuard || attempts > 1
            ? [{ id: "heal", actor: "ana", span: heal.text, kind: "skill", abilityId: "curar", targetId: "bea" }] : []),
        ];
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          decision: "advance", consumedInputIds: inputs.map(({ id }) => id), intents,
          ...(attempts > 1 && { dispositions: [{ input: 0, span: inputs[0].text, status: "acknowledged",
            reason: staleGuard ? "El intento de curar tiene prioridad sobre la guardia." : "El sereno oye la advertencia sobre Mara." }] }),
        } }] };
      },
    }, { runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events, inputs });
    assert.equal(attempts, staleGuard ? 2 : 3);
    const execution = executeTurnPlan(plan, store, ctx);
    assert.deepEqual(execution.results.map(({ kind, status }) => [kind, status]), [["talk", "applied"], ["skill", "applied"]]);
    assert.ok((replay(store.read()).party.get("bea")?.sheet as CharacterSheet).hp > 0);
  });
}

test("using a potion does not declare a skill mentioned as the reason for healing", async (t) => {
  const { store, ctx } = setupStore(t);
  const text = "Uso una poción para recuperarme de la embestida.";
  const intent = { id: "drink", actor: "ana", span: text, kind: "item", itemId: "pocion_vida" };
  const events = store.read();
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [intent] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }] });
  assert.deepEqual(plan.intents, [intent]);
});

test("articles and skill or spell prefixes do not hide the named skill declaration", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] };
    },
  };
  for (const text of ["Uso la habilidad de Curar sobre Bea.", "Uso mi habilidad de Curar.", "Lanzo el hechizo de Curar."]) {
    await assert.rejects(planTurn(model, {
      runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }],
    }), /ana declaró.*curar/u);
  }
});

test("only a consumed retraction from the same seat bypasses coverage", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const spell = "Uso Proyectil arcano";
  for (const inputs of [
    [{ id: "m1", seat: "ana", text: `${spell}… no, mejor no / cancelo` }],
    [{ id: "m1", seat: "ana", text: spell }, { id: "m2", seat: "ana", text: "Cancelo." }],
  ]) {
    const plan = await planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          consumedInputIds: inputs.map(({ id }) => id), intents: [],
        } }] };
      },
    }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
    assert.deepEqual(plan.intents, []);
  }
  await assert.rejects(planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [
    { seat: "ana", text: spell }, { seat: "bea", text: "Cancelo." },
  ] }), /ana declaró.*proyectil_arcano/u);
  await assert.rejects(planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["m1"], intents: [] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [
    { id: "m1", seat: "ana", text: spell }, { id: "m2", seat: "ana", text: "Cancelo." },
  ] }), /ana declaró.*proyectil_arcano/u);
});

test("potion and named retractions leave the choice of remaining actions to the planner", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const spell = "Uso Proyectil arcano";
  const params = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events };
  for (const text of [
    `${spell}… y la poción no, mejor no.`,
    `${spell}. Uso la poción. Cancelo.`,
    `${spell}. Uso Curar. Cancelo Curar.`,
    `${spell}. Uso Curar. Cancelo la habilidad.`,
    `Uso Curar. ${spell}. Cancelo Curar.`,
  ]) {
    const inputs = [{ seat: "ana", text }];
    const deferred = await planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] };
      },
    }, { ...params, inputs });
    assert.deepEqual(deferred.intents, []);
    const intent = { id: "spell", actor: "ana", span: spell, kind: "skill", abilityId: "proyectil_arcano" };
    const plan = await planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [intent] } }] };
      },
    }, { ...params, inputs });
    assert.deepEqual(plan.intents, [intent]);
  }
});

test("a separate no does not negate a subsequent skill declaration", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const params = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events };
  for (const text of ["No. Uso Curar.", "No; uso Curar.", "No, uso Curar.", "No\nUso Curar."]) {
    await assert.rejects(planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] };
      },
    }, { ...params, inputs: [{ seat: "ana", text }] }), /ana declaró.*curar/iu);
  }
});

for (const [cue, text, intents] of [
  ["inline", "Uso Curar sobre Bea, no, cancelo", []],
  ["after an apology", "Uso Curar. Perdón, cancelo", []],
  ["against a different target", "Uso Curar sobre Bea. Uso Proyectil arcano. No uso Curar sobre Mara", [
    { id: "heal", kind: "skill", actor: "ana", span: "Uso Curar sobre Bea", targetId: "bea", abilityId: "curar" },
  ]],
  ["without an action", "No uso Curar sobre Mara", []],
  ["as an accented imperative", "Uso Curar. Olvídenlo", []],
  ["as a change of mind", "Uso Curar. Me arrepiento", []],
  ["as a standalone no", "Uso Curar, no, esperá", []],
  ["after the named object", "Uso Curar. Curar no.", []],
  ["after a pronoun", "Uso Curar. Eso no.", []],
  ["across an ellipsis", "Uso Curar. Mejor… no.", []],
  ["across three dots", "Uso Curar. Mejor... no.", []],
] as const) {
  test(`the planner handles a retraction cue ${cue} without coverage retries`, async (t) => {
    const { store, ctx } = setupStore(t);
    const events = store.read();
    const plan = await planTurn({
      async generate(_system, messages) {
        assert.equal(messages.length, 1);
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, dispositions: [{
          input: 0, span: intents.length ? text.slice(intents[0].span.length).replace(/^\. /u, "") : text,
          status: "acknowledged", reason: "Entendido, queda retirada esa declaración.",
        }] } }] };
      },
    }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }] });
    assert.deepEqual(plan.intents, intents);
  });
}

test("a valid target clarification covers the named skill, not another declaration from that seat", async (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "set_sheet", playerId: "ana", sheet: {
    ...makeSheet("ana", "Ana"), job: "sanador", jobSkills: ["curar", "curacion_mayor"], mp: 5, maxMp: 5,
  } }, ctx);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Cai") }, ctx);
  const text = "Uso Curar sobre mi compañera.";
  const options = [["bea", "A Bea"], ["cai", "A Cai"]].map(([targetId, label]) => ({
    label, intent: { id: targetId, kind: "skill", actor: "ana", span: text, abilityId: "curar", targetId },
  }));
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [], clarification: { seat: "ana", question: "¿A quién curás?", options },
      } }] };
    },
  };
  const events = store.read();
  const params = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events };
  const inputs = [{ seat: "ana", text }];
  const plan = await planTurn(model, { ...params, inputs });
  assert.deepEqual(pendingClarification(plan)?.optionIntents, options.map(({ intent }) => intent));
  await assert.rejects(planTurn(model, {
    ...params, inputs: [...inputs, { seat: "ana", text: "Uso Curación mayor sobre Ana." }],
  }), /ana declaró.*curacion_mayor/u);
});

test("the Brain hears the recent public table and NPC lines already told, never this turn's inputs or private lines", async (t) => {
  const { store, ctx } = setupStore(t);
  for (let i = 0; i < 2; i++) {
    store.record({ type: "npc_dialogue", sceneId: "yard", npcId: "guard", recipients: ["ana", "bea"],
      response: { kind: "offer", offerId: "proof" }, cause: { sourceId: "ana" } }, ctx);
  }
  const events = store.read();
  const seq = events.at(-1)!.seq;
  const transcript = {
    enteredAt: seq,
    names: new Map([["ana", "Ana"], ["bea", "Bea"]]),
    rolls: [],
    narration: [
      { cursor: 1, seq, text: "Un centinela los mira desde el dique." },
      { cursor: 2, seq, text: "Solo Bea oye un susurro.", recipients: ["bea"] },
    ],
    players: [
      { afterNarration: 1, afterRoll: seq, playerId: "bea", text: "¿Nos dejás pasar?" },
      { afterNarration: 2, afterRoll: seq, playerId: "ana", text: "Tranqui, ya te cubro." },
      { afterNarration: 2, afterRoll: seq, playerId: "bea", text: "Dejá de ignorarme" },
    ],
  };
  const heard: unknown[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      heard.push(JSON.parse((messages[0] as { text: string }).text).tableMemory);
      return { calls: [{ id: "wait", name: "submit_turn_plan", args: { decision: "wait", intents: [] } }] };
    },
  };
  const params = { runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ id: "m2", seat: "bea", text: "Dejá de ignorarme" }], mustAdvance: false };
  await planTurn(model, { ...params, transcript });
  await planTurn(model, params);
  const [memory, none] = heard as [{ recentLines: unknown; alreadyTold: { npcId: string; line: string; times: number }[] }, unknown];
  assert.deepEqual(memory.recentLines, [
    { speaker: "DM", text: "Un centinela los mira desde el dique." },
    { speaker: "Bea", text: "¿Nos dejás pasar?" },
    { speaker: "Ana", text: "Tranqui, ya te cubro." },
  ]);
  assert.deepEqual(memory.alreadyTold.map(({ npcId, times }) => [npcId, times]), [["guard", 2]]);
  assert.ok(memory.alreadyTold[0].line);
  assert.equal(none, undefined);
});

test("a numbered clarification choice leaves a new question for planner repair", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "Le pregunto qué está pasando.";
  const selected = { id: "ask", kind: "talk" as const, actor: "ana", span: originalText, npcId: "guard", dialogueKind: "agenda" as const };
  const question = "¿Por qué vino Bea?";
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      if (++attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /inputs\[0\] «¿Por qué vino Bea\?»/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [selected],
        ...(attempts === 2 && { dispositions: [
          { input: 0, span: question, status: "held", reason: "Bea puede contarte por qué vino." },
        ] }),
      } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: `Opción 1. ${question}` }],
    clarification: { seat: "ana", originalText, question: "¿A quién le preguntás?", readings: ["Al sereno", "A la herbolaria"],
      plannedSpans: [], optionIntents: [selected, { ...selected, id: "other", npcId: "herbalist" }] },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(plan.intents, [selected]);
  assert.deepEqual(plan.dispositions?.map(({ span }) => span), [question]);
});

test("a chosen clarification check still resolves after the planner adds its finding", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "Reviso la puerta.";
  const improvisation = { id: "examinar_puerta", name: "Examinar la puerta", target: "self" as const, roll: "check" as const,
    stat: "PER" as const, skill: "percibir" as const, difficulty: "media" as const };
  const selected = { id: "look", kind: "improvise" as const, actor: "ana", span: originalText, involves: [], improvisation };
  const finding = "La bisagra de abajo está suelta y cede al empujarla.";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const intent = attempts++ === 0 ? selected : { ...selected, improvisation: { ...improvisation, finding } };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [intent] } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: "Opción 1" }],
    onCritique: (critique) => critiques.push(critique),
    clarification: { seat: "ana", originalText, question: "¿Qué hacés con la puerta?", readings: ["La revisás", "La forzás"],
      plannedSpans: [], optionIntents: [selected, { ...selected, id: "force", improvisation: { ...improvisation, skill: "atletismo" as const } }] },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(critiques.map(({ kind }) => kind), ["empty_information_check"]);
  assert.equal(plan.intents[0].improvisation?.finding, finding);
});

test("a chosen clarification check keeps the finding it was offered with", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "Reviso la puerta.";
  const improvisation = { id: "examinar_puerta", name: "Examinar la puerta", target: "self" as const, roll: "check" as const,
    stat: "PER" as const, skill: "percibir" as const, difficulty: "media" as const };
  const selected = { id: "hinge", kind: "improvise" as const, actor: "ana", span: originalText, involves: [],
    improvisation: { ...improvisation, finding: "La bisagra de abajo está suelta." } };
  const other = { ...selected, id: "lock", improvisation: { ...improvisation, finding: "El cerrojo tiene rasguños frescos." } };
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const intent = attempts++ === 0 ? { ...other, id: selected.id } : selected;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [intent] } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: "Opción 1" }],
    clarification: { seat: "ana", originalText, question: "¿Qué mirás de la puerta?", readings: ["La bisagra", "El cerrojo"],
      plannedSpans: [], optionIntents: [selected, other] },
  });
  assert.equal(attempts, 2);
  assert.equal(plan.intents[0].improvisation?.finding, selected.improvisation.finding);
});

test("a displayed clarification label repairs a draft that resolves the wrong option", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "Le pregunto cómo abrir la reja.";
  const other = { id: "first", kind: "talk" as const, actor: "ana", span: originalText, npcId: "guard", dialogueKind: "agenda" as const };
  const selected = { id: "second", kind: "talk" as const, actor: "ana", span: originalText,
    npcId: "herbalist", dialogueKind: "answer" as const, clueId: "latch" };
  const label = "A herbolaria";
  let attempts = 0;
  let plannerContext: unknown;
  const plan = await planTurn({
    async generate(_system, messages) {
      const first = messages[0];
      assert.ok(first.role === "user");
      plannerContext = JSON.parse(first.text).inputs[0].clarification.options;
      if (++attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /inputs\[0\].*A herbolaria/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [attempts === 1 ? { ...other, id: selected.id } : { ...selected, id: "ask" }],
      } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: label }],
    clarification: { seat: "ana", originalText, question: "¿A quién le preguntás?", readings: ["Al Sereno", "A Ilse"],
      displayedReadings: ["Al centinela", label], plannedSpans: [], optionIntents: [other, selected] },
  });
  assert.deepEqual(plan.intents, [{ ...selected, id: "ask" }]);
  assert.equal(attempts, 2);
  assert.deepEqual(plannerContext, [
    { label: "Al Sereno", displayedLabel: "Al centinela", intent: other },
    { label: "A Ilse", displayedLabel: label, intent: selected },
  ]);
  assert.deepEqual(plan.dispositions, []);
});

test("a numeric clarification reply answers the saved NPC question with its original span", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "Le pregunto qué está pasando.";
  const selected = { id: "option1", kind: "talk" as const, actor: "ana", span: originalText,
    npcId: "herbalist", dialogueKind: "answer" as const, clueId: "latch" };
  const answer = { ...selected, id: "ask", questionOutcome: { status: "answered" as const } };
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [answer] } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: "1" }],
    clarification: { seat: "ana", originalText, question: "¿A quién le preguntás?", readings: ["A la herbolaria", "Al sereno"],
      plannedSpans: [], optionIntents: [selected, { id: "option2", kind: "talk", actor: "ana", span: originalText,
        npcId: "guard", dialogueKind: "agenda" }] },
  });
  assert.deepEqual(plan.intents, [answer]);
  assert.deepEqual(plan.dispositions, []);
  assert.equal(attempts, 1);
});

test("a numeric clarification reply can repeat an independent action from the original input", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inspection = "Examino la puerta trabada.";
  const question = "Le pregunto qué está pasando.";
  const selected = { id: "ask", kind: "talk" as const, actor: "ana", span: question,
    npcId: "guard", dialogueKind: "agenda" as const };
  const observe = { kind: "observe" as const, actor: "ana", span: inspection };
  const intents = [selected, { ...observe, id: "look", featureId: "door" }];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, declarations: [observe] } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: `1. ${inspection}` }],
    clarification: { seat: "ana", originalText: `${question} ${inspection}`,
      question: "¿A quién le preguntás?", readings: ["Al sereno", "A la herbolaria"],
      plannedSpans: [inspection], optionIntents: [selected, { ...selected, id: "other", npcId: "herbalist" }] },
  });
  assert.deepEqual(plan.intents, intents);
  assert.deepEqual(plan.dispositions, []);
  assert.equal(attempts, 1);
});

test("a numbered clarification and a new social question to the same NPC both get answers", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const originalText = "¿Cómo te va hoy?";
  const followUp = "¿Cómo está tu familia?";
  const selected = { id: "option", kind: "talk" as const, actor: "ana", span: originalText,
    npcId: "guard", dialogueKind: "banter" as const };
  const intents = [
    { ...selected, id: "first", span: "1", questionOutcome: { status: "social", reply: "Me va bien, gracias." } },
    { ...selected, id: "second", span: followUp, questionOutcome: { status: "social", reply: "Prefiero no hablar de mi familia." } },
  ];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: `1. ${followUp}` }],
    clarification: { seat: "ana", originalText, question: "¿A quién le preguntás?", readings: ["Al sereno", "A la herbolaria"],
      plannedSpans: [], optionIntents: [selected, { ...selected, id: "other", npcId: "herbalist" }] },
  });
  assert.deepEqual(plan.intents, [{ ...intents[0], span: originalText }, intents[1]]);
  assert.deepEqual(plan.dispositions, []);
  assert.equal(attempts, 1);
});

const savedOptionCases: {
  name: string;
  action: Omit<TurnPlanIntent, "id" | "actor">;
  declarations?: { kind: "observe" | "guard"; actor: string; span: string }[];
  otherInput?: TurnPlan["inputs"][number];
  otherIntent?: TurnPlanIntent;
}[] = [
  { name: "an inspection", action: { kind: "observe", span: "Examino la puerta.", featureId: "door" },
    declarations: [{ kind: "observe", actor: "ana", span: "Examino la puerta." }] },
  { name: "a guard stance", action: { kind: "support", span: "Me quedo de guardia.", supportAction: "guard" },
    declarations: [{ kind: "guard", actor: "ana", span: "Me quedo de guardia." }] },
  { name: "a move with a gesture", action: { kind: "move_local", span: "Me acerco al sereno y levanto el escudo.",
    targetId: "guard", gestureSpan: "levanto el escudo" } },
  { name: "an independent feature interaction", action: { kind: "interact", span: "Enciendo el farol.", featureId: "lantern", transitionId: "light" },
    otherInput: { seat: "bea", text: "Enciendo el farol." },
    otherIntent: { id: "light", actor: "bea", kind: "interact", span: "Enciendo el farol.", featureId: "lantern", transitionId: "light" } },
];
for (const { name, action, declarations, otherInput, otherIntent } of savedOptionCases) {
  test(`a numbered clarification can resolve ${name} with the original span`, async (t) => {
    const { store, ctx } = setupStore(t);
    const events = store.read();
    const selected = { id: "selected", actor: "ana", ...action };
    const intents = otherIntent ? [selected, otherIntent] : [selected];
    const inputs = [{ seat: "ana", text: "1" }, ...(otherInput ? [otherInput] : [])];
    const plan = await planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, declarations } }] };
      },
    }, {
      runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events, inputs,
      clarification: { seat: "ana", originalText: action.span, question: "¿Qué querés hacer primero?",
        readings: ["La primera acción", "La segunda acción"], plannedSpans: [], optionIntents: [
          selected,
          { id: "other", actor: "ana", kind: "defend", span: action.span },
        ] },
    });
    assert.deepEqual(plan.intents, intents);
  });
}

test("an observation critique can revise a selected option without dropping the other seat's disposition", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const selected = { id: "search", kind: "observe" as const, actor: "ana", span: "Busco una entrada disimulada." };
  const other = "¿Por qué Ana se quedó acá?";
  const reason = "Ana te puede contar por qué se quedó.";
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      if (++attempts === 2) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /ni trae observationResult/u);
      }
      if (attempts === 3) {
        const repair = messages.at(-1);
        assert.ok(repair?.role === "user");
        assert.match(repair.text, /inputs\[1\] «¿Por qué Ana se quedó acá\?»/u);
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ ...selected, ...(attempts > 1 && { observationResult: "Ana no ve otra entrada desde el patio." }) }],
        declarations: [{ kind: "observe", actor: "ana", span: selected.span }],
        ...(attempts !== 2 && { dispositions: [{ input: 1, span: other, status: "held", reason }] }),
      } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: "1" }, { seat: "bea", text: other }],
    clarification: { seat: "ana", originalText: selected.span, question: "¿Qué buscás?",
      readings: ["Una entrada", "Un farol"], plannedSpans: [],
      optionIntents: [selected, { ...selected, id: "other", featureId: "lantern" }] },
  });
  assert.equal(attempts, 3);
  assert.deepEqual(plan.intents, [{ ...selected, observationResult: "Ana no ve otra entrada desde el patio." }]);
  assert.deepEqual(plan.dispositions, [{ seat: "bea", span: other, status: "held", reason }]);
});

test("the Brain sees the ordered stream and returns a beat decision with known message IDs", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [
    { id: "m1", seat: "ana", text: "Quiero entrar." },
    { id: "m2", seat: "bea", text: "En el próximo momento reviso el farol." },
    { id: "m3", seat: "ana", text: "Por esa puerta." },
  ];
  const options = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs };
  const wait = await planTurn({
    async generate(_system, messages) {
      assert.deepEqual(JSON.parse((messages[0] as { text: string }).text).inputs, inputs);
      return { calls: [{ id: "wait", name: "submit_turn_plan", args: { decision: "wait", intents: [] } }] };
    },
  }, { ...options, mustAdvance: false });
  assert.equal(wait.decision, "wait");
  assert.deepEqual(wait.intents, []);
  assert.equal(wait.consumedInputIds, undefined);

  let attempts = 0;
  const advance = await planTurn({
    async generate(_system, messages) {
      assert.equal(JSON.parse((messages[0] as { text: string }).text).mustAdvance, true);
      return { calls: [{ id: "advance", name: "submit_turn_plan", args: {
        decision: "advance", intents: [],
        consumedInputIds: ++attempts === 1 ? ["not-received"] : ["m1", "m3"],
        dispositions: attempts === 1 ? [] : [{ input: 0, span: inputs[0].text, status: "held",
          reason: "Para entrar, primero hace falta elegir cómo acercarse." }],
        clarification: { seat: "ana", question: "¿A qué te acercás?", options: [
          { label: "A la puerta", intent: { id: "door", actor: "ana", kind: "move_local", span: "Por esa puerta.", targetId: "door" } },
          { label: "Al farol", intent: { id: "lantern", actor: "ana", kind: "move_local", span: "Por esa puerta.", targetId: "lantern" } },
        ] },
      } }] };
    },
  }, { ...options, mustAdvance: true });
  assert.equal(attempts, 2);
  assert.equal(advance.decision, "advance");
  assert.deepEqual(advance.consumedInputIds, ["m1", "m3"]);
  assert.equal(pendingClarification(advance)?.originalText, "Quiero entrar.\nPor esa puerta.");
});

test("the Brain can advance with an empty selection only when it must advance", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [{ id: "m1", seat: "ana", text: "Uso Curar." }];
  const options = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs };
  let attempts = 0;
  const model: DmModel = {
    async generate() {
      attempts++;
      return { calls: [{ id: "advance", name: "submit_turn_plan", args: {
        decision: "advance", consumedInputIds: [], intents: [],
      } }] };
    },
  };
  const plan = await planTurn(model, { ...options, mustAdvance: true });
  assert.equal(attempts, 1);
  assert.equal(plan.decision, "advance");
  assert.deepEqual(plan.consumedInputIds, []);

  await assert.rejects(
    planTurn(model, { ...options, mustAdvance: false }),
    /Usá decision:"wait"/u,
  );
});

test("closed catalog enforces the exact kinds and Brain planner exposes only submit_turn_plan", async (t) => {
  assert.deepEqual([...TURN_PLAN_KINDS], [
    "attack", "skill", "item", "stunt", "improvise", "move_local", "observe", "travel",
    "check", "check_condition", "search_body", "talk", "callout", "handoff", "buy", "claim_reward", "help", "flee", "interact", "query", "scene_question", "defend", "pass_turn", "rest", "support", "stay",
  ]);
  assert.equal(turnPlanIntentSchema.safeParse({
    id: "i1", kind: "invent_spell", actor: "ana", span: "lanzo algo",
  }).success, false);

  const { store } = setupStore(t);
  const seenToolNames: string[][] = [];
  let calls = 0;
  const fakeModel: DmModel = {
    async generate(_system, _messages, tools): Promise<Reply> {
      seenToolNames.push(tools.map((tool) => tool.name));
      calls++;
      if (calls === 1) {
        // Invalid draft (bad kind) triggers one schema-validation retry.
        return {
          text: "",
          calls: [{ id: "tc1", name: "submit_turn_plan", args: { intents: [{ id: "i1", kind: "bogus", actor: "ana", span: "x" }] } }],
        };
      }
      return {
        text: "",
        calls: [{
          id: "tc2",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "i1", kind: "query", actor: "ana", span: "¿Cuántos PV tengo?", question: "¿Cuántos PV tengo?" },
              { id: "i2", kind: "check", actor: "ana", span: "Fuerzo la puerta", checkId: "force_door" },
            ],
          },
        }],
      };
    },
  };

  const events = store.read();
  const plan = await planTurn(fakeModel, {
    runId: "run_1",
    turn: 1,
    sessionId: "run_1",
    state: replay(events, d20Ruleset),
    events,
    inputs: [{ seat: "ana", text: "¿Cuántos PV tengo? Y fuerzo la puerta." }],
  });

  assert.equal(calls, 2);
  assert.deepEqual(seenToolNames, [["submit_turn_plan"], ["submit_turn_plan"]]);
  assert.equal(plan.intents.length, 2);
  assert.equal(plan.intents[0].kind, "query");
  assert.equal(plan.intents[1].kind, "check");
});

test("runtime 2 resolves an improvised rope throw and hiding without changing authored features", async (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.push({
    id: "walkway", name: "Pasarela", initialState: "loose", states: ["loose", "secured"],
    transitions: [{ id: "atar_cuerda", from: "loose", to: "secured", action: "Atar una cuerda a la pasarela" }],
  });
  const { store, ctx } = setupStore(t, 12, kit);
  const inputs = [
    { seat: "ana", text: "Ato la soga y se la tiro a Bea" },
    { seat: "bea", text: "Me escondo" },
  ];
  const events = store.read();
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [
          { id: "rope", kind: "improvise", actor: "ana", targetId: "bea", span: inputs[0].text,
            involves: [{ kind: "person", name: "Bea", id: "bea" }, { kind: "common_gear", name: "soga" }],
            improvisation: { id: "tirar_soga", name: "Atar y tirar la soga", target: "ally", roll: "check", stat: "AGI", difficulty: "media" } },
          { id: "hide", kind: "improvise", actor: "bea", span: inputs[1].text, involves: [],
            improvisation: { id: "esconderse", name: "Esconderse", target: "self", roll: "check", stat: "AGI", skill: "sigilo", difficulty: "media" } },
        ],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  const first = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.equal(first.pendingRoll?.playerId, "ana");
  const second = executeTurnPlan(plan, store, ctx, {
    manualRolls: true, existingResults: first.results,
    resumedRoll: { rollId: first.pendingRoll!.rollId, answer: { faces: [18] } },
  });
  assert.equal(second.pendingRoll?.playerId, "bea");
  const done = executeTurnPlan(plan, store, ctx, {
    manualRolls: true, existingResults: second.results,
    resumedRoll: { rollId: second.pendingRoll!.rollId, answer: { faces: [2] } },
  });
  assert.deepEqual(done.results.map(({ status, spentAction }) => [status, spentAction]), [["applied", true], ["applied", true]]);
  const finalEvents = store.read();
  const state = replay(finalEvents, "pinned");
  assert.equal(projectScene(state, ctx.sessionId)?.features.get("walkway")?.state, "loose");
  const outcome = buildSceneOutcome({ state, events: finalEvents, sessionId: ctx.sessionId, execution: done, delivered: [] });
  const facts = outcome.beats.map(({ fact }) => fact).join("\n");
  assert.match(facts, /Atar y tirar la soga.*Bea.*lo consigue/iu);
  assert.match(facts, /Esconderse.*no lo consigue/iu);
});

test("a failed improvised check costs the hero what the planner staked, and the narration must voice it", async (t) => {
  const { store, ctx } = setupStore(t);
  const inputs = [
    { seat: "ana", text: "Salto la cascada" },
    { seat: "bea", text: "Salto detrás de Ana" },
  ];
  const jump = { roll: "check", stat: "AGI", skill: "atletismo", difficulty: "media", target: "self" } as const;
  const fall = { cost: "resbala en las rocas mojadas y cae al agua helada", harm: "leve", condition: "derribado" } as const;
  const critiques: { kind: string; nudged: boolean }[] = [];
  let attempts = 0;
  const events = store.read();
  const plan = await planTurn({
    async generate() {
      const attempt = attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [
          { id: "ana_jump", kind: "improvise", actor: "ana", span: inputs[0].text, involves: [],
            improvisation: { id: "saltar_cascada", name: "Saltar la cascada", ...jump, ...(attempt > 0 && { onFailure: fall }) } },
          { id: "bea_jump", kind: "improvise", actor: "bea", span: inputs[1].text, involves: [],
            improvisation: { id: "saltar_cascada", name: "Saltar la cascada", ...jump, onFailure: fall } },
        ],
      } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs,
    onCritique: (critique) => critiques.push(critique) });
  assert.equal(attempts, 2);
  assert.deepEqual(critiques.map(({ kind, nudged }) => [kind, nudged]), [["costless_failure", true]]);

  const sheet = (id: string) => replay(store.read()).party.get(id)!.sheet as CharacterSheet;
  const before = { ana: sheet("ana").hp, bea: sheet("bea").hp };
  const typed = [["ana", 1], ["ana", 3], ["bea", 20]];
  let done = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  while (done.pendingRoll) {
    const [seat, face] = typed.shift()!;
    assert.equal(done.pendingRoll.playerId, seat);
    done = executeTurnPlan(plan, store, ctx, {
      manualRolls: true, existingResults: done.results,
      resumedRoll: { rollId: done.pendingRoll.rollId, answer: { faces: [face as number] } },
    });
  }
  assert.deepEqual(typed, [], "Ana types her own harm die after the 1");
  assert.deepEqual(done.results.map(({ status }) => status), ["applied", "applied"]);
  const ana = sheet("ana");
  assert.equal(ana.hp, before.ana - 3);
  assert.ok(ana.conditions.some(({ kind }) => kind === "derribado"));
  assert.equal(sheet("bea").hp, before.bea, "a success costs nothing");

  const finalEvents = store.read();
  const outcome = buildSceneOutcome({ state: replay(finalEvents, "pinned"), events: finalEvents, sessionId: ctx.sessionId, execution: done, delivered: [] });
  const fell = outcome.beats.find(({ fact }) => /Ana intenta saltar la cascada/u.test(fact));
  assert.equal(fell?.requiredText, fall.cost);
  assert.match(fell!.fact, new RegExp(`pero falla: ${fall.cost}; 3 de daño a Ana, Ana queda derribado`, "u"));
  assert.doesNotMatch(fell!.fact, /no lo consigue/u);
  assert.match(outcome.beats.map(({ fact }) => fact).join("\n"), /Bea intenta saltar la cascada y lo consigue/u);
});

test("a feature action prefix does not override a literal rope throw, but securing the walkway still uses the transition", async (t) => {
  const kit = sluiceKit();
  kit.kit.npcs.find(({ id }) => id === "guard")!.name = "Lucho";
  kit.kit.topologies[0].scenes[0].features.push({
    id: "walkway", name: "Pasarela", initialState: "loose", states: ["loose", "secured"],
    transitions: [{ id: "atar_cuerda", from: "loose", to: "secured", action: "Atar la soga" }],
  }, {
    id: "service_gate", name: "Compuerta de servicio", initialState: "closed", states: ["closed", "open"],
    transitions: [{ id: "calzar_pasador", from: "closed", to: "open", action: "Calzar el pasador de bronce de la compuerta" }],
  });
  const { store, ctx } = setupStore(t, 12, kit);
  const draft = (turn: number, text: string, intent: Omit<TurnPlanIntent, "id" | "actor" | "span">) => {
    const events = store.read();
    return planTurn({
      async generate() {
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          intents: [{ id: "rope", actor: "ana", span: text, ...intent }],
        } }] };
      },
    }, { runId: ctx.sessionId, turn, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }] });
  };
  const involves: TurnPlanIntent["involves"] = [{ kind: "person", name: "Lucho", id: "guard" }, { kind: "common_gear", name: "soga" }];
  const improvisation = { kind: "improvise", targetId: "guard", involves, improvisation: {
    id: "tirar_soga", name: "Atar la soga y tirársela a Lucho", target: "any", roll: "check", stat: "AGI", difficulty: "media",
  } } as const;
  for (const [text, name, involves] of [
    ["Calzo el pasador de bronce de mi ballesta", "Calzar el pasador de la ballesta", []],
    ["Ato la soga y me descuelgo", "Atar la soga y descolgarse", [{ kind: "common_gear", name: "soga" }]],
  ] as const) {
    const plan = await draft(1, text, { kind: "improvise", involves: [...involves], improvisation: {
      id: "maniobra", name, target: "self", roll: "check", stat: "AGI", difficulty: "media",
    } });
    assert.equal(plan.intents[0].kind, "improvise", text);
  }
  const throwPlan = await draft(1, "Ato la soga y se la tiro a Lucho", improvisation);
  assert.equal(executeTurnPlan(throwPlan, store, ctx, { manualRolls: false }).results[0].status, "applied");
  const walkway = () => projectScene(replay(store.read(), "pinned"), ctx.sessionId)?.features.get("walkway")?.state;
  assert.equal(walkway(), "loose");
  await assert.rejects(draft(2, "Ato la soga", improvisation), /ana declaró.*atar_cuerda/u);
  const securePlan = await draft(2, "aseguro una soga en la pasarela", {
    kind: "interact", featureId: "walkway", transitionId: "atar_cuerda",
  });
  assert.equal(executeTurnPlan(securePlan, store, ctx).results[0].status, "applied");
  assert.equal(walkway(), "secured");
});

test("a search for someone not in the scene is a real check whose success finds what is there", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [{ id: "ana-1", seat: "ana", text: "Busco a la Reina Druida" }];
  const improvisation = { id: "buscar_reina", name: "Buscar a la Reina Druida", target: "self", roll: "check", stat: "INT",
    skill: "investigar", difficulty: "media" } as const;
  const search = { id: "queen", kind: "improvise", actor: "ana", span: inputs[0].text, improvisation };
  const finding = "La silueta coronada entre los árboles del patio es una rama torcida.";
  const drafts = [
    [search],
    [{ ...search, involves: [{ kind: "sought_person", name: "Reina Druida" }] }],
    [{ ...search, involves: [{ kind: "sought_person", name: "Reina Druida" }], improvisation: { ...improvisation, finding } }],
  ];
  const repairs: string[] = [];
  const critiques: PlanCritique[] = [];
  let attempt = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      const repair = messages.at(-1);
      if (attempt > 0 && repair?.role === "user") repairs.push(repair.text);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["ana-1"], intents: drafts[attempt++] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs,
    onCritique: (critique) => critiques.push(critique) });
  assert.equal(attempt, 3);
  assert.match(repairs[0], /listá en involves/u);
  assert.deepEqual(critiques.map(({ kind }) => kind), ["empty_information_check"]);
  assert.equal(plan.intents[0].kind, "improvise");

  let done = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.equal(done.pendingRoll?.playerId, "ana");
  done = executeTurnPlan(plan, store, ctx, { manualRolls: true, existingResults: done.results,
    resumedRoll: { rollId: done.pendingRoll!.rollId, answer: { faces: [20] } } });
  const after = store.read();
  const outcome = buildSceneOutcome({ state: replay(after, "pinned"), events: after, sessionId: ctx.sessionId, execution: done, delivered: [] });
  const facts = outcome.beats.map(({ fact }) => fact);
  assert.ok(facts.includes("Ana intenta buscar a la Reina Druida."), "a success on a false premise never says she found her");
  assert.equal(outcome.beats.find(({ requiredText }) => requiredText === finding)?.fact, finding);
});

test("an improvisation cannot call or affect someone who is not in the scene", async (t) => {
  const { ctx, store } = setupStore(t);
  const events = store.read();
  const inputs = [{ id: "ana-1", seat: "ana", text: "Llamo a la Reina Druida" }];
  const call = { id: "queen", kind: "improvise", actor: "ana", span: inputs[0].text,
    involves: [{ kind: "person", name: "Reina Druida" }],
    improvisation: { id: "llamar_reina", name: "Llamar a la Reina Druida", target: "self", roll: "none" } };
  const question = { id: "queen", kind: "scene_question", actor: "ana", span: inputs[0].text,
    questionOutcome: { status: "unknown", reason: "En el patio no hay nadie que responda a ese título." } };
  const repairs: string[] = [];
  const plan = await planTurn({
    async generate(_system, messages) {
      const repair = messages.at(-1);
      if (messages.length > 1 && repair?.role === "user") repairs.push(repair.text);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["ana-1"], intents: [repairs.length ? question : call] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(repairs.length, 1);
  assert.match(repairs[0], /«Reina Druida» no está en la escena/u);
  assert.deepEqual(plan.intents.map(({ kind }) => kind), ["scene_question"]);

  const draft = (involves: unknown[]) => planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ ...call, span: "Busco la trampilla con Lucho", involves,
        improvisation: { id: "buscar_trampilla", name: "Buscar la trampilla", target: "self", roll: "check", stat: "INT",
          skill: "investigar", difficulty: "media", finding: "Hay una argolla bajo la paja." } }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "ana", text: "Busco la trampilla con Lucho" }] });
  await assert.rejects(draft([{ kind: "person", name: "Lucho" }]), /«Lucho» no está en la escena/u,
    "a search may not lean on an absent helper");
  await assert.rejects(draft([{ kind: "sought_person", name: "Lucho" }, { kind: "person", name: "Lucho" }]),
    /«Lucho» no está en la escena/u);
  await assert.rejects(planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ ...call, involves: [{ kind: "sought_person", name: "Reina Druida" }] }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs }),
  /Solo una prueba de Percibir o Investigar busca a «Reina Druida»/u);
});

test("improvised item use is checked against the actor's inventory", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const text = "Le muestro mi objeto al sereno";
  const draft = (item: { kind: "carried_item"; name: string; id?: string }) => planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ id: "show", kind: "improvise", actor: "ana", span: text,
        targetId: "guard", involves: [{ kind: "person", name: "sereno", id: "guard" }, item],
        improvisation: { id: "mostrar", name: `Mostrar ${item.name}`, target: "any", roll: "none" } }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text }] });
  const plan = await draft({ kind: "carried_item", name: "la poción de vida", id: "pocion_vida" });
  assert.equal(plan.intents[0].kind, "improvise");
  for (const item of [
    { kind: "carried_item", name: "la poción de maná", id: "pocion_mana" },
    { kind: "carried_item", name: "el silbato arcano" },
    { kind: "carried_item", name: "el silbato arcano", id: "silbato_arcano" },
  ] as const) {
    await assert.rejects(draft(item), new RegExp(`Ana no tiene «${item.name}» entre sus cosas`, "u"), item.name);
  }
  const plan2 = (intents: unknown[], span = text) => planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "ana", text: span }] });
  const showLatch = { id: "show", kind: "improvise", actor: "ana", span: "se lo muestro al sereno", targetId: "guard",
    involves: [{ kind: "person", name: "sereno", id: "guard" }, { kind: "carried_item", name: "el papel del pestillo", id: "latch" }],
    improvisation: { id: "mostrar", name: "Mostrar el papel del pestillo", target: "any", roll: "none" } };
  const pickup = "Ilse, pasame el papel del pestillo y se lo muestro al sereno";
  await assert.rejects(plan2([showLatch], pickup), /Ana no tiene «el papel del pestillo» entre sus cosas/u);
  const handed = await plan2([{ id: "hand", kind: "handoff", actor: "ana", span: "Ilse, pasame el papel del pestillo",
    clueId: "latch", fromId: "herbalist", targetId: "ana" }, showLatch], pickup);
  assert.deepEqual(handed.intents.map(({ kind }) => kind), ["handoff", "improvise"]);
  const whistle = "Toco el silbato; si no puedo, me escondo";
  await assert.rejects(plan2([
    { id: "call", kind: "improvise", actor: "ana", span: "Toco el silbato", involves: [{ kind: "carried_item", name: "el silbato" }],
      improvisation: { id: "silbar", name: "Tocar el silbato", target: "self", roll: "none" } },
    { id: "hide", kind: "improvise", actor: "ana", span: "me escondo", involves: [], fallbackFor: { intentId: "call" },
      improvisation: { id: "esconderse", name: "Esconderse", target: "self", roll: "check", stat: "AGI", difficulty: "media" } },
  ], whistle), /«me escondo» va como acción independiente, sin fallbackFor/u);
});

test("a mistaken fact is corrected in the fiction, never retracted on air", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [{ id: "bea-1", seat: "bea", text: "¿Dónde está la Reina Druida?" }];
  const reasons = [
    "La narración dio por hecho que Ana la encontró, pero fue un error: no está en el patio.",
    "No hay ninguna Reina Druida a la vista en el patio.",
  ];
  const repairs: string[] = [];
  const plan = await planTurn({
    async generate(_system, messages) {
      const repair = messages.at(-1);
      if (messages.length > 1 && repair?.role === "user") repairs.push(repair.text);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["bea-1"], intents: [{
        id: "where", kind: "scene_question", actor: "bea", span: inputs[0].text,
        questionOutcome: { status: "unknown", reason: reasons[Math.min(repairs.length, 1)] } }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  assert.equal(repairs.length, 1);
  assert.match(repairs[0], /No te retractes ni pidas disculpas/u);
  assert.equal(plan.intents[0].questionOutcome?.status === "unknown" && plan.intents[0].questionOutcome.reason, reasons[1]);
  const execution = executeTurnPlan(plan, store, ctx);
  const after = store.read();
  const outcome = buildSceneOutcome({ state: replay(after, "pinned"), events: after, sessionId: ctx.sessionId, execution, delivered: [] });
  const draft = (text: (fact: string) => string) => ({ ambience: null, callback: null, invitation: outcome.invitation?.question ?? null,
    segments: outcome.beats.map((beat) => ({ kind: "narration" as const, text: text(beat.questionOutcome?.text ?? beat.confirmedResult ?? beat.fact) })) });
  assert.doesNotMatch(checkNarration(outcome, draft((fact) => fact)).join("\n"), /No te retractes/u);
  assert.match(checkNarration(outcome, draft((fact) => `Me equivoqué antes. ${fact}`)).join("\n"), /No te retractes/u);
});

test("effect-free exploration improvisations can act on authored and unauthored scenery", (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: events.at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Golpeo la puerta. Luego palmeo la pared." }],
    intents: [
      { id: "knock", actor: "ana", kind: "improvise", span: "Golpeo la puerta", targetId: "door",
        improvisation: { id: "knock_door", name: "Golpear suavemente la puerta", target: "any", roll: "none" } },
      { id: "pat", actor: "ana", kind: "improvise", span: "palmeo la pared",
        improvisation: { id: "pat_wall", name: "Palmear la pared", target: "any", roll: "none" } },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status, spentAction }) => [status, spentAction]), [["applied", false], ["applied", false]]);
  const final = store.read();
  const state = replay(final, d20Ruleset);
  assert.equal(projectScene(state, ctx.sessionId)?.features.get("door")?.state,
    projectScene(replay(events, d20Ruleset), ctx.sessionId)?.features.get("door")?.state);
  const facts = buildSceneOutcome({ state, events: final, sessionId: ctx.sessionId, execution, delivered: [] }).beats
    .map(({ fact }) => fact).join("\n");
  assert.match(facts, /Golpear suavemente la puerta/iu);
  assert.match(facts, /Palmear la pared/iu);
});

test("an improvised action without stakes can address a present NPC without rolling or opening combat", (t) => {
  const { store, ctx } = setupStore(t);
  const span = "Le tiro la soga al sereno";
  const plan: TurnPlan = {
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: span }],
    intents: [{
      id: "rope", kind: "improvise", actor: "ana", span, targetId: "guard",
      improvisation: { id: "tirar_soga", name: "Tirar la soga", target: "any", roll: "none" },
    }],
  };
  const done = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.equal(done.results[0].status, "applied");
  assert.equal(done.pendingRoll, undefined);
  const events = store.read();
  const state = replay(events, "pinned");
  assert.equal(state.nextDrawIndex, 0);
  assert.equal(state.sessions.get(ctx.sessionId)?.combat, undefined);
  const outcome = buildSceneOutcome({ state, events, sessionId: ctx.sessionId, execution: done, delivered: [] });
  const facts = outcome.beats.map(({ fact }) => fact).join("\n");
  assert.match(facts, /Tirar la soga.*Centinela.*lo consigue/i);
  assert.doesNotMatch(facts, /\bSereno\b/i);
});

test("showing a potion requires stock but does not consume it; spending it does", (t) => {
  const { store, ctx } = setupStore(t);
  const run = (turn: number, span: string, improvisation: TurnPlanIntent["improvisation"]) => executeTurnPlan({
    runId: ctx.sessionId, turn, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: span }],
    intents: [{ id: "potion", kind: "improvise", actor: "ana", span, improvisation,
      ...(improvisation?.target === "any" && { targetId: "guard" }) }],
  }, store, ctx).results[0];
  const stock = () => (replay(store.read(), "pinned").party.get("ana")!.sheet as CharacterSheet).inventory.consumables.pocion_vida;
  const show = { id: "mostrar_pocion", name: "Mostrar la poción de vida", target: "any", roll: "none" } as const;
  assert.equal(run(1, "Le muestro la poción de vida al sereno", show).status, "applied");
  assert.equal(stock(), 1);
  assert.equal(run(2, "Uso la poción de vida como pisapapeles", {
    ...show, id: "pisapapeles", name: "Usar la poción de vida como pisapapeles", target: "self",
  }).status, "applied");
  assert.equal(stock(), 1);
  assert.equal(run(3, "Vierto la poción de vida en el suelo", {
    ...show, id: "verter_pocion", name: "Verter la poción de vida", target: "self", consumedItemIds: ["pocion_vida"],
  }).status, "applied");
  assert.equal(stock(), 0);
  assert.equal(run(4, "Le muestro la poción de vida al sereno", show).status, "rejected");
});

test("an improvisation deducts both potions when both are listed as consumed", (t) => {
  const { store, ctx } = setupStore(t);
  const hero = makeSheet("ana", "Ana");
  hero.inventory.consumables.pocion_mana = 1;
  store.record({ type: "set_sheet", playerId: "ana", sheet: hero }, ctx);
  const span = "Verter ambas pociones";
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: span }],
    intents: [{ id: "discard", kind: "improvise", actor: "ana", span,
      improvisation: { id: "verter", name: span, target: "self", roll: "none",
        consumedItemIds: ["pocion_vida", "pocion_mana"] } }],
  }, store, ctx);
  assert.equal(execution.results[0].status, "applied");
  const sheet = replay(store.read(), "pinned").party.get("ana")!.sheet as CharacterSheet;
  assert.deepEqual(sheet.inventory.consumables, { pocion_vida: 0, pocion_mana: 0 });
});

test("exploration cover, guard, watch and listen each get a result without inventing a check", (t) => {
  const { store, ctx } = setupStore(t);
  const cases = [
    ["cover", "Me quedo cubriéndolos con el mandoble listo", /cubr/],
    ["guard", "Me quedo de guardia en la reja", /guardia/],
    ["watch", "Vigilo el sendero", /vigila/],
    ["listen", "Escucho si alguien se acerca", /escucha/],
  ] as const;
  for (const [i, [supportAction, span, expected]] of cases.entries()) {
    const intent = turnPlanIntentSchema.parse({ id: "support", actor: "ana", kind: "support", supportAction, span });
    const execution = executeTurnPlan({
      runId: ctx.sessionId, turn: i + 1, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: "ana", text: span }], intents: [intent],
    }, store, ctx);
    assert.equal(execution.results[0].status, "applied");
    const state = replay(store.read(), d20Ruleset);
    const outcome = buildSceneOutcome({ events: store.read(), state, sessionId: ctx.sessionId, execution, delivered: [] });
    assert.match(outcome.beats.map(({ fact }) => fact).join(" "), expected);
  }
  assert.equal(store.read().some(({ type }) => type === "rule_resolved" || type === "roll_requested"), false);
});

test("two helpers both participate in one authored check and both appear in the roll feed", (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "set_sheet", playerId: "cora", sheet: makeSheet("cora", "Cora") }, ctx);
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: ["ana", "bea", "cora"].map((seat) => ({ seat, text: "Trabajamos en la puerta" })),
    intents: [
      ...["bea", "cora"].map((actor): TurnPlanIntent => ({
        id: actor, actor, kind: "help", span: "Sostengo la hoja", checkId: "force_door", helpedPlayerId: "ana",
      })),
      { id: "force", kind: "check", actor: "ana", span: "Fuerzo la puerta", checkId: "force_door" },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied", "applied"]);
  const events = store.read();
  const checks = events.filter((event) => event.type === "rule_resolved");
  assert.equal(checks.length, 1);
  assert.deepEqual((checks[0].payload.outcome as { participants: string[] }).participants, ["ana", "bea", "cora"]);
  const lines = tableRollResults(events, 0, ctx.sessionId, d20Canon(replay(events, d20Ruleset), events, ctx.sessionId));
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, /2d20.*ayuda de Bea y Cora/);
});

test("the planner can retain an authored check after an approach declared in the same turn", async (t) => {
  const kit = sluiceKit();
  const yard = kit.kit.topologies[0].scenes[0];
  yard.features[0].zone = "cuerpo_a_cuerpo";
  yard.checks![0].requiresReach = true;
  const { store, ctx } = setupStore(t, 12, kit);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const inputs = [{ seat: "ana", text: "Me acerco a la puerta y la fuerzo." }];
  const check = buildPlanContext(state, events, ctx.sessionId, inputs).scene?.checks[0];
  assert.deepEqual(check?.unavailableFor, []);
  assert.deepEqual(check?.outOfReachFor, ["ana", "bea"]);
  const intents: TurnPlanIntent[] = [
    { id: "move", actor: "ana", kind: "move_local", targetId: "door", span: "Me acerco a la puerta" },
    { id: "force", actor: "ana", kind: "check", checkId: "force_door", dependsOn: ["move"], span: "la fuerzo" },
  ];
  const plan = await planTurn({
    async generate() {
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events, inputs });
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "awaiting_roll"]);
});

test("executor enforces movement + primary action budget, read-only queries, and typed rejections", (t) => {
  const { store, ctx } = setupStore(t);
  const beforeSeq = store.read().at(-1)!.seq;

  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: beforeSeq,
    inputs: [{ seat: "ana", text: "¿PV? Me acerco, enciendo el farol y fuerzo la puerta." }],
    intents: [
      { id: "q1", kind: "query", actor: "ana", span: "¿Cuántos PV tengo?", question: "¿Cuántos PV tengo?" },
      { id: "m1", kind: "move_local", actor: "ana", span: "Me acerco", zone: "cuerpo_a_cuerpo" },
      { id: "m2", kind: "move_local", actor: "ana", span: "Me alejo", zone: "lejos" },
      { id: "unauth", kind: "rest", actor: "bea", span: "Bea descansa sin enviar turno", restKind: "corto" },
      { id: "a1", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      { id: "a2", kind: "check", actor: "ana", span: "Fuerzo la puerta", checkId: "force_door" },
    ],
  };

  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results.length, 6);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].eventSeqs.length, 0);
  assert.match(execution.results[0].queryAnswer ?? "", /10 de 10 puntos de vida/);

  assert.equal(execution.results[1].status, "applied");
  assert.equal(execution.results[2].status, "rejected");
  assert.equal(execution.results[2].rejection?.code, "movement_budget_exhausted");
  assert.ok((execution.results[2].rejection?.alternatives.length ?? 0) > 0);

  // Seat authorization: non-submitting seat cannot act or spend resources
  assert.equal(execution.results[3].status, "rejected");
  assert.equal(execution.results[3].rejection?.code, "invalid_actor");

  assert.equal(execution.results[4].status, "applied");
  assert.equal(execution.results[5].status, "rejected");
  assert.equal(execution.results[5].rejection?.code, "action_budget_exhausted");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.features.get("lantern")?.state, "lit");

  // Rest action uses restKind (never overwrites proposal kind)
  const restPlan: TurnPlan = {
    runId: "run_1",
    turn: 2,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Tomo un descanso corto." }],
    intents: [{ id: "r1", kind: "rest", actor: "ana", span: "Descanso corto", restKind: "corto" }],
  };
  const restExec = executeTurnPlan(restPlan, store, ctx, { manualRolls: false });
  assert.equal(restExec.results[0].status, "applied");
});

test("a four-seat departure resolves other declarations first without asking them to travel", (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Cai") }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "dia", sheet: makeSheet("dia", "Dia") }, { ...ctx, actor: "setup" });
  const state = () => replay(store.read(), d20Ruleset);
  const travels = () => store.read().filter((event) => event.type === "scene_traveled");
  const proposal: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Voy hacia la sala" }, { seat: "bea", text: "Enciendo el farol" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Voy hacia la sala", routeId: "enter_travel" },
      { id: "a1", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
    ],
  };
  const held = executeTurnPlan(proposal, store, ctx, { manualRolls: false });
  assert.deepEqual(held.results.map(({ intentId, status }) => [intentId, status]), [["a1", "applied"], ["t1", "applied"]]);
  assert.equal(held.results[1].spentAction, false);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  assert.equal(travels().length, 1);
  assert.deepEqual(travels()[0].payload.actorIds, ["ana", "bea", "cai", "dia"]);

  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: held, delivered: [] });
  assert.deepEqual(outcome.beats.map(({ kind, fact }) => [kind, fact]), [
    ["event", "Bea consigue encender el farol."],
    ["event", "El grupo llega a Sala de cadenas."],
  ]);
  assert.notEqual(outcome.invitation?.question, "¿Van con Ana hacia Sala de cadenas?");

  const seq = store.read().at(-1)!.seq;
  const resumed = executeTurnPlan(proposal, store, ctx, { manualRolls: false, existingResults: held.results });
  assert.deepEqual(resumed.results, held.results, "re-running the committed plan changes nothing");
  assert.deepEqual(replay(store.read(), d20Ruleset), state(), "replay is identical");
  assert.equal(store.read().at(-1)!.seq, seq);

});

test("an inspection beside the party cannot be spent on guard duty", async (t) => {
  const { store, ctx } = setupStore(t);
  const text = "Me quedo junto al grupo y examino las raíces negras, tratando de ver de dónde viene la tensión.";
  const span = "examino las raíces negras, tratando de ver de dónde viene la tensión";
  const observation = { id: "look", kind: "observe", actor: "ana", span, observationResult: "Ana examina las raíces negras sin ver movimiento nuevo." };
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: {
        declarations: [{ actor: "ana", span, kind: "observe" }],
        intents: attempts++ === 0 ? [{ id: "guard", actor: "ana", span: text, kind: "support", supportAction: "guard" }] : [observation],
        dispositions: [{ input: 0, span: "Me quedo junto al grupo y", status: "acknowledged", reason: "Ana no se separa del grupo." }],
      } }] };
    },
  }, { runId: "run_1", turn: 1, sessionId: ctx.sessionId,
    state: store.project(), events: store.read(), inputs: [{ seat: "ana", text }] });
  assert.equal(attempts, 2);
  assert.deepEqual(plan.intents, [observation]);
  const { results } = executeTurnPlan(plan, store, ctx);
  assert.equal(results[0].status, "applied");
  assert.equal(results[0].spentAction, false);
  assert.doesNotMatch(results[0].summary ?? "", /guardia|se acerca/u);
});

test("a pinned demo save without observation metadata still accepts its authored inspection", async (t) => {
  const kit = loadDemoKitCampaign();
  for (const topology of kit.kit.topologies) for (const scene of topology.scenes) {
    for (const check of scene.checks ?? []) delete check.observation;
    for (const feature of scene.features) for (const transition of feature.transitions ?? []) delete transition.observation;
  }
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(kit, 7, ctx, { topologyId: "compuerta_seca" });
  store.record({ type: "enter_scene", sceneId: "crossroads", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "lyra", sheet: makeSheet("lyra", "Lyra") }, ctx);
  store.record({ type: "travel", sceneId: "crossroads", routeId: "bajar_al_umbral", actorIds: ["lyra"], cause: { sourceId: "lyra" } }, ctx);
  const events = store.read();
  assert.deepEqual(restoreKitCampaign(events), kit);
  const span = "Examino el suelo desde donde estoy.";
  const inspection = { id: "look", kind: "check", actor: "lyra", span, checkId: "buscar_baldosa" };
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        declarations: [{ actor: "lyra", span, kind: "observe" }], intents: [inspection],
      } }] };
    },
  }, { runId: "run_1", turn: 1, sessionId: ctx.sessionId,
    state: replay(events, "pinned"), events, inputs: [{ seat: "lyra", text: span }] });
  assert.deepEqual(plan.intents, [inspection]);
});

test("a natural 20 inspecting the Vault threshold reveals the pin without wedging it", (t) => {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(loadDemoKitCampaign(), 7, ctx, { topologyId: "compuerta_seca" });
  store.record({ type: "enter_scene", sceneId: "crossroads", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "lyra", sheet: makeSheet("lyra", "Lyra") }, ctx);
  store.record({ type: "travel", sceneId: "crossroads", routeId: "bajar_al_umbral", actorIds: ["lyra"], cause: { sourceId: "lyra" } }, ctx);
  const span = "Examino el suelo desde donde estoy para ver si hay un camino seguro hasta alguna piedra.";
  const plan: TurnPlan = {
    runId: "run_1", turn: 1, sequence: store.project().seq, inputs: [{ seat: "lyra", text: span }],
    intents: [{ id: "look", kind: "check", actor: "lyra", span, checkId: "buscar_baldosa" }],
  };
  const pending = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [20] } } });
  const state = store.project();
  assert.equal(projectScene(state, ctx.sessionId)?.features.get("baldosa_umbral")?.state, "encontrada");
  const outcome = buildSceneOutcome({ events: store.read(), state, sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(!outcome.beats.some(({ fact }) => /Ahora pueden|Para seguir/u.test(fact)));
  assert.ok(!outcome.beats.some(({ featureResult }) => /Calzar/u.test(featureResult?.action ?? "")));
});

test("heroes who all say they go travel once together, after the in-place action declared before it", (t) => {
  const { store, ctx } = setupStore(t);
  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "bea", text: "Voy con Ana" }, { seat: "ana", text: "Enciendo el farol y entramos" }],
    intents: [
      { id: "t2", kind: "travel", actor: "bea", span: "Voy con Ana", destinationId: "inside" },
      { id: "a1", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      { id: "t1", kind: "travel", actor: "ana", span: "entramos", routeId: "enter_travel" },
    ],
  };
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, status }) => [intentId, status]), [["a1", "applied"], ["t2", "applied"], ["t1", "applied"]]);
  const [lit] = execution.results;
  const traveled = store.read().filter((event) => event.type === "scene_traveled");
  assert.equal(traveled.length, 1);
  assert.deepEqual(execution.results[1].eventSeqs, [traveled[0].seq]);
  assert.deepEqual(execution.results[2].eventSeqs, [traveled[0].seq]);
  assert.ok(lit.eventSeqs[0] < traveled[0].seq, "the farol is lit before the party leaves");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");

  const outcome = buildSceneOutcome({
    events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
  });
  assert.deepEqual(outcome.beats.map(({ fact }) => fact), [
    "Ana consigue encender el farol.",
    "El grupo llega a Sala de cadenas.",
  ]);
});

test("a hero who steps up beside an ally and then leads the way travels in the same turn", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Me pongo junto a Bea. ¡Entremos a la sala!" }],
    intents: [
      { id: "m1", kind: "move_local", actor: "ana", span: "Me pongo junto a Bea", targetId: "bea", moveAction: "step" },
      { id: "t1", kind: "travel", actor: "ana", span: "¡Entremos a la sala!", routeId: "enter_travel", dependsOn: ["m1"] },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, status, eventSeqs }) => [intentId, status, eventSeqs.length > 0]),
    [["m1", "applied", false], ["t1", "applied", true]]);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");
});

test("a shared departure waiting on a help that records no event leaves once the help is given", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Cubro a Bea y cuando termine volvemos juntas a la sala" }],
    intents: [
      { id: "help", kind: "support", actor: "ana", span: "Cubro a Bea", supportAction: "cover", targetId: "bea" },
      { id: "t1", kind: "travel", actor: "ana", span: "volvemos juntas a la sala", routeId: "enter_travel", sharedDeparture: true,
        dependsOn: ["help"], departureCondition: [{ kind: "act_completed", intentId: "help" }] },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, status, eventSeqs }) => [intentId, status, eventSeqs.length > 0]),
    [["help", "applied", false], ["t1", "applied", true]]);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");
});

test("a hero who says something in passing to a shopkeeper and then heads out travels in the same turn", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Avisame si aparece la llave. Vamos a la sala a leer el cartel." }],
    intents: [
      { id: "aside", kind: "talk", actor: "ana", span: "Avisame si aparece la llave", npcId: "guard", dialogueKind: "banter" },
      { id: "t1", kind: "travel", actor: "ana", span: "Vamos a la sala", routeId: "enter_travel", dependsOn: ["aside"] },
      { id: "read", kind: "observe", actor: "ana", span: "a leer el cartel", dependsOn: ["t1"],
        observationResult: "El cartel pide ayuda en el canal." },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, status }) => [intentId, status]),
    [["aside", "applied"], ["t1", "applied"], ["read", "applied"]]);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");
});

test("a new trip is not held on last turn's trip that waited on a remark recording no event", (t) => {
  const { store, ctx } = setupStore(t);
  const aside: TurnPlanIntent = { id: "aside", kind: "talk", actor: "ana", span: "Avisame si aparece la llave",
    npcId: "guard", dialogueKind: "banter" };
  const pending: DeparturePlan = {
    plan: {
      runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: "ana", text: "Avisame si aparece la llave y vamos a la sala." }],
      intents: [aside, { id: "t1", kind: "travel", actor: "ana", span: "vamos a la sala", routeId: "enter_travel", dependsOn: ["aside"] }],
    },
    results: [
      { intentId: "aside", kind: "talk", actor: "ana", status: "applied", eventSeqs: [], spentAction: false },
      { intentId: "t1", kind: "travel", actor: "ana", status: "rejected", eventSeqs: [], spentAction: false,
        rejection: { code: "dependency_not_met", message: "El paso previo no se concretó.", alternatives: [] } },
    ],
  };
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 2,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Voy a la sala." }],
    intents: [{ id: "t2", kind: "travel", actor: "ana", span: "Voy a la sala.", routeId: "enter_travel" }],
  }, store, ctx, { manualRolls: false, pendingDepartures: [pending] });
  assert.equal(execution.results[0].status, "applied");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");
});

test("a refusal repeated without a new event still holds the trip that waits on it", (t) => {
  const { store, ctx } = setupStore(t);
  const ask: TurnPlanIntent = { id: "ask", kind: "talk", actor: "ana", span: "Abrí la brecha", npcId: "guard",
    dialogueKind: "refusal_boundary" };
  const first = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Abrí la brecha" }], intents: [ask],
  }, store, ctx, { manualRolls: false });
  const refusal = first.results[0].eventSeqs[0];
  assert.ok(refusal);
  const pending: DeparturePlan = {
    plan: {
      runId: "run_1", turn: 2, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: "ana", text: "Abrí la brecha y entramos" }],
      intents: [ask, { id: "t1", kind: "travel", actor: "ana", span: "entramos", routeId: "enter_travel", dependsOn: ["ask"] }],
    },
    results: [
      { intentId: "ask", kind: "talk", actor: "ana", status: "applied", eventSeqs: [], spentAction: false, repeatOf: refusal },
      { intentId: "t1", kind: "travel", actor: "ana", status: "rejected", eventSeqs: [], spentAction: false,
        rejection: { code: "dependency_not_met", message: "El paso previo no se concretó.", alternatives: [] } },
    ],
  };
  const execution = executeTurnPlan({
    runId: "run_1", turn: 3, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Entro." }],
    intents: [{ id: "t2", kind: "travel", actor: "ana", span: "Entro.", routeId: "enter_travel" }],
  }, store, ctx, { manualRolls: false, pendingDepartures: [pending] });
  assert.equal(execution.results[0].rejection?.code, "dependency_not_met");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "yard");
});

test("a party held back by an unmet prior step is not told it waits for an agreement", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Le pido al Sereno que abra la brecha y entramos" }],
    intents: [
      { id: "ask", kind: "talk", actor: "ana", span: "Le pido al Sereno que abra la brecha", npcId: "guard",
        dialogueKind: "refusal_boundary" },
      { id: "t1", kind: "travel", actor: "ana", span: "entramos", routeId: "enter_travel", dependsOn: ["ask"] },
    ],
  }, store, ctx, { manualRolls: false });
  const travel = execution.results.find(({ intentId }) => intentId === "t1");
  assert.equal(travel?.rejection?.code, "dependency_not_met");
  assert.doesNotMatch(travel?.rejection?.obstacle ?? "", /acordad/u);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "yard");
});

test("a companion whose own first step fails does not count as going, and a hero's fallback for a closed route keeps its place", (t) => {
  const { store, ctx } = setupStore(t);
  const state = () => replay(store.read(), d20Ruleset);
  const companion = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Voy a la sala" }, { seat: "bea", text: "Empujo la puerta y la sigo" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Voy a la sala", routeId: "enter_travel" },
      { id: "o1", kind: "interact", actor: "bea", span: "Empujo la puerta", featureId: "door", transitionId: "open" },
      { id: "t2", kind: "travel", actor: "bea", span: "la sigo", routeId: "enter_travel", dependsOn: ["o1"] },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(companion.results.map(({ intentId, status, rejection }) => [intentId, status, rejection?.code]), [
    ["o1", "rejected", "invalid_timing"], ["t1", "applied", undefined], ["t2", "rejected", "dependency_not_met"],
  ]);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  store.record({ type: "travel", sceneId: "inside", routeId: "back", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);

  const fallback = executeTurnPlan({
    runId: "run_1",
    turn: 2,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Entro por el pestillo; si no puedo, enciendo el farol. Después fuerzo la puerta" }],
    intents: [
      { id: "s1", kind: "travel", actor: "ana", span: "Entro por el pestillo", routeId: "search" },
      { id: "f1", kind: "interact", actor: "ana", span: "enciendo el farol", featureId: "lantern", transitionId: "light", fallbackFor: { intentId: "s1" } },
      { id: "d1", kind: "interact", actor: "ana", span: "fuerzo la puerta", featureId: "door", transitionId: "force" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(fallback.results.map(({ intentId, status, rejection }) => [intentId, status, rejection?.code]), [
    ["s1", "rejected", "route_unavailable"], ["f1", "applied", undefined], ["d1", "rejected", "action_budget_exhausted"],
  ]);

  const blockedFallback = executeTurnPlan({
    runId: "run_1",
    turn: 3,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Voy a la sala" }, { seat: "bea", text: "Empujo la puerta; si no cede, entro por el pestillo" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Voy a la sala", routeId: "enter_travel" },
      { id: "o1", kind: "interact", actor: "bea", span: "Empujo la puerta", featureId: "door", transitionId: "open" },
      { id: "s2", kind: "travel", actor: "bea", span: "entro por el pestillo", routeId: "search", fallbackFor: { intentId: "o1" } },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(blockedFallback.results.map(({ intentId, status, rejection }) => [intentId, status, rejection?.code]), [
    ["o1", "rejected", "invalid_timing"], ["t1", "applied", undefined], ["s2", "rejected", "route_unavailable"],
  ]);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
});

test("a closed route's local fallback resolves before a companion's open departure", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Entro por la puerta" }, { seat: "bea", text: "Entro por el pestillo; si no, enciendo el farol" }],
    intents: [
      { id: "go", kind: "travel", actor: "ana", span: "Entro por la puerta", routeId: "enter_travel" },
      { id: "closed", kind: "travel", actor: "bea", span: "Entro por el pestillo", routeId: "search" },
      { id: "light", kind: "interact", actor: "bea", span: "enciendo el farol", featureId: "lantern", transitionId: "light",
        fallbackFor: { intentId: "closed", onRejection: ["route_unavailable"] } },
    ],
  }, store, ctx);
  const blocked = execution.results.find(({ intentId }) => intentId === "closed");
  assert.match(blocked?.rejection?.message ?? "", /falta descubrir la pista/u);
  const light = execution.results.find(({ intentId }) => intentId === "light");
  const go = execution.results.find(({ intentId }) => intentId === "go");
  assert.equal(light?.status, "applied");
  assert.equal(go?.status, "applied");
  assert.ok(light!.eventSeqs[0] < go!.eventSeqs[0]);
});

test("the party resolves an agreed intermediate stop before its common departure", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].routes.push({ id: "direct", from: "yard", to: "end", method: "travel", requires: [] });
  const { store, ctx } = setupStore(t, 12, kit);
  const stop = { id: "stop", kind: "travel" as const, actor: "ana", span: "pasando primero por la sala", routeId: "enter_travel", intermediateStop: true as const };
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Al valle, pasando primero por la sala." }, { seat: "bea", text: "Voy al valle." }],
    intents: [
      stop,
      { ...stop, id: "bea_stop", actor: "bea" },
      { id: "ask", kind: "talk", actor: "ana", span: "por la sala", npcId: "guard", dialogueKind: "identity", dependsOn: ["stop"] },
      { id: "bea_end", kind: "travel", actor: "bea", span: "Voy al valle", routeId: "walk", dependsOn: ["ask"] },
      { id: "ana_end", kind: "travel", actor: "ana", span: "Al valle", routeId: "walk", dependsOn: ["ask"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ intentId, status }) => [intentId, status]), [
    ["stop", "applied"], ["bea_stop", "applied"], ["ask", "applied"], ["bea_end", "applied"], ["ana_end", "applied"],
  ]);
  const traveled = store.read().filter((event) => event.type === "scene_traveled");
  assert.deepEqual(traveled.map(({ payload }) => [payload.routeId, payload.actorIds]), [
    ["enter_travel", ["ana", "bea"]], ["walk", ["ana", "bea"]],
  ]);
});

test("heroes who pick different open routes to the same scene are asked which way the party goes", (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "reveal_clue", sceneId: "yard", clueId: "latch", method: "inspect", sourceId: "door",
    recipients: ["bea"], cause: { sourceId: "setup" } }, { ...ctx, actor: "setup" });
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Entro por la puerta" }, { seat: "bea", text: "Yo entro por el pestillo" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Entro por la puerta", routeId: "enter_travel" },
      { id: "t2", kind: "travel", actor: "bea", span: "entro por el pestillo", routeId: "search" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, rejection }) => [intentId, rejection?.code]), [["t1", "party_split"], ["t2", "party_split"]]);
  assert.equal(store.read().filter((event) => event.type === "scene_traveled").length, 0);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "yard");
  const outcome = buildSceneOutcome({
    events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
    transcript: { narration: [{ text: "Estos pasos llevan a la Sala de cadenas." }] },
  });
  assert.deepEqual(outcome.invitation, {
    question: "¿Por dónde van hacia Sala de cadenas?",
    choices: ["Ir con Ana hacia Sala de cadenas", "Ir con Bea hacia Sala de cadenas", "Quedarse y seguir acá"],
  });
});

test("heroes who pick routes to different scenes are each offered their own destination", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].routes.push({ id: "direct", from: "yard", to: "end", method: "travel", requires: [] });
  const { store, ctx } = setupStore(t, 12, kit);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Entro a la sala" }, { seat: "bea", text: "Yo voy directo al valle" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Entro a la sala", routeId: "enter_travel" },
      { id: "t2", kind: "travel", actor: "bea", span: "voy directo al valle", routeId: "direct" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, rejection }) => [intentId, rejection?.alternatives]), [
    ["t1", ["Ir con Ana hacia Sala de cadenas", "Ir con Bea hacia Salida del dique"]],
    ["t2", ["Ir con Bea hacia Salida del dique", "Ir con Ana hacia Sala de cadenas"]],
  ]);
  const outcome = buildSceneOutcome({
    events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
    transcript: { narration: [{ text: "Una puerta lleva a la Sala de cadenas y otro camino a la Salida del dique." }] },
  });
  assert.deepEqual(outcome.invitation, {
    question: "¿Por dónde siguen?",
    choices: ["Ir con Ana hacia Sala de cadenas", "Ir con Bea hacia Salida del dique", "Quedarse y seguir acá"],
  });
});

test("a split question names no single scene when a vetoed hero heads elsewhere", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].routes.push({ id: "direct", from: "yard", to: "end", method: "travel", requires: [] });
  const { store, ctx } = setupStore(t, 12, kit);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Caio") }, ctx);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 2, sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Entro a la sala" }, { seat: "bea", text: "Yo voy directo al valle" }],
    stayVetoes: [{ actor: "cai", agreedRouteIds: ["enter_travel"] }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Entro a la sala", routeId: "enter_travel" },
      { id: "t2", kind: "travel", actor: "bea", span: "voy directo al valle", routeId: "direct" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, rejection }) => [intentId, rejection?.code]), [["t1", "party_split"], ["t2", "party_stayed"]]);
  const events = store.read();
  const sceneVisit = [...events].reverse().find(({ type }) => type === "scene_entered")!.seq;
  const outcome = buildSceneOutcome({
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution,
    delivered: [`stay-prompt:${JSON.stringify([sceneVisit, "direct", "cai"])}`],
    transcript: { narration: [{ text: "Una puerta lleva a la Sala de cadenas y otro camino a la Salida del dique." }] },
  });
  assert.deepEqual(outcome.invitation, {
    question: "¿Por dónde siguen?",
    choices: ["Ir con Ana hacia Sala de cadenas", "Ir con Bea hacia Salida del dique", "Quedarse y seguir acá"],
  });
});

test("agreeing to one held route preserves that player's veto on the other route", (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Caio") }, ctx);
  store.record({ type: "reveal_clue", sceneId: "yard", clueId: "latch", method: "inspect", sourceId: "door",
    recipients: ["bea"], cause: { sourceId: "setup" } }, ctx);
  const plan: TurnPlan = {
    runId: "run_1", turn: 2, sequence: store.project().seq,
    inputs: [{ seat: "cai", text: "Voy por la puerta" }],
    heldDepartures: [
      { actor: "ana", routeId: "enter_travel", destinationId: "inside", vetoIds: ["cai", "bea"] },
      { actor: "bea", routeId: "search", destinationId: "inside", vetoIds: ["cai"] },
    ],
    intents: [{ id: "follow-door", kind: "travel", actor: "cai", span: "Voy por la puerta", routeId: "enter_travel" }],
  };
  const execution = executeTurnPlan(plan, store, ctx);
  assert.equal(execution.results[0].rejection?.code, "party_stayed");
  const held = heldDepartures(plan, execution.results, store.project(), ctx.sessionId);
  assert.deepEqual(held.find(({ routeId }) => routeId === "search")?.vetoIds, ["cai"]);
  assert.deepEqual(held.find(({ routeId }) => routeId === "enter_travel")?.vetoIds, ["bea"]);
  const later = executeTurnPlan({
    ...plan, turn: 3, inputs: [{ seat: "bea", text: "Voy por el pestillo" }], heldDepartures: held,
    intents: [{ id: "go-latch", kind: "travel", actor: "bea", span: "Voy por el pestillo", routeId: "search" }],
  }, store, ctx);
  assert.equal(later.results[0].rejection?.code, "party_stayed");
  assert.deepEqual(later.results[0].rejection?.vetoIds, ["cai"]);
});

test("a stay still blocks a new route after the player agrees to a different route", (t) => {
  const { store, ctx } = setupStore(t);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Caio") }, ctx);
  store.record({ type: "reveal_clue", sceneId: "yard", clueId: "latch", method: "inspect", sourceId: "door",
    recipients: ["bea"], cause: { sourceId: "setup" } }, ctx);
  const plan: TurnPlan = {
    runId: "run_1", turn: 1, sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Voy por la puerta" }, { seat: "bea", text: "Me quedo" }, { seat: "cai", text: "Me quedo" }],
    intents: [
      { id: "door", kind: "travel", actor: "ana", span: "Voy por la puerta", routeId: "enter_travel" },
      { id: "stay-bea", kind: "stay", actor: "bea", span: "Me quedo" },
      { id: "stay-cai", kind: "stay", actor: "cai", span: "Me quedo" },
    ],
  };
  const first = executeTurnPlan(plan, store, ctx);
  const consent: TurnPlan = {
    ...plan, turn: 2, sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "Voy por la puerta" }],
    heldDepartures: heldDepartures(plan, first.results, store.project(), ctx.sessionId),
    stayVetoes: departureStayVetoes(plan, first.results, store.project(), ctx.sessionId),
    intents: [{ id: "door", kind: "travel", actor: "bea", span: "Voy por la puerta", routeId: "enter_travel" }],
  };
  const second = executeTurnPlan(consent, store, ctx);
  assert.deepEqual(second.results[0].rejection?.vetoIds, ["cai"]);
  const reroute: TurnPlan = {
    ...plan, turn: 3, sequence: store.project().seq,
    inputs: [{ seat: "cai", text: "Voy por el pestillo" }],
    heldDepartures: heldDepartures(consent, second.results, store.project(), ctx.sessionId),
    stayVetoes: departureStayVetoes(consent, second.results, store.project(), ctx.sessionId),
    intents: [{ id: "latch", kind: "travel", actor: "cai", span: "Voy por el pestillo", routeId: "search" }],
  };
  const third = executeTurnPlan(reroute, store, ctx);
  assert.equal(third.results[0].rejection?.code, "party_stayed");
  assert.deepEqual(third.results[0].rejection?.vetoIds, ["bea"]);
  assert.equal(projectScene(store.project(), ctx.sessionId)?.id, "yard");
});

test("a companion's fallback shares the party's committed travel on the same route", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Entro por la puerta" }, { seat: "bea", text: "Entro por el pestillo; si no puedo, sigo a Ana" }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Entro por la puerta", routeId: "enter_travel" },
      { id: "p2", kind: "travel", actor: "bea", span: "Entro por el pestillo", routeId: "search" },
      { id: "f2", kind: "travel", actor: "bea", span: "sigo a Ana", routeId: "enter_travel", fallbackFor: { intentId: "p2" } },
      { id: "a1", kind: "interact", actor: "ana", span: "", featureId: "lantern", transitionId: "light", dependsOn: ["t1"] },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ intentId, status, rejection }) => [intentId, status, rejection?.code]), [
    ["t1", "applied", undefined], ["p2", "rejected", "route_unavailable"], ["f2", "applied", undefined], ["a1", "rejected", "invalid_target"],
  ]);
  const traveled = store.read().filter((event) => event.type === "scene_traveled");
  assert.equal(traveled.length, 1);
  assert.deepEqual(execution.results[0].eventSeqs, [traveled[0].seq]);
  const outcome = buildSceneOutcome({
    events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
  });
  assert.notEqual(outcome.invitation?.question, "¿Van con Ana hacia Sala de cadenas?");
});

test("each asker gets their own rules line once, and an unmatched question adds no help menu", async (t) => {
  const { store, ctx } = setupStore(t);
  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "¿Qué dado tiro? ¿Alguien tiene una soga?" }, { seat: "bea", text: "¿Cómo funciona una prueba?" }],
    intents: [
      { id: "q1", kind: "query", actor: "ana", span: "¿Qué dado tiro?", question: "¿Qué dado tiro?" },
      { id: "q2", kind: "query", actor: "ana", span: "¿Alguien tiene una soga?", question: "¿Alguien tiene una soga?" },
      { id: "q3", kind: "query", actor: "bea", span: "¿Cómo funciona una prueba?", question: "¿Cómo funciona una prueba?" },
      { id: "q4", kind: "query", actor: "ana", span: "¿Qué dado tiro?", question: "¿Qué dado tiro?" },
    ],
  };
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.match(execution.results[0].queryAnswer ?? "", /tirás un d20/);
  assert.equal(execution.results[1].queryAnswer, undefined);
  assert.equal(execution.results[2].queryAnswer, execution.results[0].queryAnswer);
  assert.equal(execution.results[3].queryAnswer, undefined);

  const narrator: DmModel = {
    async generate(): Promise<Reply> {
      const invitation = "El agua de la esclusa golpea las piedras mientras la mesa decide.";
      return { text: JSON.stringify({ ambience: null, segments: [], callback: null, invitation }), calls: [] };
    },
  };
  const prose = await narrateTurnOutcome(narrator, {
    state: replay(store.read(), d20Ruleset), events: store.read(), sessionId: ctx.sessionId, execution,
  });
  assert.equal(prose.text, "");
  assert.deepEqual(prose.privateQueries, ["ana", "bea"].map((seat) => ({ seat, text: execution.results[0].queryAnswer })));
  assert.doesNotMatch(prose.text, /Podés preguntar/);

  const unmatched: TurnPlan = {
    ...plan,
    turn: 2,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "¿Alguien tiene una soga?" }],
    intents: [plan.intents[1]],
  };
  const unanswered = executeTurnPlan(unmatched, store, ctx, { manualRolls: false });
  const scene = await narrateTurnOutcome(narrator, {
    state: replay(store.read(), d20Ruleset), events: store.read(), sessionId: ctx.sessionId, execution: unanswered,
  });
  assert.equal(scene.text, "El agua de la esclusa golpea las piedras mientras la mesa decide.");
  const covered = await narrateTurnOutcome(narrator, {
    state: replay(store.read(), d20Ruleset), events: store.read(), sessionId: ctx.sessionId,
    execution: { ...unanswered, plan: { ...unmatched, dispositions: [] } },
  });
  assert.deepEqual(covered.privateQueries, [
    { seat: "ana", text: "No encontré una respuesta para esa consulta. ¿Podés hacerla más específica?" },
  ]);
});

test("authorized fallback runs only on matching typed rejection and is not_chosen when primary succeeds", (t) => {
  const { store, ctx } = setupStore(t, 2);
  const seq1 = store.read().at(-1)!.seq;

  // Turn 1: try non-travel search route via travel (rejected: route_unavailable), fallback to authored check(force_door).
  const planWithFallback: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: seq1,
    inputs: [{ seat: "ana", text: "Si el atajo no está abierto, fuerzo la puerta." }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Tomo el paso de búsqueda", routeId: "search" },
      {
        id: "f1",
        kind: "check",
        actor: "ana",
        span: "Fuerzo la puerta",
        checkId: "force_door",
        fallbackFor: { intentId: "t1", onRejection: ["route_unavailable"] },
      },
    ],
  };

  const exec1 = executeTurnPlan(planWithFallback, store, ctx, { manualRolls: false });
  assert.equal(exec1.results[0].status, "rejected");
  assert.equal(exec1.results[0].rejection?.code, "route_unavailable");
  assert.equal(exec1.results[1].status, "applied");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.features.get("door")?.state, "forced");

  // Turn 2: primary succeeds (talk reveals gated clue now that door is forced), fallback is not_chosen.
  const seq2 = store.read().at(-1)!.seq;
  const planPrimarySucceeds: TurnPlan = {
    runId: "run_1",
    turn: 2,
    sequence: seq2,
    inputs: [{ seat: "ana", text: "Le pregunto al Sereno por el pestillo; si no responde, entro." }],
    intents: [
      { id: "d1", kind: "talk", actor: "ana", span: "Pregunto al Sereno", npcId: "guard", dialogueKind: "answer", clueId: "latch" },
      {
        id: "f2",
        kind: "travel",
        actor: "ana",
        span: "Entro igual",
        routeId: "enter_travel",
        fallbackFor: { intentId: "d1", onRejection: ["gate_closed", "rule_rejected"] },
      },
    ],
  };

  const exec2 = executeTurnPlan(planPrimarySucceeds, store, ctx, { manualRolls: false });
  assert.equal(exec2.results[0].status, "applied");
  assert.equal(exec2.results[1].status, "not_chosen");
  const scene = projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)!;
  assert.equal(scene.id, "yard");
  assert.equal(scene.clues.get("latch")?.discoveries.length, 1);
  const events = store.read();
  const [primary, alternative] = planPrimarySucceeds.intents;
  const [input] = planPrimarySucceeds.inputs;
  const plan = { ...planPrimarySucceeds, dispositions: [], intents: [primary, { ...alternative, span: "si no responde, entro" }] };
  assert.ok(input.text.includes(plan.intents[1].span));
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId,
    execution: { ...exec2, plan }, delivered: [] });
  assert.match(renderSceneOutcome(outcome), /Ana, alternativa no usada: la acción principal ya se ejecutó/);
  assert.doesNotMatch(renderSceneOutcome(outcome), /si no responde, entro/);
});

test("a trip that never leaves passes no game time; a trip taken passes the time the plan gives it", (t) => {
  const { store, ctx } = setupStore(t, 2);
  const minute = () => replay(store.read(), d20Ruleset).sceneWorld!.tables.minute;
  const trip = (turn: number, routeId: string): TurnPlan => ({
    runId: "run_1",
    turn,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Vamos por el atajo; si hay pelea, entramos." }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Vamos por el atajo", routeId },
      { id: "t2", kind: "travel", actor: "ana", span: "si hay pelea, entramos", routeId: "enter_travel",
        fallbackFor: { intentId: "t1", onRejection: ["combat_restriction"] } },
    ],
    tableActions: { passTime: { minutes: 12, reason: "El viaje" } },
  });

  const refused = executeTurnPlan(trip(1, "shortcut"), store, ctx, { manualRolls: false });
  assert.deepEqual(refused.results.map(({ status, rejection }) => [status, rejection?.code]),
    [["rejected", "route_unavailable"], ["not_chosen", undefined]]);
  assert.equal(store.read().some(({ type }) => type === "time_passed"), false);
  assert.equal(minute(), 0);
  assert.deepEqual(refused.tableRejections?.map(({ action }) => action), ["passTime"]);

  const taken = executeTurnPlan(trip(2, "enter_travel"), store, ctx, { manualRolls: false });
  assert.equal(taken.results[0].status, "applied");
  assert.equal(minute(), 12);
  assert.equal(taken.tableRejections, undefined);
  const types = store.read().filter(({ seq }) => taken.committedSeqs.includes(seq)).map(({ type }) => type);
  assert.ok(types.indexOf("time_passed") < types.indexOf("scene_traveled"), "the trip's time passes as the party sets out");
});

test("a carried departure takes the time of the plan that declared its own route, not an unused fallback or a sibling route", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].routes.push({ id: "side_door", from: "yard", to: "inside", method: "travel", requires: [] });
  const { store, ctx } = setupStore(t, 12, kit);
  const state = replay(store.read(), d20Ruleset);
  const pending = (minutes: number, intents: TurnPlanIntent[], results: IntentResult["status"][]): DeparturePlan => ({
    plan: { runId: "run_1", turn: minutes, sequence: 0, inputs: [{ seat: "ana", text: "Nos vamos." }], intents,
      tableActions: { passTime: { minutes, reason: "El viaje" } } },
    results: intents.map(({ id, kind, actor }, i) => ({ intentId: id, kind, actor, status: results[i], eventSeqs: [], summary: "" })),
  });
  const declared = pending(12, [{ id: "go", kind: "travel", actor: "ana", span: "Nos vamos", routeId: "side_door" }], ["rejected"]);
  const fallback = pending(30, [
    { id: "short", kind: "travel", actor: "ana", span: "Nos vamos", routeId: "shortcut" },
    { id: "door", kind: "travel", actor: "ana", span: "Nos vamos", routeId: "side_door",
      fallbackFor: { intentId: "short", onRejection: ["combat_restriction"] } },
  ], ["rejected", "not_chosen"]);
  const sibling = pending(40, [{ id: "in", kind: "travel", actor: "ana", span: "Nos vamos", destinationId: "inside" }], ["rejected"]);
  const carried: TurnPlanIntent = { id: "handoff-travel_ana", kind: "travel", actor: "ana", span: "Nos vamos",
    routeId: "side_door", destinationId: "inside" };

  assert.equal(heldTripTime(state, ctx.sessionId, [declared, fallback, sibling], [carried])?.minutes, 12);
  assert.equal(heldTripTime(state, ctx.sessionId, [declared, sibling], [{ ...carried, routeId: "enter_travel" }])?.minutes, 40);
});

test("trip time carried from an earlier turn passes only if the party sets out, even when someone rests", (t) => {
  const { store, ctx } = setupStore(t, 2);
  const minute = () => replay(store.read(), d20Ruleset).sceneWorld!.tables.minute;
  const carriedTripTime = { minutes: 12, reason: "El viaje" };
  const plan = (turn: number, routeId: string): TurnPlan => ({
    runId: "run_1",
    turn,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Vamos por el atajo." }, { seat: "bea", text: "Me siento a descansar." }],
    intents: [
      { id: "t1", kind: "travel", actor: "ana", span: "Vamos por el atajo", routeId },
      { id: "r1", kind: "rest", actor: "bea", span: "Me siento a descansar", restKind: "corto" },
    ],
  });

  const refused = executeTurnPlan(plan(1, "shortcut"), store, ctx, { manualRolls: false, carriedTripTime });
  assert.deepEqual(Object.fromEntries(refused.results.map(({ intentId, status }) => [intentId, status])), { t1: "rejected", r1: "applied" });
  assert.equal(minute(), 0);

  executeTurnPlan(plan(2, "enter_travel"), store, ctx, { manualRolls: false, carriedTripTime });
  assert.equal(minute(), 12);
});

test("an unaffordable Inspiración spend is rejected before dice and leaves the check available", (t) => {
  const { store, ctx } = setupStore(t, 2);
  const plan = (turn: number, id: string, inspiration?: true): TurnPlan => ({
    runId: "run_1",
    turn,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Gasto mi Inspiración y fuerzo la puerta." }],
    intents: [{ id, kind: "check", actor: "ana", span: "Fuerzo la puerta", checkId: "force_door", ...(inspiration && { inspiration }) }],
  });

  const spent = executeTurnPlan(plan(1, "c1", true), store, ctx, { manualRolls: false });
  assert.equal(spent.results[0].status, "rejected");
  const retried = executeTurnPlan(plan(2, "c2"), store, ctx, { manualRolls: false });
  assert.equal(retried.results[0].status, "applied");
});

test("after a missed check, rejections and the planner never offer it to the hero who missed, while another hero may roll", (t) => {
  const { store, ctx } = setupStore(t, 30);
  const roll = store.record({ type: "resolve_stakes_check", checkId: "force_door", playerId: "ana", manual: true }, ctx);
  assert.equal(roll.type, "roll_requested");
  store.record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces: [2] } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(replay(store.read(), d20Ruleset), roll.payload.rollId), ctx);
  assert.equal(inspirationBalance(replay(store.read(), d20Ruleset), "ana"), 1);

  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Fuerzo la puerta otra vez." }, { seat: "bea", text: "Ahora la fuerzo yo." }],
    intents: [
      { id: "c1", kind: "check", actor: "ana", span: "Fuerzo la puerta otra vez", checkId: "force_door" },
      { id: "c2", kind: "check", actor: "bea", span: "Ahora la fuerzo yo", checkId: "force_door" },
    ],
  };
  const context = buildPlanContext(replay(store.read(), d20Ruleset), store.read(), ctx.sessionId, plan.inputs);
  assert.deepEqual(context.scene?.checks[0].unavailableFor, [{ heroId: "ana", reason: "Cannot retry the same unchanged check without new Ayuda" }]);

  const [retry, other] = executeTurnPlan(plan, store, ctx, { manualRolls: true }).results;
  assert.equal(retry.status, "rejected");
  assert.equal(retry.rejection?.code, "already_resolved");
  assert.ok(retry.rejection!.alternatives.length > 0);
  assert.ok(retry.rejection!.alternatives.every((option) => !option.includes("force_door")), retry.rejection!.alternatives.join(" | "));
  assert.equal(inspirationBalance(replay(store.read(), d20Ruleset), "ana"), 1);
  assert.equal(other.status, "awaiting_roll");
});

test("a stalled hosted runtime 2 scene commits the kit's pressure move after pressureAfterTurns turns and narrates it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-director-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cue = "El agua negra trepa por la reja y alguien grita adentro.";
  const outcomes: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) {
        const outcome = messages[0];
        assert.equal(outcome.role, "user");
        outcomes.push(outcome.text);
        return { text: "El patio queda en silencio un instante.", calls: [] };
      }
      const { inputs } = JSON.parse(user.text) as { inputs: { seat: string; text: string }[] };
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan",
          args: { intents: inputs.map(({ seat, text }, i) => text === question
            ? { id: `c${i}`, kind: "scene_question", actor: seat, span: text }
            : { id: `c${i}`, kind: "check", actor: seat, span: text, checkId: "force_door" }) },
        }],
      };
    },
  };
  const kitCampaign = sluiceKit(30);
  kitCampaign.kit.topologies[0].scenes[0].pressureMoves = [{ id: "crecida", kind: "advance_clock", clockId: "alarm", cue }];
  const hostToken = "director-host";
  const srv = createGameServer(model, { audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, manualRolls: true, kitCampaign });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const until = async (token: string, done: (body: Record<string, any>) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const body = await req(`/games/${gameId}?after=0`, token);
      if (done(body)) return body;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail("hosted table did not reach the expected state");
  };

  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const [ana, bea] = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  const question = "¿Vieron algún mensajero?";
  const turn = async (n: number, text = "fuerzo la puerta") => {
    await until(ana, (body) => body.turn === n && body.phase === "waiting");
    await req(`/games/${gameId}/messages`, ana, { kind: "action", turn: n, inputId: `a${n}`, text });
    await req(`/games/${gameId}/messages`, bea, { kind: "ready", turn: n, inputId: `b${n}` });
  };

  await turn(1);
  const { pendingRolls: [roll] } = await until(ana, (body) => body.pendingRolls.length === 1);
  await req(`/games/${gameId}/messages`, ana, { kind: "roll", turn: 1, inputId: "roll1", rollId: roll.rollId, answer: "2" });
  await turn(2, question);
  const questionTurn = await until(ana, (body) => body.turn === 3 && body.phase === "waiting");
  assert.ok((questionTurn.narration as { text: string }[]).some(({ text }) => text.includes("no alcanza para saberlo")));
  await turn(3);
  const { narration } = await until(ana, (body) => body.turn === 4 && body.phase === "waiting");
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const turns = log.read().filter((event): event is Extract<CanonEvent, { type: "exploration_turn_completed" }> =>
    event.type === "exploration_turn_completed");
  assert.deepEqual(turns.map(({ payload }) => [payload.turn, payload.passedIds, payload.pressureMoveId]),
    [[1, ["hero_2"], undefined], [2, ["hero_2"], undefined], [3, ["hero_2"], "crecida"]]);
  assert.deepEqual(turns[1].payload.actedIds, []);
  assert.equal(turns[2].rng.length, 1);
  assert.equal(projectScene(replay(log.read(), d20Ruleset), gameId)?.clocks.get("alarm")?.progress, 2);
  assert.match(outcomes.at(-1)!, /El agua negra trepa por la reja/);
  assert.ok((narration as { text: string }[]).some(({ text }) => text.includes("silencio") || text.includes(cue)));
});

test("a hosted runtime 2 'voy con Ana' on the next turn follows the way Ana chose, even with several exits open", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-follow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "La lluvia no afloja.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs, heldDepartures } = JSON.parse(user.text) as {
        inputs: { seat: string; text: string }[];
        heldDepartures?: { leaderId: string; routeId: string }[];
      };
      const intents = inputs.flatMap(({ seat, text }, i): Record<string, string>[] => {
        if (text === "Voy por la compuerta") return [{ id: `t${i}`, kind: "travel", actor: seat, span: text, routeId: "sluice_gate" }];
        if (text === "Me quedo acá") {
          return [{ id: `a${i}`, kind: "stay", actor: seat, span: text }];
        }
        const routeId = heldDepartures?.find(({ leaderId }) => leaderId === "hero_1")?.routeId;
        return routeId ? [{ id: `t${i}`, kind: "travel", actor: seat, span: text, routeId }] : [];
      });
      const clarification = intents.length ? undefined
        : {
          seat: inputs[0].seat, question: "¿Por dónde vas?",
          options: [
            { label: "Por la entrada", intent: { id: "o1", kind: "travel", actor: inputs[0].seat, span: "Por la entrada", routeId: "front_door" } },
            { label: "Por la compuerta", intent: { id: "o2", kind: "travel", actor: inputs[0].seat, span: "Por la compuerta", routeId: "sluice_gate" } },
          ],
        };
      const declarations = intents.filter(({ kind }) => kind === "stay").map(({ actor, span, kind }) => ({ actor, span, kind }));
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, declarations, ...(clarification && { clarification }) } }] };
    },
  };
  const kitCampaign = sluiceKit();
  kitCampaign.kit.topologies[0].routes.push({ id: "sluice_gate", from: "yard", to: "inside", method: "travel", requires: [] });
  const hostToken = "follow-host";
  const srv = createGameServer(model, { audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, kitCampaign });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const until = async (token: string, done: (body: Record<string, any>) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const body = await req(`/games/${gameId}?after=0`, token);
      if (done(body)) return body;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail("hosted table did not reach the expected state");
  };

  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const [ana, bea] = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  await until(ana, (body) => body.turn === 1 && body.phase === "waiting");
  await req(`/games/${gameId}/messages`, ana, { kind: "action", turn: 1, inputId: "a1", text: "Voy por la compuerta" });
  await req(`/games/${gameId}/messages`, bea, { kind: "action", turn: 1, inputId: "b1", text: "Me quedo acá" });
  await until(ana, (body) => body.turn === 2 && body.phase === "waiting");
  await req(`/games/${gameId}/messages`, bea, { kind: "action", turn: 2, inputId: "b2", text: "Voy con Ana" });
  await req(`/games/${gameId}/messages`, ana, { kind: "ready", turn: 2, inputId: "a2" });
  await until(ana, (body) => body.turn === 3 && body.phase === "waiting");
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const travels = log.read().filter((event): event is Extract<CanonEvent, { type: "scene_traveled" }> => event.type === "scene_traveled");
  assert.deepEqual(travels.map(({ payload }) => [payload.routeId, payload.actorIds]), [["sluice_gate", ["hero_1", "hero_2"]]]);
  assert.equal(projectScene(replay(log.read(), d20Ruleset), gameId)?.id, "inside");
});

test("fresh Ayuda declared before another check's manual roll still unlocks the missed hero's retry after resume", (t) => {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  const kitCampaign = sluiceKit(30);
  const checks = kitCampaign.kit.topologies[0].scenes[0].checks!;
  const lantern = { type: "feature", featureId: "lantern" } as const;
  checks.push({ ...checks[0], id: "light_lantern", target: lantern, reason: "Encender el farol bajo la lluvia",
    success: [{ ...lantern, transitionId: "light" }] });
  store.initialize(kitCampaign, 7, { ...ctx, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, { ...ctx, actor: "setup" });
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"], ["caro", "Caro"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: makeSheet(id, name) }, { ...ctx, actor: "setup" });
  }
  const missed = store.record({ type: "resolve_stakes_check", checkId: "force_door", playerId: "ana", manual: true }, ctx);
  assert.equal(missed.type, "roll_requested");
  store.record({ type: "answer_roll", rollId: missed.payload.rollId, answer: { faces: [2] } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(replay(store.read(), d20Ruleset), missed.payload.rollId), ctx);

  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.read().at(-1)!.seq,
    inputs: [
      { seat: "bea", text: "Sostengo la puerta para Ana." },
      { seat: "caro", text: "Enciendo el farol." },
      { seat: "ana", text: "Con Bea, la fuerzo de nuevo." },
    ],
    intents: [
      { id: "h1", kind: "help", actor: "bea", span: "Sostengo la puerta", checkId: "force_door", helpedPlayerId: "ana", participation: "Sostengo la hoja" },
      { id: "c0", kind: "check", actor: "caro", span: "Enciendo el farol", checkId: "light_lantern" },
      { id: "c1", kind: "check", actor: "ana", span: "la fuerzo de nuevo", checkId: "force_door", dependsOn: ["h1"] },
    ],
  };
  const first = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.equal(first.pendingRoll?.playerId, "caro", JSON.stringify(first.results));
  const resumed = executeTurnPlan(plan, store, ctx, {
    manualRolls: true,
    existingResults: first.results,
    resumedRoll: { rollId: first.pendingRoll!.rollId, answer: { faces: [2] } },
  });
  assert.equal(resumed.results[2].status, "awaiting_roll", JSON.stringify(resumed.results[2]));
  assert.equal(resumed.pendingRoll?.playerId, "ana");
});

test("manual roll continuation suspends TurnPlan and resumes from persisted rollId with Help", async (t) => {
  const { store, ctx } = setupStore(t, 12);
  const seq = store.read().at(-1)!.seq;
  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: seq,
    inputs: [
      { seat: "bea", text: "Sostengo la puerta para ayudar a Ana." },
      { seat: "ana", text: "Fuerzo la puerta." },
    ],
    intents: [
      { id: "h1", kind: "help", actor: "bea", span: "Sostengo la puerta", checkId: "force_door", helpedPlayerId: "ana", participation: "Sostengo la hoja para hacer palanca" },
      { id: "c1", kind: "check", actor: "ana", span: "Fuerzo la puerta", checkId: "force_door", dependsOn: ["h1"] },
    ],
  };

  const first = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.ok(first.pendingRoll);
  assert.equal(first.pendingRoll.playerId, "ana");
  assert.equal(first.results[0].status, "applied");
  assert.equal(first.results[1].status, "awaiting_roll");

  // Resume with the exact rollId and dice faces (2d20 because of Help).
  const resumed = executeTurnPlan(plan, store, ctx, {
    manualRolls: true,
    existingResults: first.results,
    resumedRoll: { rollId: first.pendingRoll.rollId, answer: { faces: [9, 15] } },
  });
  assert.equal(resumed.pendingRoll, undefined);
  assert.equal(resumed.results[1].status, "applied");
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.features.get("door")?.state, "forced");

  const narrator: DmModel = {
    async generate(): Promise<Reply> {
      return { text: "Con la ayuda de Bea, Ana fuerza la puerta trabada hasta que cede.", calls: [] };
    },
  };
  const prose = await narrateTurnOutcome(narrator, {
    state: replay(store.read(), d20Ruleset),
    events: store.read(),
    sessionId: ctx.sessionId,
    execution: resumed,
  });
  assert.match(prose.text, /Ana/);
});

test("a hosted runtime 2 roll timeout forfeits only that attempt and narrates the rest of the beat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-"));
  const path = join(dir, "game.sqlite");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });

  let plans = 0;
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      plans++;
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan", args: { intents: [
            { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
            { id: "light", kind: "interact", actor: "hero_2", span: "prendo el farol", featureId: "lantern", transitionId: "light" },
          ] },
        }],
      };
    },
  };
  const game = new MultiplayerGame(model, "timeout", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign: sluiceKit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  const state = () => game.state(0, 0, 0, null);
  game.submit(lena.token, 1, "fuerzo la puerta");
  game.submit(tomas.token, 1, "prendo el farol");
  t.mock.timers.tick(250);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const suspended = state();
  assert.deepEqual(suspended.pendingRolls.map(({ playerId }) => playerId), [lena.playerId]);
  assert.equal(suspended.turn, 1);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  assert.equal(replay(canon.read()).sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");

  t.mock.timers.tick(1_000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const after = state();
  const events = canon.read();
  const projection = replay(events);
  const actionStatus = (playerId: string) => [...projection.actions.values()].find((action) => action.playerId === playerId)?.status;
  assert.equal(actionStatus(tomas.playerId), "resolved");
  assert.equal(actionStatus(lena.playerId), "rejected");
  assert.equal(projection.rolls.get(suspended.pendingRolls[0].rollId)?.status, "cancelled");
  assert.ok(!events.some(({ type }) => type === "roll_answered"));
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("door")?.state, "locked");
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  const director = events.find((event): event is Extract<CanonEvent, { type: "exploration_turn_completed" }> =>
    event.type === "exploration_turn_completed");
  assert.deepEqual(director?.payload.actedIds, [tomas.playerId]);
  assert.deepEqual(after.pendingRolls, []);
  assert.equal(after.turn, 2);
  assert.equal(plans, 1);
  for (const { token } of [lena, tomas]) {
    const outcome = game.playerState(suspended.cursor, 0, 0, token).narration
      .filter(({ kind }) => kind === "dm").map(({ text }) => text).join("\n");
    assert.match(outcome, /tirada de Lena .* quedó sin respuesta/i);
    assert.match(outcome, /Tomás (?:consigue|logra completar la maniobra:) encender el farol/i);
  }
});

async function waitForHostedRollExpiry(game: MultiplayerGame, roller: string) {
  let sawRoll = false;
  for (let i = 0; i < 300; i++) {
    const state = game.state(0, 0, 0, null);
    assert.notEqual(state.phase, "retryable", state.narration.at(-1)?.text);
    if (state.turn === 2) {
      assert.ok(sawRoll, "Expected the beat to suspend for a roll before advancing");
      return;
    }
    sawRoll ||= state.phase === "waiting" && state.pendingRolls[0]?.playerId === roller;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("The hosted roll did not expire");
}

test("a hosted runtime 2 submission resolves when its fallback applies after its roll expires", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-fallback-"));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      return {
        text: "",
        calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
          { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
          { id: "light", kind: "interact", actor: "hero_1", span: "prendo el farol", featureId: "lantern",
            transitionId: "light", fallbackFor: { intentId: "force" } },
        ] } }],
      };
    },
  };
  const game = new MultiplayerGame(model, "timeout-fallback", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign: sluiceKit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  game.submit(lena.token, 1, "fuerzo la puerta; si no puedo, prendo el farol");
  game.message(tomas.token, { kind: "ready", turn: 1, inputId: "ready" });
  await waitForHostedRollExpiry(game, lena.playerId);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  const projection = replay(canon.read());
  assert.equal(projection.sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  assert.equal(projection.actions.get(`turn-1-${lena.playerId}`)?.status, "resolved");
});

async function assertExpiredCheckDoesNotAdvanceScenePressure(t: TestContext, followUp?: string) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-timeout-pressure-"));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "", calls: [] };
      return {
        text: "",
        calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
          { id: "force", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door" },
          ...(followUp ? [{ id: "light", kind: "interact", actor: "hero_1", span: followUp, featureId: "lantern",
            transitionId: "light", dependsOn: ["force"] }] : []),
        ] } }],
      };
    },
  };
  const kitCampaign = sluiceKit();
  const scene = kitCampaign.kit.topologies[0].scenes[0];
  scene.pressureAfterTurns = 1;
  scene.pressureMoves = [{ id: "water", kind: "advance_clock", clockId: "alarm" }];
  const game = new MultiplayerGame(model, "timeout-pressure", path, () => {}, {
    seed: 11, runtime: 2, size: 2, timeoutMs: 1_000, manualRolls: true, kitCampaign,
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lena = game.join("Lena", "guerrero");
  const tomas = game.join("Tomás", "sanador");
  game.submit(lena.token, 1, followUp ? `fuerzo la puerta; si puedo, ${followUp}` : "fuerzo la puerta");
  game.message(tomas.token, { kind: "ready", turn: 1, inputId: "ready" });
  await waitForHostedRollExpiry(game, lena.playerId);
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  t.after(() => canon.close());
  const events = canon.read();
  assert.ok(!events.some(({ type }) => type === "feature_transitioned"));
  assert.equal(projectScene(replay(events), game.id)?.clocks.get("alarm")?.progress, 0);
  assert.ok(!events.some(({ type }) => type === "exploration_turn_completed"));
}

test("a hosted runtime 2 beat with only an expired check does not advance scene pressure", async (t) => {
  await assertExpiredCheckDoesNotAdvanceScenePressure(t);
});

test("a hosted runtime 2 follow-up blocked by an expired check does not advance scene pressure", async (t) => {
  await assertExpiredCheckDoesNotAdvanceScenePressure(t, "prendo el farol");
});

test("hosted runtime 2 server selector, queries, manual roll continuation across restart, and runtime-1 isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let planCalls = 0;
  const fakeModel: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (tools.some((tool) => tool.name === "submit_turn_plan")) {
        planCalls++;
        const userMessages = messages.filter((m): m is { role: "user"; text: string } => m.role === "user");
        const lastUser = JSON.stringify((JSON.parse(userMessages[0]?.text ?? "{}") as { inputs?: unknown }).inputs ?? []);
        if (lastUser.includes("fuerzo")) {
          return {
            text: "",
            calls: [{
              id: `plan_${planCalls}`,
              name: "submit_turn_plan",
              args: {
                intents: [
                  { id: "h1", kind: "help", actor: "hero_2", span: "ayudo a Ana", checkId: "force_door", helpedPlayerId: "hero_1", participation: "Sostengo la hoja" },
                  { id: "c1", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door", dependsOn: ["h1"] },
                ],
              },
            }],
          };
        }
        if (lastUser.includes("pregunto")) {
          return {
            text: "",
            calls: [{
              id: `plan_${planCalls}`,
              name: "submit_turn_plan",
              args: {
                intents: [
                  { id: "d1", kind: "talk", actor: "hero_1", span: "le pregunto al Sereno por el pestillo", npcId: "guard", dialogueKind: "answer", clueId: "latch" },
                  { id: "t0", kind: "travel", actor: "hero_1", span: "y entramos", routeId: "enter_travel", dependsOn: ["d1"] },
                  { id: "t1", kind: "travel", actor: "hero_2", span: "entramos usando el pestillo", routeId: "enter_travel", dependsOn: ["d1"] },
                ],
              },
            }],
          };
        }
        return {
          text: "",
          calls: [{
            id: `plan_${planCalls}`,
            name: "submit_turn_plan",
            args: {
              intents: [
                { id: "t2", kind: "travel", actor: "hero_1", span: "caminamos hacia la salida del dique", routeId: "walk" },
              ],
            },
          }],
        };
      }
      return { text: "El patio resuena mientras el grupo actúa.", calls: [] };
    },
  };

  const hostToken = "test-host-token";
  const auditEvents: Record<string, unknown>[] = [];
  const startServer = () => createGameServer(fakeModel, {
    audit: (event) => auditEvents.push(event),
    dataDir: dir,
    seed: 11,
    timeoutMs: 30_000,
    hostToken,
    manualRolls: true,
    kitCampaign: sluiceKit(12),
  });

  let srv = startServer();
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  let base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  t.after(async () => { await srv.close(); });

  const req = async (path: string, options: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, options);
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  // POST /games with runtime: 1 still selects the legacy runtime.
  const r1 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2, runtime: 1 }),
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.runtime, 1);

  // Default POST /games creates a hosted runtime-2 game.
  const r2 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2 }),
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.runtime, 2);
  const gameId = String(r2.body.gameId);

  const j1 = await req(`/games/${gameId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ana", job: "guerrero", gender: "femenino" }),
  });
  const j2 = await req(`/games/${gameId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Bea", job: "sanador", gender: "femenino" }),
  });
  const t1 = String(j1.body.token);
  const t2 = String(j2.body.token);

  // Read-only query returns HTTP 200 immediately with zero mutations.
  const queryRes = await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "query", turn: 1, text: "¿Cuántos PV tengo?" }),
  });
  assert.equal(queryRes.status, 200);
  assert.equal(queryRes.body.kind, "query");
  assert.match(String(queryRes.body.answer), /puntos de vida/);

  // Turn 1: both players submit; Brain plans help + check -> suspends for manual roll!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 1, inputId: "t1_a1", text: "fuerzo la puerta" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "action", turn: 1, inputId: "t1_a2", text: "ayudo a Ana" }),
  });

  // Poll until turn 1 suspends awaiting roll.
  let pendingRollId = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    const rolls = st.body.pendingRolls as { rollId: string }[];
    if (st.body.phase === "waiting" && rolls.length === 1) {
      pendingRollId = rolls[0].rollId;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!pendingRollId) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.fail(`expected suspended manual roll; state=${JSON.stringify({ phase: st.body.phase, turn: st.body.turn, pendingRolls: st.body.pendingRolls, narration: st.body.narration })} audit=${JSON.stringify(auditEvents)}`);
  }

  // Restart server from SQLite while roll is pending!
  await srv.close();
  srv = startServer();
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;

  // Submit roll continuation after restart (2d20 because of Help).
  const rollRes = await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "roll", turn: 1, inputId: "t1_roll", rollId: pendingRollId, answer: "9 15" }),
  });
  assert.equal(rollRes.status, 202);

  // Wait for turn 2!
  let turnAfterRoll = 1;
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    if (st.body.turn === 2 && st.body.phase === "waiting") {
      turnAfterRoll = 2;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(turnAfterRoll, 2);
  // Turn 1 was planned only ONCE (never replanned on roll resume!).
  assert.equal(planCalls, 1);

  // Turn 2: canonical dialogue reveals latch and unlocks search route into Sala de cadenas!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 2, inputId: "t2_a1", text: "le pregunto al Sereno por el pestillo y entramos" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "action", turn: 2, inputId: "t2_a2", text: "entramos usando el pestillo" }),
  });

  let sceneAfterTurn2 = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    if (st.body.turn === 3 && st.body.phase === "waiting") {
      sceneAfterTurn2 = String(st.body.sceneId);
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(sceneAfterTurn2, "inside");

  // Turn 3: travel to terminal scene finishes the hosted runtime-2 game!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 3, inputId: "t3_a1", text: "caminamos hacia la salida del dique" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "ready", turn: 3, inputId: "t3_r2" }),
  });

  let finalPhase = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    if (st.body.phase === "finished") {
      finalPhase = "finished";
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(finalPhase, "finished");
});

function combatTable(t: TestContext, dc = 12, kit = sluiceKit(dc)) {
  const { store, ctx } = setupStore(t, dc, kit);
  const state = () => replay(store.read(), d20Ruleset);
  const executions: PlanExecutionResult[] = [];
  let turn = 1;
  const play = (actor: string, intent: Omit<TurnPlanIntent, "id" | "actor" | "span">, text = `${actor} actúa`) => {
    const execution = executeTurnPlan({
      runId: "run_1", turn, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: actor, text }],
      intents: [{ id: `i${turn}`, actor, span: text, ...intent } as TurnPlanIntent],
    }, store, ctx, { manualRolls: false, heldDeclarations: executions.at(-1)?.heldDeclarations });
    turn++;
    executions.push(execution);
    return execution;
  };
  const combat = () => state().sessions.get(ctx.sessionId)?.combat;
  const rules = (action: string) => store.read().filter((event): event is Extract<CanonEvent, { type: "rule_resolved" }> =>
    event.type === "rule_resolved" && event.payload.action === action);
  return { store, ctx, state, play, combat, rules, executions };
}

test("an opening spell stays uncast when initiative gives another hero the turn", (t) => {
  const { store, ctx, state, play, combat, rules } = combatTable(t);
  const caster = makeSheet("bea", "Bea");
  store.record({ type: "set_sheet", playerId: caster.id, sheet: {
    ...caster, jobSkills: ["proyectil_arcano"], mp: 3, maxMp: 3, stats: { ...caster.stats, AGI: -1 },
  } }, ctx);

  const execution = play("bea", { kind: "skill", abilityId: "proyectil_arcano", targetId: "guard" },
    "Uso Proyectil arcano sobre el Sereno");
  assert.equal(combat()?.actor, "ana");
  assert.equal(execution.results[0].spentAction, false);
  assert.equal(rules("act").some(({ payload }) => payload.args.actorId === "bea"), false);
  assert.equal(state().party.get("bea")?.sheet.mp, 3);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const pending = outcome.beats.find(({ localActions }) => localActions?.some(({ actor }) => actor === "Bea"));
  assert.match(pending?.localActions?.[0].declaration ?? "", /Se prepara sin llegar a realizar.*Proyectil arcano/);
  assert.equal(pending?.requiredText, undefined);
});

test("a spent potion names the item and uses the ally's canonical standing state", (t) => {
  const { store, ctx, state, play, rules } = combatTable(t);
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), hp: 0, caido: true,
  } }, ctx);
  const potion = { kind: "item", itemId: "pocion_vida", targetId: "bea" } as const;
  assert.equal(play("ana", potion).results[0].status, "applied");
  assert.equal(state().party.get("bea")?.sheet.hp, 1);

  const execution = play("ana", potion, "Uso una poción de vida sobre Bea inconsciente");
  assert.equal(execution.results[0].rejection?.code, "missing_item");
  assert.equal(rules("act").length, 1);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.equal(outcome.beats[0].requiredText, "no le queda Poción de vida en el morral; Bea ya está en pie con 1/10 PV");

  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), hp: 1, conditions: [{ kind: "derribado", sourceId: null }],
  } }, ctx);
  assert.equal(play("ana", potion).results[0].rejection?.obstacle,
    "no le queda Poción de vida en el morral; Bea ya está consciente con 1/10 PV");

  assert.equal(play("ana", { ...potion, targetId: "ana" }).results[0].rejection?.obstacle, "no le queda Poción de vida en el morral");
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), hp: 0, caido: true,
  } }, ctx);
  assert.equal(play("ana", potion).results[0].rejection?.obstacle, "no le queda Poción de vida en el morral");
});

test("unaffordable hostile improvisations do not start combat or roll initiative", (t) => {
  const { store, state, play, combat, rules } = combatTable(t);
  const before = state();
  const base = { id: "golpe_improvisado", name: "Golpe improvisado", target: "enemy", roll: "attack" } as const;
  const mana = play("ana", { kind: "improvise", targetId: "guard", improvisation: { ...base, condition: "aturdido" } });
  assert.match(mana.results[0].rejection?.message ?? "", /Not enough MP/);
  const item = play("ana", { kind: "improvise", targetId: "guard",
    improvisation: { ...base, damage: "leve", consumedItemIds: ["pocion_mana"] } });
  assert.match(item.results[0].rejection?.message ?? "", /no 'pocion_mana' left/);
  assert.equal(combat(), undefined);
  assert.equal(rules("roll_initiative").length, 0);
  assert.equal(store.read().some(({ type }) => type === "combat_started"), false);
  assert.equal(state().nextDrawIndex, before.nextDrawIndex);
});

test("attacking a present NPC opens initiative and the fight runs to victory with sourced attacks, skills and items", (t) => {
  const { store, ctx, state, play, combat, rules, executions } = combatTable(t);
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...makeSheet("ana", "Ana"), jobSkills: ["embestida"], mp: 3, maxMp: 3 } },
    { ...ctx, actor: "setup" });

  const opening = play("ana", { kind: "skill", abilityId: "embestida", targetId: "guard" });
  assert.equal(opening.results[0].status, "applied", JSON.stringify(opening.results[0].rejection));
  assert.equal(rules("roll_initiative").length, 1);
  assert.ok(store.read().some(({ type }) => type === "combat_started"));
  assert.ok(combat(), "the attack starts an engine combat");

  let potion = true;
  while (combat() && executions.length < 30) {
    const actor = combat()!.actor!;
    const hurt = [...state().party].find(([, { sheet }]) => (sheet as CharacterSheet).hp < (sheet as CharacterSheet).maxHp)?.[0];
    const execution = actor === "bea" && potion && hurt
      ? (potion = false, play(actor, { kind: "item", itemId: "pocion_vida", targetId: hurt }))
      : play(actor, { kind: "attack", targetId: "guard" });
    assert.notEqual(execution.results[0].status, "rejected", JSON.stringify(execution.results[0].rejection));
  }

  const final = state();
  assert.equal(combat(), undefined);
  const acts = rules("act");
  assert.deepEqual([...new Set(acts.map(({ payload }) => payload.args.presetId))].sort(), ["atacar", "embestida", "pocion_vida"]);
  assert.ok(acts.some(({ payload }) => payload.args.actorId === "guard"), "the NPC takes its own turns");
  assert.equal(store.read().filter(({ type }) => type === "turn_started").length > 2, true);
  assert.deepEqual(store.read().filter((event) => event.type === "combat_ended").map((event) => event.payload), [{ reason: "party_won" }]);
  assert.equal(final.party.get("ana")?.xp, 25);
  assert.equal(final.party.get("bea")?.xp, 25);
  assert.equal(projectScene(final, ctx.sessionId)?.npcs.get("guard")?.disposition, "defeated");
  assert.equal(replay(store.read(), "pinned").seq, final.seq);

  const outcome = buildSceneOutcome({ events: store.read(), state: final, sessionId: ctx.sessionId, execution: executions.at(-1)!, delivered: [] });
  const facts = outcome.beats.map(({ fact }) => fact).join(" ");
  assert.equal(outcome.invitation?.choices.includes("Hablar con Sereno"), false);
  assert.doesNotMatch(facts, /\bXP\b|queda fuera de combate|El combate termina/iu);
  assert.match(facts, /Centinela ya no se levanta/);

  const search = play("ana", { kind: "search_body", npcId: "guard", bodyAction: "search" }, "Reviso el cuerpo");
  assert.equal(search.results[0].status, "applied");
  assert.match(search.results[0].summary!, /no encuentra nada/iu);
  assert.deepEqual(search.results[0].eventSeqs, []);

  const talk = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "banter" });
  assert.equal(talk.results[0].rejection?.code, "invalid_target");
  const again = play("bea", { kind: "attack", targetId: "guard" });
  assert.equal(again.results[0].rejection?.code, "invalid_target");
  const onward = play("ana", { kind: "travel", routeId: "fight" });
  assert.equal(onward.results[0].status, "applied", JSON.stringify(onward.results[0].rejection));
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
});

test("body inspection and recovery respect the defeat scene, canon custody and replay", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = {
    holderNpcId: "guard", name: "el papel del pestillo", releases: [{ topologyId: "sluice", sceneId: "yard" }],
  };
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const bodyIntent = (bodyAction: "inspect" | "take") => ({
    kind: "search_body", npcId: "guard", bodyAction, ...(bodyAction === "take" && { clueId: "latch" }),
  } satisfies Omit<TurnPlanIntent, "id" | "actor" | "span">);
  assert.equal(play("ana", bodyIntent("take")).results[0].rejection?.code, "invalid_target");
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const transfer = { type: "handoff_clue", sceneId: "yard", clueId: "latch", playerId: "ana",
    fromId: "guard", toId: "ana", cause: { sourceId: "ana" } } as const;
  assert.throws(() => store.record(transfer, ctx), /Invalid prop handoff/u);
  assert.throws(() => store.record({ ...transfer, recovered: true, toId: "bea" }, ctx), /Invalid prop handoff/u);

  const inspection = play("ana", bodyIntent("inspect"), "Inspecciono al Sereno caído");
  assert.equal(inspection.results[0].status, "applied");
  assert.match(inspection.results[0].summary!, /el papel del pestillo/u);
  assert.doesNotMatch(inspection.results[0].summary!, /abre la puerta trabada/u);
  assert.deepEqual(inspection.results[0].eventSeqs, []);

  play("ana", { kind: "travel", routeId: "fight" });
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  assert.equal(play("ana", bodyIntent("inspect")).results[0].rejection?.code, "invalid_target");
  play("ana", { kind: "travel", routeId: "back" });

  const taking = play("ana", bodyIntent("take"), "Me llevo el papel del cuerpo");
  assert.equal(taking.results[0].status, "applied");
  const retry = executeTurnPlan(taking.plan, store, ctx, { manualRolls: false });
  assert.deepEqual(retry.results[0].eventSeqs, taking.results[0].eventSeqs);
  assert.equal(store.read().filter(({ type }) => type === "clue_handed_off").length, 1);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: taking, delivered: [] });
  assert.match(outcome.beats.map(({ fact }) => fact).join(" "), /Ana recupera el papel del pestillo del cuerpo/u);
  assert.match(play("ana", bodyIntent("inspect")).results[0].summary!, /no encuentra nada/iu);
  assert.equal(play("bea", bodyIntent("take")).results[0].status, "rejected");
});

test("a named pickup never takes unrelated props, but looting the body still can", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = {
    holderNpcId: "guard", name: "el papel del pestillo", releases: [{ topologyId: "sluice", sceneId: "yard" }],
  };
  const { store, ctx, play } = combatTable(t, 12, kit);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);

  const span = "Me llevo la llave dorada del cuerpo";
  const intent = turnPlanIntentSchema.parse({
    id: "named", actor: "ana", span, kind: "search_body", npcId: "guard", bodyAction: "take", itemSpan: "la llave dorada",
  });
  const { id: _, actor, ...namedAction } = intent;
  const named = play(actor, namedAction, span).results[0];
  assert.equal(named.status, "applied");
  assert.deepEqual(named.eventSeqs, []);
  assert.match(named.summary!, /no encuentra la llave dorada/u);
  assert.equal(store.read().some(({ type }) => type === "clue_handed_off"), false);

  const unnamed = play("ana", { kind: "search_body", npcId: "guard", bodyAction: "take" }, "Saqueo el cuerpo").results[0];
  assert.equal(unnamed.status, "applied");
  assert.equal(unnamed.eventSeqs.length, 1);
});

test("a named pickup grounds the item in the declaration regardless of capitalization", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = {
    holderNpcId: "guard", name: "el papel del pestillo", releases: [{ topologyId: "sluice", sceneId: "yard" }],
  };
  const { store, ctx, play } = combatTable(t, 12, kit);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const result = play("ana", {
    kind: "search_body", npcId: "guard", bodyAction: "take", clueId: "latch", itemSpan: "el papel del pestillo",
  }, "Me llevo el PAPEL del pestillo del cuerpo").results[0];
  assert.equal(result.status, "applied", JSON.stringify(result.rejection));
  assert.equal(result.eventSeqs.length, 1);
});

test("recovering an authored prop cannot bypass its release scene", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = {
    holderNpcId: "guard", name: "el papel del pestillo", releases: [{ topologyId: "sluice", sceneId: "inside" }],
  };
  const { store, ctx, play } = combatTable(t, 12, kit);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const result = play("ana", { kind: "search_body", npcId: "guard", bodyAction: "take", clueId: "latch" }).results[0];
  assert.equal(result.rejection?.code, "missing_item");
  assert.throws(() => store.record({
    type: "handoff_clue", sceneId: "yard", clueId: "latch", playerId: "ana",
    fromId: "guard", toId: "ana", recovered: true, cause: { sourceId: "ana" },
  }, ctx), /Invalid prop handoff/u);
  assert.equal(store.read().some(({ type }) => type === "clue_handed_off"), false);
});

test("planner supports a body search intent for the player's literal words", async (t) => {
  const { store, ctx, state } = combatTable(t);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const text = "Reviso el cuerpo";
  const intent = { id: "search", actor: "ana", span: text, kind: "search_body", npcId: "guard", bodyAction: "search" };
  const model: DmModel = {
    async generate(system) {
      assert.match(system, /kind:"search_body"/u);
      return { text: JSON.stringify({ intents: [intent] }) };
    },
  };
  const plan = await planTurn(model, { runId: "run_1", turn: 1, sessionId: ctx.sessionId, events: store.read(),
    state: state(), inputs: [{ seat: "ana", text }] });
  assert.deepEqual(plan.intents, [intent]);
});

test("an improvised act on a defeated creature is not a loot search", async (t) => {
  const { store, ctx, state } = combatTable(t);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const text = "Corto una escama del cuerpo como recuerdo";
  const model: DmModel = {
    async generate() {
      return { text: JSON.stringify({ intents: [{ id: "harvest", actor: "ana", span: text, kind: "improvise",
        targetId: "guard", involves: [{ kind: "person", name: "cuerpo", id: "guard" }], improvisation: { id: "harvest_scale", name: "Cortar una escama del cuerpo", target: "any", roll: "none" } }] }) };
    },
  };
  const plan = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, events: store.read(),
    state: state(), inputs: [{ seat: "ana", text }] });
  const execution = executeTurnPlan(plan, store, ctx);
  assert.equal(execution.results[0]?.status, "applied", JSON.stringify(execution.results[0]?.rejection));
  const events = store.read();
  assert.ok(events.some((event) => event.type === "rule_resolved" && event.payload.args.targetId === "guard"));
  assert.ok(!events.some(({ type }) => type === "clue_handed_off"));
  const facts = buildSceneOutcome({ state: state(), events, sessionId: ctx.sessionId, execution, delivered: [] }).beats
    .map(({ fact }) => fact).join("\n");
  assert.match(facts, /cortar una escama.*lo consigue/iu);
  assert.doesNotMatch(facts, /no encuentra/iu);
});

test("an opening mandoble attack waits for its hero's turn and resolves on it in round 1", (t) => {
  const { store, ctx, state, play, combat, rules } = combatTable(t);
  const execution = play("bea", { kind: "attack", targetId: "guard" }, "Te ataco con mi mandoble");
  assert.equal(combat()?.actor, "ana");
  assert.equal(rules("act").some(({ payload }) => payload.args.actorId === "bea"), false);
  assert.match(execution.results[0].summary ?? "", /Bea atacará cuando llegue su turno/);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const pending = outcome.beats.find(({ fact }) => /Bea se prepara, pero todavía no actúa/u.test(fact));
  assert.ok(pending);
  assert.equal(pending.requiredText, undefined);

  const next = play("ana", { kind: "attack", targetId: "guard" });
  assert.deepEqual(next.results.map(({ actor, status }) => [actor, status]), [["ana", "applied"], ["bea", "applied"]]);
  const attack = rules("act").find(({ payload }) => payload.args.actorId === "bea");
  assert.equal(attack?.payload.args.targetId, "guard");
  const turn = store.read().filter((event): event is Extract<CanonEvent, { type: "turn_started" }> =>
    event.type === "turn_started" && event.seq < attack!.seq).at(-1);
  assert.deepEqual(turn?.payload, { actor: "bea", round: 1 });
  assert.ok(next.results[1].eventSeqs.includes(attack!.seq));
  assert.deepEqual(store.read().find((event) => event.type === "turn_started" && event.seq > attack!.seq)?.payload,
    { actor: "guard", round: 2 });
  assert.deepEqual(next.heldDeclarations, []);
});

test("opening movement and defense wait for the player's confirmation on their own initiative", (t) => {
  const { store, ctx, combat } = combatTable(t);
  const run = (turn: number, intents: TurnPlanIntent[], heldDeclarations?: PlanExecutionResult["heldDeclarations"], confirmHeld?: string) =>
    executeTurnPlan({
      runId: "run_1", turn, sequence: store.read().at(-1)!.seq,
      inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
    }, store, ctx, { heldDeclarations, waitForHeldConfirmation: true, confirmHeld });
  const opening = run(1, [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    { id: "step", actor: "bea", kind: "move_local", moveAction: "step", zone: "cuerpo_a_cuerpo", span: "Me acerco un tramo" },
    { id: "guard", actor: "bea", kind: "defend", span: "Me preparo para esquivar" },
  ]);
  assert.equal(combat()?.actor, "bea");
  assert.deepEqual(opening.heldDeclarations?.map(({ intent }) => intent.id), ["step", "guard"]);
  const confirmed = run(2, [], opening.heldDeclarations, "bea");
  assert.deepEqual(confirmed.results.map(({ intentId, status }) => [intentId, status]),
    [["held:1:step", "applied"], ["held:1:guard", "applied"]]);
  assert.deepEqual(confirmed.heldDeclarations, []);
});

test("Maia's opening call-out leaves her one primary action for the gaze check", (t) => {
  const { store, ctx, state, rules, combat } = combatTable(t);
  const run = (turn: number, intents: TurnPlanIntent[], heldDeclarations?: PlanExecutionResult["heldDeclarations"], confirmHeld?: string) =>
    executeTurnPlan({ runId: ctx.sessionId, turn, sequence: store.read().at(-1)!.seq,
      inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
    }, store, ctx, { heldDeclarations, waitForHeldConfirmation: true, confirmHeld });
  const opening = run(1, [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    turnPlanIntentSchema.parse({ id: "warning", actor: "bea", kind: "talk", npcId: "guard",
      dialogueKind: "callout", span: "¡Señora, quedese adentro y trabe la puerta!" }),
    { id: "talk", actor: "bea", kind: "talk", npcId: "guard", dialogueKind: "banter",
      span: "Converso con el centinela", questionOutcome: { status: "social", reply: "Te escucho." } },
    { id: "gaze", actor: "bea", kind: "improvise", quickLook: true, targetId: "guard", span: "está mirándonos a nosotros o a la puerta?",
      improvisation: { id: "read_gaze", name: "Seguir la mirada", target: "any", roll: "check", stat: "PER", skill: "percibir", difficulty: "media" } },
    { id: "answer", actor: "bea", kind: "scene_question", targetId: "guard", span: "está mirándonos a nosotros o a la puerta?",
      findingFromIntentId: "gaze", questionOutcome: { status: "visible", description: "Mira hacia la puerta." } },
    { id: "defend", actor: "bea", kind: "defend", span: "Después intento esquivar" },
  ]);
  assert.equal(combat()?.actor, "bea");
  const openingStory = renderSceneOutcome(buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId,
    execution: opening, delivered: [] }));
  assert.doesNotMatch(openingStory, /no alcanza a distinguir hacia dónde mira/iu);
  const confirmed = run(2, [], opening.heldDeclarations, "bea");
  const results = [...opening.results, ...confirmed.results];
  assert.ok(results.some(({ kind, intentId, spentAction, status }) =>
    kind === "talk" && intentId.endsWith("warning") && status === "applied" && spentAction === false));
  assert.equal(confirmed.results.filter(({ spentAction }) => spentAction).length, 1);
  assert.equal(rules("improvise").filter(({ payload }) => payload.args.targetId === "guard").length, 1);
  assert.equal(confirmed.results.find(({ intentId }) => intentId.endsWith(":talk"))?.spentAction, true);
  assert.equal(confirmed.results.find(({ intentId }) => intentId.endsWith(":defend"))?.rejection?.code, "action_budget_exhausted");
  assert.ok(confirmed.results.some(({ heldIntent }) => heldIntent?.findingFromIntentId === "held:1:gaze"));
  const story = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId,
    execution: confirmed, delivered: [] });
  assert.deepEqual(story.beats.find(({ rejectedAction }) => rejectedAction)?.rejectedAction,
    { actor: "Bea", reason: "action_used", declaration: "Después intento esquivar" });
});

test("an off-turn opening warning is delivered before any held action is confirmed", (t) => {
  const { store, ctx, state } = combatTable(t);
  const intents: TurnPlanIntent[] = [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    { id: "warning", actor: "bea", kind: "talk", npcId: "guard", dialogueKind: "callout", span: "¡Quédese adentro y trabe la puerta!" },
    { id: "defend", actor: "bea", kind: "defend", span: "Me preparo para esquivar" },
  ];
  const opening = executeTurnPlan({ runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
  }, store, ctx, { waitForHeldConfirmation: true });
  const story = renderSceneOutcome(buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId,
    execution: opening, delivered: [] }));
  assert.match(story, /Quédese adentro y trabe la puerta/u);
  assert.deepEqual(opening.heldDeclarations?.map(({ intent }) => intent.id), ["defend"]);
});

test("a confirmed opening Help cannot spend a turn without an ally retreating", (t) => {
  const { store, ctx, combat } = combatTable(t);
  const run = (turn: number, intents: TurnPlanIntent[], heldDeclarations?: PlanExecutionResult["heldDeclarations"], confirmHeld?: string) =>
    executeTurnPlan({ runId: ctx.sessionId, turn, sequence: store.read().at(-1)!.seq,
      inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
    }, store, ctx, { heldDeclarations, waitForHeldConfirmation: true, confirmHeld });
  const open = run(1, [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    { id: "help", actor: "bea", kind: "help", helpedPlayerId: "ana", span: "Ayudo a Ana" },
  ]);
  assert.equal(combat()?.actor, "bea");
  assert.equal(open.heldDeclarations?.[0].intent.id, "help");
  const confirmed = run(2, [], open.heldDeclarations, "bea");
  assert.equal(confirmed.results[0].rejection?.code, "combat_restriction");
  assert.equal(confirmed.results[0].spentAction, false);
  assert.equal(combat()?.actor, "bea");
});

test("a fallback for an opening move waits until the confirmed move is rejected", (t) => {
  const { store, ctx, combat, rules } = combatTable(t);
  const run = (turn: number, intents: TurnPlanIntent[], heldDeclarations?: PlanExecutionResult["heldDeclarations"], confirmHeld?: string) =>
    executeTurnPlan({ runId: ctx.sessionId, turn, sequence: store.read().at(-1)!.seq,
      inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
    }, store, ctx, { heldDeclarations, waitForHeldConfirmation: true, confirmHeld });
  const open = run(1, [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    { id: "step", actor: "bea", kind: "move_local", span: "Voy por el costado" },
    { id: "dodge", actor: "bea", kind: "defend", span: "Si no, esquivo", fallbackFor: { intentId: "step" } },
  ]);
  assert.equal(combat()?.actor, "bea");
  const confirmed = run(2, [], open.heldDeclarations, "bea");
  assert.deepEqual(confirmed.results.map(({ kind, status }) => [kind, status]), [["move_local", "rejected"], ["defend", "applied"]]);
  assert.equal(rules("dodge").length, 1);
});

test("confirming a held fallback preserves the opening skill's mana rejection", (t) => {
  const { store, ctx, combat, rules } = combatTable(t);
  const caster = makeSheet("bea", "Bea");
  store.record({ type: "set_sheet", playerId: caster.id, sheet: {
    ...caster, jobSkills: ["proyectil_arcano"], mp: 0, maxMp: 3,
  } }, ctx);
  const run = (turn: number, intents: TurnPlanIntent[], heldDeclarations?: PlanExecutionResult["heldDeclarations"], confirmHeld?: string) =>
    executeTurnPlan({ runId: ctx.sessionId, turn, sequence: store.read().at(-1)!.seq,
      inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
    }, store, ctx, { heldDeclarations, waitForHeldConfirmation: true, confirmHeld });
  const open = run(1, [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: "Ataco al centinela" },
    { id: "spell", actor: "bea", kind: "skill", abilityId: "proyectil_arcano", targetId: "guard", span: "Lanzo Proyectil arcano" },
    { id: "dodge", actor: "bea", kind: "defend", span: "Si no, esquivo", fallbackFor: { intentId: "spell", onRejection: ["insufficient_mp"] } },
  ]);
  assert.equal(open.results.find(({ intentId }) => intentId === "spell")?.rejection?.code, "insufficient_mp");
  assert.equal(open.heldDeclarations?.[0].intent.id, "dodge");
  assert.equal(combat()?.actor, "bea");
  const confirmed = run(2, [], open.heldDeclarations, "bea");
  assert.equal(confirmed.results.find(({ intentId }) => intentId === "held:1:dodge")?.status, "applied");
  assert.equal(rules("dodge").length, 1);
});

for (const hold of [
  "Sigo pegada a Bea.", "Me quedo junto a Bea.", "No me muevo de al lado de Bea.",
  "Me quedo plantada al lado de Bea para que no la vuelva a tirar.",
]) test(`keeping position is free: ${hold}`, async (t) => {
  const { store, ctx, state } = combatTable(t);
  const attack = "Tiro un tajo al centinela.";
  const cover = "Cubro a Bea con el escudo.";
  const intents: TurnPlanIntent[] = [
    { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: attack },
    { id: "hold", actor: "ana", kind: "support", supportAction: "position", targetId: "bea", span: hold },
    { id: "cover", actor: "ana", kind: "support", supportAction: "cover", targetId: "bea", span: cover },
  ];
  const inputs = [{ seat: "ana", text: [attack, hold, cover].join(" ") }];
  const before = store.read();
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: before, inputs });
  assert.equal(plan.intents.find(({ id }) => id === "hold")?.supportAction, "position");
  const execution = executeTurnPlan({ ...plan, intents }, store, ctx);
  const position = execution.results.find(({ intentId }) => intentId === "hold");
  assert.equal(position?.status, "applied");
  assert.equal(position.spentAction, false);
  assert.deepEqual(position.eventSeqs, []);
  assert.equal(execution.results.find(({ intentId }) => intentId === "cover")?.rejection?.code, "action_budget_exhausted");
  const coverRejection = execution.results.find(({ intentId }) => intentId === "cover")!.rejection!;
  const legacy = { ...execution, results: execution.results.map((result) => result === position
    ? { ...result, status: "rejected" as const, rejection: coverRejection } : result) };
  const replayed = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId,
    execution: legacy, delivered: [] });
  assert.deepEqual(replayed.beats.find(({ ref }) => ref === "r:hold")?.localActions, [{ actor: "Ana", declaration: hold }]);
  assert.equal(replayed.beats.find(({ ref }) => ref === "r:hold")?.kind, "event");
});

for (const cover of ["Me quedo al lado de Bea para cubrirla.", "Cubro a Bea sin moverme.", "La protejo."]) {
  test(`declared protection is not free positioning: ${cover}`, async (t) => {
    const { store, ctx, state } = combatTable(t);
    const attack = "Tiro un tajo al centinela.";
    const plan = await planTurn({ async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "strike", actor: "ana", kind: "attack", targetId: "guard", span: attack },
        { id: "cover", actor: "ana", kind: "support", supportAction: "cover", targetId: "bea", span: cover },
      ] } }] };
    } }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
      inputs: [{ seat: "ana", text: `${attack} ${cover}` }] });
    assert.equal(plan.intents[1].supportAction, "cover");
    const execution = executeTurnPlan(plan, store, ctx);
    assert.equal(execution.results.find(({ intentId }) => intentId === "cover")?.rejection?.code, "action_budget_exhausted");
  });
}

test("a shout to an ally alongside an attack never enters NPC dialogue", async (t) => {
  const { store, ctx, state } = combatTable(t);
  const attack = "Ataco al centinela.";
  const shout = "¡Aguantá, Bea, ya te cubro!";
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: attack },
        { id: "shout", actor: "ana", kind: "talk", dialogueKind: "callout", targetId: "bea", span: shout },
      ] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: `${attack} ${shout}` }] });
  assert.equal(plan.intents[1].kind, "callout");
  const execution = executeTurnPlan(plan, store, ctx);
  const result = execution.results.find(({ intentId }) => intentId === "shout");
  assert.deepEqual(result && [result.status, result.spentAction, result.eventSeqs], ["applied", false, []]);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const beat = outcome.beats.find(({ quote }) => quote === shout);
  assert.deepEqual(beat?.playerCallout, { speaker: "Ana", target: "Bea", mode: "shout" });
  assert.ok(renderSceneOutcome(outcome).includes(`«${shout}»`));
});

test("an absent NPC's rejected shout is not recovered as an ally callout", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes.find(({ id }) => id === "inside")!.npcIds = [];
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  play("ana", { kind: "travel", routeId: "enter_travel" }, "Entro al dique");
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  const shout = "¡Sereno, trabá la puerta!";
  const execution = play("ana", { kind: "talk", dialogueKind: "callout", npcId: "guard" }, shout);
  assert.equal(execution.results[0].rejection?.code, "invalid_target");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(!outcome.beats.some(({ quote, playerCallout }) => quote === shout || playerCallout));
});

test("a shouted demand alongside an attack is a free callout, not an intimidation check", async (t) => {
  const { store, ctx, state } = combatTable(t);
  const attack = "Le clavo la espada al centinela";
  const callout = "¡Si hablás, decinos qué querés antes de que te bajemos!";
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: attack },
        { id: "shout", actor: "ana", kind: "talk", npcId: "guard", span: callout,
          dialogueKind: attempts++ === 0 ? "threat" : "callout" },
      ] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: `${attack}, gritándole: "${callout}"` }] });
  assert.equal(plan.intents[1].dialogueKind, "callout");
  const execution = executeTurnPlan(plan, store, ctx);
  assert.ok(execution.results.some(({ intentId, status, spentAction }) =>
    intentId === "shout" && status === "applied" && !spentAction));
});

test("a rogue's flank-and-stab declaration is not downgraded by its trailing permission question", async (t) => {
  const { store, ctx, state } = combatTable(t);
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), jobSkills: ["golpe_en_las_sombras"], mp: 2, maxMp: 2,
  } }, ctx);
  const strike = "Rodeo al centinela para quedar a su espalda y le clavo la daga.";
  const question = "¿Puedo hacer el ataque furtivo?";
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      const intent = { id: "strike", actor: "bea", targetId: "guard", span: strike };
      const skill = attempts++ > 0;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: skill
        ? { intents: [{ ...intent, kind: "skill", abilityId: "golpe_en_las_sombras" }],
          declarations: [{ actor: "bea", span: strike, kind: "skill", abilityId: "golpe_en_las_sombras" }] }
        : { intents: [{ ...intent, kind: "attack" }, { id: "question", actor: "bea", kind: "query", span: question }],
          declarations: [{ actor: "bea", span: strike, kind: "attack" }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "bea", text: `${strike} ${question}` }] });
  assert.deepEqual(planned.intents.map(({ kind, abilityId }) => [kind, abilityId]), [["skill", "golpe_en_las_sombras"]]);
});

test("a rogue can circle scenery without declaring a flank", async (t) => {
  const { store, ctx, state } = combatTable(t);
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), jobSkills: ["golpe_en_las_sombras"], mp: 2, maxMp: 2,
  } }, ctx);
  const span = "Rodeo el barril y ataco al centinela de frente.";
  const planned = await planTurn({ async generate() {
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
      intents: [{ id: "strike", actor: "bea", targetId: "guard", span, kind: "attack" }],
      declarations: [{ actor: "bea", span, kind: "attack" }],
    } }] };
  } }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "bea", text: span }] });
  assert.equal(planned.intents[0].kind, "attack");
});

test("a standalone sneak attack needs an explicit weapon-or-profession declaration", async (t) => {
  const { store, ctx, state } = combatTable(t);
  const rogue = makeSheet("bea", "Bea");
  store.record({ type: "set_sheet", playerId: rogue.id, sheet: {
    ...rogue, jobSkills: ["golpe_en_las_sombras"], mp: 3, maxMp: 3,
  } }, ctx);
  const span = "Ataque furtivo";
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      const intent = { id: "strike", actor: "bea", targetId: "guard", span };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: attempts++ === 0
        ? { intents: [{ ...intent, kind: "attack" }] }
        : { intents: [{ ...intent, kind: "skill", abilityId: "golpe_en_las_sombras" }],
          declarations: [{ actor: "bea", span, kind: "skill", abilityId: "golpe_en_las_sombras" }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "bea", text: span }] });
  assert.equal(planned.intents[0].abilityId, "golpe_en_las_sombras");
  assert.equal(attempts, 2);
});

test("a nonlethal Embestida narrates the committed knockdown", (t) => {
  const { store, ctx, state, play, rules } = positionedCombat(t, { guardDef: 1 });
  store.record({ type: "set_sheet", playerId: "ana", sheet: {
    ...makeSheet("ana", "Ana"), jobSkills: ["embestida"], mp: 3, maxMp: 3,
  } }, ctx);
  const execution = play("ana", { kind: "skill", abilityId: "embestida", targetId: "guard" }, "Uso Embestida sobre el centinela.");
  const hit = rules("act").find(({ payload }) => payload.args.presetId === "embestida");
  assert.ok(hit);
  const outcome = hit.payload.outcome as { targetDowned: boolean; effects: { stat: string; value: unknown }[] };
  assert.equal(outcome.targetDowned, false);
  assert.ok(outcome.effects.some(({ stat, value }) => stat === "condition" && value === "derribado"));
  const scene = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.match(renderSceneOutcome(scene), /recibe el ataque de Ana y queda en el suelo/iu);
});

test("declining a named profession ability does not discard the player's other action", async (t) => {
  const { store, ctx } = combatTable(t);
  const rogue = makeSheet("bea", "Bea");
  store.record({ type: "set_sheet", playerId: rogue.id, sheet: {
    ...rogue, jobSkills: ["golpe_en_las_sombras"], mp: 3, maxMp: 3,
  } }, ctx);
  const events = store.read();
  const span = "Le pego con la daga";
  const planned = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "strike", actor: "bea", targetId: "guard", kind: "attack", span },
      ], declarations: [{ actor: "bea", kind: "attack", span }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events,
    inputs: [{ seat: "bea", text: `No voy a usar Golpe en las sombras. ${span}.` }] });
  assert.equal(planned.intents[0].kind, "attack");
});

test("a visible creature's gaze question cannot be answered without its committed Perception check", async (t) => {
  const { store, ctx, state, rules } = combatTable(t);
  const span = "¿Está mirando al grupo o a la puerta?";
  const question = { id: "gaze", actor: "ana", targetId: "guard", kind: "scene_question", span,
    questionOutcome: { status: "visible", description: "Tiene la vista puesta en la puerta." } };
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      const intents = attempts++ === 0 ? [question] : [
        { id: "look", actor: "ana", targetId: "guard", kind: "improvise", quickLook: true, span,
          improvisation: { id: "read_gaze", name: "Seguir la mirada", target: "any", roll: "check", stat: "PER", skill: "percibir", difficulty: "media" } },
        { ...question, findingFromIntentId: "look" },
      ];
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: span }] });
  assert.equal(attempts, 2);
  executeTurnPlan(planned, store, ctx);
  assert.equal(rules("improvise").filter(({ payload }) => payload.args.targetId === "guard").length, 1);
});

test("a hero can ask an ally about an NPC's gaze without asking the DM to resolve it", async (t) => {
  const { store, ctx, state, rules } = combatTable(t);
  const span = "Bea, ¿hacia dónde mira el centinela?";
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "gaze", actor: "ana", targetId: "bea", kind: "callout", calloutMode: "ask", span },
      ] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: span }] });
  assert.equal(attempts, 1);
  const execution = executeTurnPlan(planned, store, ctx);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(rules("improvise").length, 0);
});

test("a callout aimed at an NPC cannot satisfy an ally's gaze question", async (t) => {
  const { store, ctx, state } = combatTable(t);
  const span = "Bea, ¿hacia dónde mira el centinela?";
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      const targetId = attempts++ === 0 ? "guard" : "bea";
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "gaze", actor: "ana", targetId, kind: "callout", calloutMode: "ask", span },
      ] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: span }] });
  assert.equal(attempts, 2);
  assert.equal(planned.intents[0].targetId, "bea");
});

test("an absent creature's gaze can be unknown without dropping a separate declared action", async (t) => {
  const { store, ctx, state, rules } = combatTable(t);
  const span = "¿Hacia dónde mira el dragón?";
  const action = "Ataco al centinela.";
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "gaze", actor: "ana", kind: "scene_question", span,
          questionOutcome: { status: "unknown", reason: "No hay ningún dragón a la vista." } },
        { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: action },
      ] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: `${span} ${action}` }] });
  assert.equal(attempts, 1);
  assert.deepEqual(planned.intents.map(({ id }) => id), ["gaze", "attack"]);
  const execution = executeTurnPlan(planned, store, ctx);
  assert.ok(rules("act").some(({ payload }) => payload.args.actorId === "ana" && payload.args.targetId === "guard"));
  assert.equal(rules("improvise").length, 0);
  const story = renderSceneOutcome(buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId,
    execution, delivered: [] }));
  assert.match(story, /No hay ningún dragón a la vista/u);
});

test("a named sneak attack retains its profession ability and takes one action on its hero's first initiative turn", async (t) => {
  const { store, ctx, combat, rules } = combatTable(t);
  const rogue = makeSheet("bea", "Bea");
  store.record({ type: "set_sheet", playerId: rogue.id, sheet: {
    ...rogue, jobSkills: ["golpe_en_las_sombras"], mp: 3, maxMp: 3,
  } }, ctx);
  const span = "Me meto por su costado y le clavo la daga. Ataque furtivo.";
  const events = store.read();
  let attempts = 0;
  const planned = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "strike", actor: "bea", targetId: "guard", span, ...(attempts++ === 0
          ? { kind: "attack" } : { kind: "skill", abilityId: "golpe_en_las_sombras" }) },
      ], declarations: [{ actor: "bea", span, kind: "skill", abilityId: "golpe_en_las_sombras" }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs: [{ seat: "bea", text: span }] });
  assert.equal(attempts, 2);
  const opening = executeTurnPlan(planned, store, ctx);
  assert.match(opening.results[0].deferredAttack!, /prepara/iu);
  assert.equal(rules("act").filter(({ payload }) => payload.args.actorId === "bea").length, 0);
  assert.equal(combat()?.actor, "ana");
  const pass = "Cedo mi turno.";
  const resumed = executeTurnPlan({ ...planned, turn: 2, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: pass }],
    intents: [{ id: "pass", actor: "ana", kind: "pass_turn", span: pass }] },
    store, ctx, { heldDeclarations: opening.heldDeclarations });
  assert.ok(resumed.results.some(({ actor, spentAction }) => actor === "bea" && spentAction));
  const strikes = rules("act").filter(({ payload }) => payload.args.actorId === "bea");
  assert.deepEqual(strikes.map(({ payload }) => [payload.args.presetId, payload.args.targetId]), [["golpe_en_las_sombras", "guard"]]);
  const turn = store.read().filter(({ type, seq }) => type === "turn_started" && seq < strikes[0].seq).at(-1);
  assert.ok(turn?.type === "turn_started" && turn.payload.actor === "bea" && turn.payload.round === 1);
});

test("an attack declared before initiative resolves in round 1 after the heroes ahead of it act in the same plan", (t) => {
  const { store, ctx, rules } = combatTable(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "bea", text: "Te ataco con mi mandoble" }, { seat: "ana", text: "Yo también lo ataco" }],
    intents: [
      { id: "i1", actor: "bea", span: "Te ataco con mi mandoble", kind: "attack", targetId: "guard" },
      { id: "i2", actor: "ana", span: "Yo también lo ataco", kind: "attack", targetId: "guard" },
    ],
  }, store, ctx, { manualRolls: false });
  const heroes = rules("act").filter(({ payload }) => payload.args.actorId !== "guard");
  assert.deepEqual(heroes.map(({ payload }) => payload.args.actorId), ["ana", "bea"]);
  assert.deepEqual(execution.results.map(({ actor, status }) => [actor, status]), [["bea", "applied"], ["ana", "applied"], ["bea", "applied"]]);
  assert.ok(Math.min(...execution.results[2].eventSeqs) > Math.max(...execution.results[1].eventSeqs));
  assert.deepEqual(execution.heldDeclarations, []);
});

test("an attack declared in the plan that opened combat by a hero later in initiative is held, not rejected", (t) => {
  const { store, ctx, rules } = combatTable(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Lo ataco" }, { seat: "bea", text: "Yo también, con el mandoble" }],
    intents: [
      { id: "i1", actor: "ana", span: "Lo ataco", kind: "attack", targetId: "guard" },
      { id: "i2", actor: "bea", span: "Yo también, con el mandoble", kind: "attack", targetId: "guard" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.ok(execution.results.every(({ status }) => status === "applied"), JSON.stringify(execution.results.map(({ rejection }) => rejection)));
  assert.deepEqual(rules("act").filter(({ payload }) => payload.args.actorId !== "guard").map(({ payload }) => payload.args.actorId),
    ["ana", "bea"]);
  assert.deepEqual(execution.heldDeclarations, []);
});

test("two pending attacks are adjudicated on initiative without giving the hero a second primary action", (t) => {
  const { store, ctx, rules, combat } = combatTable(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "bea", text: "Lo ataco y después le pego otra vez" }],
    intents: [
      { id: "i1", actor: "bea", span: "Lo ataco", kind: "attack", targetId: "guard" },
      { id: "i2", actor: "bea", span: "le pego otra vez", kind: "attack", targetId: "guard" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.heldDeclarations?.map(({ intent }) => intent.id), ["i1", "i2"]);
  assert.equal(rules("act").some(({ payload }) => payload.args.actorId === "bea"), false);
  assert.equal(combat()?.actor, "ana");
  const resumed = executeTurnPlan({
    runId: "run_1", turn: 2, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Paso turno" }],
    intents: [{ id: "pass", actor: "ana", span: "Paso turno", kind: "pass_turn" }],
  }, store, ctx, { heldDeclarations: execution.heldDeclarations });
  assert.equal(resumed.results.find(({ intentId }) => intentId === "held:1:i2")?.rejection?.code, "action_budget_exhausted");
  assert.equal(rules("act").filter(({ payload }) => payload.args.actorId === "bea").length, 1);
});

test("an attack declared in the opening plan at a foe outside the fight is rejected, not held", (t) => {
  const { store, ctx, rules } = combatTable(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Lo ataco" }, { seat: "bea", text: "Ataco al fantasma, si no, al guardia" }],
    intents: [
      { id: "i1", actor: "ana", span: "Lo ataco", kind: "attack", targetId: "guard" },
      { id: "i2", actor: "bea", span: "Ataco al fantasma", kind: "attack", targetId: "ghost" },
      { id: "i3", actor: "bea", span: "al guardia", kind: "attack", targetId: "guard" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.equal(execution.results[1].rejection?.code, "invalid_target");
  assert.equal(execution.results[2].status, "applied", JSON.stringify(execution.results[2].rejection));
  assert.equal(rules("act").find(({ payload }) => payload.args.actorId === "bea")?.payload.args.targetId, "guard");
});

test("a held attack that no longer fits still tells the turns that led to it", (t) => {
  const { store, ctx, play } = combatTable(t);
  const opening = play("bea", { kind: "attack", targetId: "guard" });
  const heldDeclarations = opening.heldDeclarations!.map((held) => ({ ...held, intent: { ...held.intent, targetId: "ghost" } }));
  const execution = executeTurnPlan({
    runId: "run_1", turn: 2, sequence: store.read().at(-1)!.seq, inputs: [{ seat: "ana", text: "Lo ataco" }],
    intents: [{ id: "i1", actor: "ana", span: "Lo ataco", kind: "attack", targetId: "guard" }],
  }, store, ctx, { manualRolls: false, heldDeclarations });
  const held = execution.results.find(({ actor }) => actor === "bea");
  assert.equal(held?.status, "rejected");
  const beaTurn = store.read().find((event) => event.type === "turn_started" && event.payload.actor === "bea")!;
  assert.ok(execution.combatSeqs?.includes(beaTurn.seq), "the turns before the rejected held attack stay narrated");
  assert.deepEqual(held?.eventSeqs, []);
});

for (const partial of [false, true]) {
  test(`a job proof route pays the arriving heroes after a ${partial ? "partial" : "full"} retreat`, (t) => {
    const kit = sluiceKit();
    const topology = kit.kit.topologies[0];
    const route = topology.routes.find(({ id }) => id === "enter_travel")!;
    route.crossing = "El grupo vuelve con el plano.";
    topology.jobRewards = [{ id: "survey", routeIds: [route.id], npcId: "harbormaster", amount: 25, proof: "el plano" }];
    kit.kit.npcs.push({ ...kit.kit.npcs[0], id: "harbormaster", name: "Capitana", offers: [] });
    topology.scenes[1].npcIds.push("harbormaster");
    const { store, ctx, state, play, combat } = combatTable(t, 12, kit);
    play("ana", { kind: "attack", targetId: "guard" });
    const escaping = combat()!.actor!;
    const staying = escaping === "ana" ? "bea" : "ana";
    play(escaping, { kind: "flee", exitId: route.id });
    assert.ok(state().sessions.get(ctx.sessionId)?.escapePositions?.has(escaping));
    if (partial) {
      store.record({ type: "set_sheet", playerId: staying,
        sheet: { ...makeSheet(staying, staying), hp: 0, caido: true } }, ctx);
      play(staying, { kind: "query", question: "¿Cuántos PV tengo?" });
    } else {
      for (let i = 0; combat() && i < 20; i++) play(combat()!.actor!, { kind: "flee", exitId: route.id });
    }
    assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
    assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 1);
    const arrival = store.read().find(({ type }) => type === "scene_traveled");
    assert.ok(arrival?.type === "scene_traveled");
    for (const id of [escaping, staying]) {
      assert.equal(state().party.get(id)?.inventory.get("coins"),
        partial ? id === escaping ? 25 : undefined : id === arrival.payload.cause.sourceId ? 13 : 12);
    }
  });
}

test("a paid job reads as closed in the Brain's context when the party returns to its scene", (t) => {
  const kit = sluiceKit();
  const topology = kit.kit.topologies[0];
  topology.routes.find(({ id }) => id === "enter_travel")!.crossing = "El grupo vuelve con el plano.";
  topology.jobRewards = [{ id: "survey", routeIds: ["enter_travel"], npcId: "harbormaster", amount: 25, proof: "el plano" }];
  kit.kit.npcs.push({ ...kit.kit.npcs[0], id: "harbormaster", name: "Capitana", offers: [] });
  topology.scenes[1].npcIds.push("harbormaster");
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const jobs = () => buildPlanContext(state(), store.read(), ctx.sessionId, []).jobs;
  assert.deepEqual(jobs(), [{ id: "survey", sceneIds: ["yard"], payerId: "harbormaster", proof: "el plano", status: "open" }]);

  play("ana", { kind: "travel", routeId: "enter_travel" });
  play("ana", { kind: "travel", routeId: "back" });
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "yard");
  assert.deepEqual(jobs(), [{
    id: "survey", sceneIds: ["yard"], payerId: "harbormaster", proof: "el plano", status: "paid",
    paid: { presenter: "Ana", recipient: "centinela", amount: 25, proof: "el plano" },
  }]);
  play("ana", { kind: "travel", routeId: "enter_travel" });
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 1);
});

function economyKit() {
  const kit = sluiceKit();
  const topology = kit.kit.topologies[0];
  for (const route of topology.routes.filter(({ id }) => id === "enter_travel" || id === "talk")) route.crossing = "El grupo vuelve con el plano.";
  topology.jobRewards = [{ id: "survey", routeIds: ["enter_travel", "talk"], npcId: "harbormaster", amount: 25, proof: "el plano" }];
  kit.kit.npcs.push({ ...kit.kit.npcs[0], id: "harbormaster", name: "Capitana", archetype: "Mercader", offers: [],
    wares: [{ id: "racion", name: "ración de viaje", price: 2 }, { id: "soga", name: "soga de cáñamo", price: 1 }] });
  topology.scenes[0].npcIds.push("harbormaster");
  topology.scenes[1].npcIds.push("harbormaster");
  return kit;
}

const outcomeText = (store: SqliteCanonLog, ctx: { sessionId: string }, execution: PlanExecutionResult) =>
  renderSceneOutcome(buildSceneOutcome({ events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId,
    execution, delivered: [] }));

test("a hero buys a ware at its kit price from their own coins, and hears the price when short", (t) => {
  const { store, ctx, state, play } = combatTable(t, 12, economyKit());
  const sheet = makeSheet("ana", "Ana");
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...sheet, inventory: { ...sheet.inventory, coins: 0 } } }, ctx);
  store.record({ type: "set_inventory", playerId: "ana", itemId: "coins", quantity: 5 }, ctx);
  const merchant = buildPlanContext(state(), store.read(), ctx.sessionId, []).scene?.npcs.find(({ id }) => id === "harbormaster");
  assert.deepEqual(merchant?.wares, [{ id: "racion", name: "ración de viaje", price: 2 }, { id: "soga", name: "soga de cáñamo", price: 1 }]);
  assert.equal(buildPlanContext(state(), store.read(), ctx.sessionId, []).party.find(({ id }) => id === "ana")?.coins, 5);

  const bought = play("ana", { kind: "buy", npcId: "harbormaster", wareId: "racion", quantity: 2 }, "Le compro dos raciones");
  assert.equal(bought.results[0].status, "applied", JSON.stringify(bought.results[0].rejection));
  assert.equal(state().party.get("ana")?.inventory.get("coins"), 1);
  assert.equal(state().party.get("ana")?.inventory.get("racion"), 2);
  assert.match(outcomeText(store, ctx, bought), /Ana le compra ración de viaje × 2 a mercader y paga 4 po\./);

  const short = play("ana", { kind: "buy", npcId: "harbormaster", wareId: "racion" }, "Y otra ración");
  assert.equal(short.results[0].rejection?.code, "missing_item");
  assert.equal(state().party.get("ana")?.inventory.get("coins"), 1);
  assert.match(outcomeText(store, ctx, short), /no puede pagar ración de viaje: cuesta 2 po y tiene 1 po/);
  assert.throws(() => store.record({ type: "buy_ware", sceneId: "yard", npcId: "harbormaster", playerId: "ana", wareId: "racion",
    quantity: 1, cause: { sourceId: "ana" } }, ctx), /Not enough coins/);
});

test("claiming a job's pay tells the table why while it is unfinished, then pays it once it is done in canon", (t) => {
  const { store, ctx, state, play } = combatTable(t, 12, economyKit());
  const early = play("ana", { kind: "claim_reward", npcId: "harbormaster", jobId: "survey" }, "Le muestro un plano falso y le pido la paga");
  assert.equal(early.results[0].status, "rejected");
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 0);
  assert.match(outcomeText(store, ctx, early), /Ana: todavía no hay paga, porque mercader paga cuando el encargo quede cumplido y le presenten el plano, y todavía no lo está\./);

  const deal = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" }, "Le demostramos que el dique está firme");
  assert.equal(deal.results[0].status, "applied", JSON.stringify(deal.results[0].rejection));
  const paid = play("bea", { kind: "claim_reward", npcId: "harbormaster", jobId: "survey" }, "Le damos el plano a la capitana");
  assert.equal(paid.results[0].status, "applied", JSON.stringify(paid.results[0].rejection));
  assert.equal(state().party.get("ana")?.inventory.get("coins"), 12);
  assert.equal(state().party.get("bea")?.inventory.get("coins"), 13);
  assert.match(outcomeText(store, ctx, paid), /Bea presenta el plano; .* paga 25 po: 12 po para cada integrante y 1 po más para Bea\./);

  const again = play("ana", { kind: "claim_reward", npcId: "harbormaster", jobId: "survey" }, "¿Y nuestra paga?");
  assert.match(outcomeText(store, ctx, again), /Ana: no hay otra paga, porque mercader ya pagó ese encargo/);
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 1);
});

test("a successful theft hands the thief what the NPC carries, after a manual roll too", (t) => {
  const kit = economyKit();
  kit.kit.npcs.find(({ id }) => id === "harbormaster")!.loot = [{ kind: "coins", amount: 30 }];
  const { store, ctx, state } = combatTable(t, 12, kit);
  const plan: TurnPlan = {
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq, inputs: [{ seat: "bea", text: "Le arranco la bolsa de oro" }],
    intents: [{ id: "i1", actor: "bea", span: "Le arranco la bolsa de oro", kind: "improvise", targetId: "harbormaster", steal: true,
      improvisation: { id: "arrancar_la_bolsa", name: "Arrancar la bolsa", target: "any", roll: "check", stat: "FUE", difficulty: "media" } }],
  };
  const asked = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.ok(asked.pendingRoll);
  const done = executeTurnPlan(plan, store, ctx, { manualRolls: true, existingResults: asked.results,
    resumedRoll: { rollId: asked.pendingRoll.rollId, answer: { faces: [20] } } });
  assert.equal(done.results[0].status, "applied");
  assert.equal(state().party.get("bea")?.inventory.get("coins"), 30);
  assert.match(outcomeText(store, ctx, done), /Bea le quita a mercader lo que lleva encima: 30 monedas\./);

  const twice = executeTurnPlan({ ...plan, turn: 2, sequence: store.read().at(-1)!.seq,
    intents: [{ ...plan.intents[0], improvisation: { id: "arrancar_la_bolsa", name: "Arrancar la bolsa", target: "any", roll: "none" } }],
  }, store, ctx, { manualRolls: false });
  assert.equal(state().party.get("bea")?.inventory.get("coins"), 30);
  assert.equal(twice.results[0].stoleNothingFrom, "harbormaster");
});

test("a theft that succeeds on an NPC carrying nothing tells the table so", (t) => {
  const { store, ctx, play } = combatTable(t, 12, economyKit());
  const robbed = play("ana", { kind: "improvise", targetId: "harbormaster", steal: true,
    improvisation: { id: "vaciar_bolsillos", name: "Vaciarle los bolsillos", target: "any", roll: "none" } }, "Le vacío los bolsillos");
  assert.equal(robbed.results[0].stoleNothingFrom, "harbormaster");
  assert.equal(store.read().some(({ type }) => type === "npc_robbed"), false);
  assert.match(outcomeText(store, ctx, robbed), /Ana no encuentra monedas ni nada de valor encima de mercader\./);
});

test("a hero's character-sheet coins count toward a purchase and are spent with it", (t) => {
  const { store, ctx, state, play } = combatTable(t, 12, economyKit());
  const sheet = makeSheet("ana", "Ana");
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...sheet, inventory: { ...sheet.inventory, coins: 3 } } }, ctx);
  store.record({ type: "set_inventory", playerId: "ana", itemId: "coins", quantity: 1 }, ctx);
  assert.equal(buildPlanContext(state(), store.read(), ctx.sessionId, []).party.find(({ id }) => id === "ana")?.coins, 4);

  const bought = play("ana", { kind: "buy", npcId: "harbormaster", wareId: "racion" }, "Le compro una ración");
  assert.equal(bought.results[0].status, "applied", JSON.stringify(bought.results[0].rejection));
  assert.equal(state().party.get("ana")?.inventory.get("coins"), 2);
  assert.equal(state().party.get("ana")?.inventory.get("racion"), 1);
  assert.equal(d20Canon(state(), store.read(), ctx.sessionId).party.find(({ id }) => id === "ana")?.inventory.coins, 2);
});

test("a job claim made to someone who does not pay it names the real payer and pays nothing", (t) => {
  const { store, ctx, play } = combatTable(t, 12, economyKit());
  play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" }, "Le demostramos que el dique está firme");
  const wrong = play("ana", { kind: "claim_reward", npcId: "guard", jobId: "survey" }, "Le pido la paga al centinela");
  assert.equal(wrong.results[0].rejection?.code, "invalid_target");
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 0);
  assert.match(outcomeText(store, ctx, wrong), /no paga ese encargo, lo paga mercader/);
});

test("a theft attempted during combat is refused before any roll", (t) => {
  const kit = economyKit();
  kit.kit.npcs.find(({ id }) => id === "harbormaster")!.loot = [{ kind: "coins", amount: 30 }];
  const { store, play, combat } = combatTable(t, 12, kit);
  play("ana", { kind: "attack", targetId: "guard" }, "Ataco al centinela");
  assert.ok(combat());
  const thief = combat()!.actor!;
  const robbed = play(thief, { kind: "improvise", targetId: "harbormaster", steal: true,
    improvisation: { id: "arrancar_la_bolsa", name: "Arrancar la bolsa", target: "any", roll: "check", stat: "FUE", difficulty: "media" } },
  "Le arranco la bolsa");
  assert.equal(robbed.results[0].rejection?.code, "combat_restriction");
  assert.equal(store.read().some(({ type }) => type === "npc_robbed"), false);
});

test("a held opening attack asks for its manual roll on its hero's turn and resumes", (t) => {
  const { store, ctx, rules } = combatTable(t);
  const plan = (turn: number, actor: string, text: string): TurnPlan => ({
    runId: "run_1", turn, sequence: store.read().at(-1)!.seq, inputs: [{ seat: actor, text }],
    intents: [{ id: "i1", actor, span: text, kind: "attack", targetId: "guard" }],
  });
  const opening = executeTurnPlan(plan(1, "bea", "Te ataco con mi mandoble"), store, ctx, { manualRolls: true });
  assert.equal(opening.pendingRoll, undefined);
  const anaTurn = plan(2, "ana", "Lo ataco");
  let done = executeTurnPlan(anaTurn, store, ctx, { manualRolls: true, heldDeclarations: opening.heldDeclarations });
  const rollers: string[] = [];
  for (let i = 0; done.pendingRoll && i < 10; i++) {
    rollers.push(done.pendingRoll.playerId);
    done = executeTurnPlan(anaTurn, store, ctx, {
      manualRolls: true, heldDeclarations: opening.heldDeclarations, existingResults: done.results,
      resumedRoll: { rollId: done.pendingRoll.rollId },
    });
  }
  assert.equal(done.pendingRoll, undefined);
  assert.deepEqual([...new Set(rollers)], ["ana", "bea"]);
  assert.deepEqual(done.results.map(({ actor, status }) => [actor, status]), [["ana", "applied"], ["bea", "applied"]]);
  assert.ok(rules("act").some(({ payload }) => payload.args.actorId === "bea"));
});

test("sealing a combatant's deal ends the fight without another attack or victory rewards", (t) => {
  const { store, ctx, state, play, combat, rules } = combatTable(t);
  play("ana", { kind: "attack", targetId: "guard" });
  const before = rules("act").length;
  const execution = play(combat()!.actor!, { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" });
  assert.equal(execution.results[0].status, "applied");
  assert.equal(combat(), undefined);
  assert.equal(rules("act").length, before);
  assert.equal(store.read().some(({ type }) => type === "xp_granted"), false);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(outcome.beats.some(({ fact }) => /trato.*combate/.test(fact)));
});

test("ending combat records recovery from combat fear and prone without clearing poison", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  play("ana", { kind: "attack", targetId: "guard" });
  const actor = combat()!.actor!;
  const sheet = makeSheet(actor, actor);
  store.record({ type: "set_sheet", playerId: actor, sheet: { ...sheet, conditions: [
    { kind: "asustado", sourceId: "guard" }, { kind: "derribado", sourceId: null },
    { kind: "envenenado", sourceId: null },
  ] } }, ctx);
  const seq = state().seq;
  play(actor, { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" });
  assert.equal(combat(), undefined);
  assert.deepEqual(state().party.get(actor)?.sheet.conditions, [{ kind: "envenenado", sourceId: null }]);
  assert.ok(store.read().some((event) => event.seq > seq && event.type === "sheet_set" && event.payload.playerId === actor));
  const [standing] = play(actor, { kind: "move_local", moveAction: "stand_up" }, "Me pongo de pie.").results;
  assert.equal(standing.status, "applied");
  assert.equal(standing.spentAction, false);
  assert.match(standing.summary ?? "", /se pone de pie/u);
});

test("a deal removes only its signer from a fight with two foes", (t) => {
  const kit = sluiceKit();
  kit.kit.npcs.push({ ...kit.kit.npcs[0], id: "backup", name: "Vigía", offers: [] });
  kit.kit.topologies[0].scenes[0].npcIds.push("backup");
  const { store, ctx, state, play, combat, rules } = combatTable(t, 12, kit);
  const record = (command: Parameters<typeof store.record>[0]) => store.record(command, ctx);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), hp: 100, maxHp: 100 } });
  }
  openEncounter(state, ctx.sessionId, ["guard", "backup"], record);
  advanceCombat(state, ctx.sessionId, record);
  const before = state().seq;
  play(combat()!.actor!, { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" });
  assert.equal(combat()?.order.find(({ id }) => id === "guard")?.active, false);
  assert.ok(!d20Canon(state(), store.read(), ctx.sessionId).combat.initiative.includes("guard"));
  assert.deepEqual(buildPlanContext(state(), store.read(), ctx.sessionId, []).combat.monsters?.map(({ id }) => id), ["backup"]);
  play(combat()!.actor!, { kind: "defend" });
  const enemies = rules("act").filter(({ seq }) => seq > before).map(({ payload }) => payload.args.actorId);
  assert.ok(enemies.includes("backup"));
  assert.ok(!enemies.includes("guard"));
});

test("a hero can approach a wounded NPC after sealing a ceasefire and re-engage without healing it", (t) => {
  const kit = sluiceKit();
  kit.kit.bosses = [{ ...loadDemoKitCampaign().kit.bosses[0], npcId: "guard" }];
  const { store, ctx, state, play, combat } = combatTable(t, 12, kit);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), hp: 100, maxHp: 100 } }, ctx);
  }
  play("ana", { kind: "attack", targetId: "guard" });
  const guard = () => state().sceneWorld!.actions.get(ctx.sessionId)!.monsters.get("guard")!;
  for (let i = 0; i < 5 && guard().hp === guard().maxHp; i++) {
    play(combat()!.actor!, { kind: "attack", targetId: "guard" });
  }
  const wounded = guard();
  assert.ok(wounded.hp > 0 && wounded.hp < wounded.maxHp);
  play(combat()!.actor!, { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" });
  assert.equal(combat(), undefined);
  assert.deepEqual(store.read().find(({ type }) => type === "combat_ended")?.payload, { reason: "truce" });

  const { results: [approach] } = play("ana", { kind: "move_local", targetId: "guard" }, "Me acerco al Sereno");
  assert.equal(approach.status, "applied", JSON.stringify(approach.rejection));
  assert.equal(approach.summary, "Ana se acerca a Sereno.");
  assert.ok(!d20Canon(state(), store.read(), ctx.sessionId).combat.monsters.some(({ id }) => id === "guard"));

  const reengagement = play("ana", { kind: "attack", targetId: "guard" });
  assert.equal(reengagement.results[0].status, "applied", JSON.stringify(reengagement.results[0].rejection));
  const starts = store.read().filter(({ type }) => type === "combat_started");
  assert.equal(starts.length, 2);
  const events = store.read().filter(({ seq }) => seq <= starts[1].seq);
  const reopened = replay(events, d20Ruleset);
  assert.equal(reopened.sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard")?.hp, wounded.hp);
  assert.equal(d20Canon(reopened, events, ctx.sessionId).combat.monsters.find(({ id }) => id === "guard")?.hp, wounded.hp);
});

for (const boss of loadDemoKitCampaign().kit.bosses) {
  test(`the selected boss stance ${boss.id} uses both authored moves and ordinary attacks`, (t) => {
    const kit = sluiceKit();
    kit.kit.bosses = [{ ...boss, npcId: "guard" }];
    const scene = kit.kit.topologies[0].scenes[0];
    scene.clocks!.push({ ...scene.clocks![0], id: "brecha_desbordada", name: "La brecha" });
    const { store, ctx, state, play, combat, rules, executions } = combatTable(t, 12, kit);
    for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
      store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), hp: 100, maxHp: 100 } }, ctx);
    }
    play("ana", { kind: "attack", targetId: "guard" });
    while ((combat()?.round ?? 10) < 3 && executions.length < 10) play(combat()!.actor!, { kind: "defend" });
    const beats = executions.flatMap((execution) => buildSceneOutcome({
      events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [],
    }).beats);
    const tactics = store.read().filter((event) => event.type === "boss_tactic_used");
    for (const { cue, tactic, effect } of boss.tactics) {
      assert.ok(beats.some(({ fact }) => fact.includes(cue) && fact.includes(tactic)), cue);
      const used = tactics.find(({ payload }) => payload.cue === cue)!;
      assert.equal(used.payload.effect.kind, effect?.kind);
      const after = replay(store.read().slice(0, used.seq), "pinned");
      const applied = used.payload.effect;
      if (applied.kind === "advance_clock") {
        assert.equal(projectScene(after, ctx.sessionId)?.clocks.get(applied.clockId)?.progress, 1);
      } else if (applied.kind === "push") {
        assert.equal(projectScene(after, ctx.sessionId)?.positions.get(applied.targetId), "lejos");
      } else {
        const sheet = after.party.get(applied.targetId)!.sheet as CharacterSheet;
        assert.ok(sheet.conditions.some(({ kind }) => kind === (applied.kind === "entangle" ? "derribado" : "asustado")));
      }
    }
    assert.ok(rules("act").some(({ payload }) => payload.args.actorId === "guard"));
  });
}

test("a standing escapee is named when the other hero falls", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  play("ana", { kind: "attack", targetId: "guard" });
  const escaping = combat()!.actor!;
  const staying = escaping === "ana" ? "bea" : "ana";
  const name = escaping === "ana" ? "Ana" : "Bea";
  const other = staying === "ana" ? "Ana" : "Bea";
  const flight = play(escaping, { kind: "flee", exitId: "enter_travel" });
  assert.ok(state().sessions.get(ctx.sessionId)?.escapePositions?.has(escaping));
  store.record({ type: "set_sheet", playerId: staying, sheet: { ...makeSheet(staying, other), hp: 0, caido: true } }, ctx);
  const ending = play(staying, { kind: "query", question: "¿Cuántos PV tengo?" });
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: ending, delivered: [] });
  assert.equal(combat(), undefined);
  assert.ok(outcome.beats.some(({ fact }) => fact.includes(`${name} escapó`) && fact.includes(`${other} cayó`)));
  assert.equal(outcome.beats.some(({ fact }) => fact.includes("el grupo cae")), false);
  assert.match(flight.results[0].summary ?? "", new RegExp(`${name} logra escapar`));
});

test("a second rescue attempt names the ally already out of the fight", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"], ["cai", "Caro"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const first = combat()!.actor!;
  const { carryId, allyName } = downedBeside(store, ctx, state, first);
  const flight = play(first, { kind: "flee", exitId: "enter_travel", carryId });
  assert.equal(flight.results[0].status, "applied");
  const firstOutcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: flight, delivered: [] });
  const second = combat()!.actor!;
  assert.notEqual(second, first);
  const execution = play(second, { kind: "flee", exitId: "enter_travel", carryId });
  assert.equal(execution.results[0].status, "rejected");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [],
    transcript: { narration: firstOutcome.beats.map(({ fact }) => ({ text: fact })) } });
  assert.match(outcome.beats.find(({ kind }) => kind === "rejected")?.requiredText ?? "",
    new RegExp(`${allyName} ya salió.*Sala de cadenas`));
});

test("an out-of-order feature transition names its authored prerequisite", (t) => {
  const { store, ctx, state, play } = combatTable(t);
  for (const action of [
    { kind: "interact", featureId: "door", transitionId: "open" },
    { kind: "stunt", stuntSource: { kind: "feature", id: "door", transitionId: "open" } },
  ] as const) {
    const execution = play("ana", action, "Empujo la puerta");
    const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
    assert.match(outcome.beats.find(({ kind }) => kind === "rejected")?.requiredText ?? "", /forzar la puerta/i);
  }
});

test("a feature refusal names the way into reach, and approaching it commits the movement", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!.zone = "cuerpo_a_cuerpo";
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const attempt = () => play("ana", { kind: "interact", featureId: "lantern", transitionId: "light" }, "Enciendo el farol");
  const blocked = attempt();
  assert.equal(blocked.results[0].rejection?.code, "out_of_range");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: blocked, delivered: [] });
  assert.match(outcome.beats.find(({ kind }) => kind === "rejected")?.requiredText ?? "", /Farol del patio.*distancia.*acercarse/i);
  assert.equal(play("ana", { kind: "move_local", targetId: "lantern" }, "Me acerco al farol").results[0].status, "applied");
  assert.equal(projectScene(state(), ctx.sessionId)?.positions.get("ana"), "cuerpo_a_cuerpo");
  assert.equal(attempt().results[0].status, "applied");
});

test("a narrative improvisation can target a reachable scene feature without changing canon state or opening combat", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!.zone = "cuerpo_a_cuerpo";
  const { state, ctx, play, combat, rules } = combatTable(t, 12, kit);
  const maneuver = {
    kind: "improvise", targetId: "lantern",
    improvisation: { id: "tap", name: "Dar unos golpecitos en el farol", target: "any", roll: "none" },
  } as const;
  assert.equal(play("ana", maneuver, "Doy unos golpecitos en el farol").results[0].rejection?.code, "out_of_range");
  assert.equal(play("ana", { kind: "move_local", targetId: "lantern" }).results[0].status, "applied");
  const before = projectScene(state(), ctx.sessionId)?.features.get("lantern")?.state;
  assert.equal(play("ana", maneuver, "Doy unos golpecitos en el farol").results[0].status, "applied");
  assert.equal(rules("improvise").at(-1)?.payload.args.targetId, "lantern");
  assert.equal(projectScene(state(), ctx.sessionId)?.features.get("lantern")?.state, before);
  assert.ok(!combat());
});

test("a feature improvisation is only a clarification choice when the hero can reach it", async (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!.zone = "cuerpo_a_cuerpo";
  const { store, ctx, play } = combatTable(t, 12, kit);
  const span = "Le doy unos golpecitos.";
  const options = ["lantern", "door"].map((targetId) => ({
    label: targetId === "lantern" ? "Al farol" : "A la puerta",
    intent: { id: targetId, kind: "improvise", actor: "ana", span, targetId,
      improvisation: { id: "tap", name: "Dar golpecitos", target: "any", roll: "none" } },
  }));
  const model: DmModel = { async generate() {
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
      intents: [], clarification: { seat: "ana", question: "¿A qué le das golpecitos?", options },
    } }] };
  } };
  const ask = () => {
    const events = store.read();
    return planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId,
      state: replay(events), events, inputs: [{ seat: "ana", text: span }] });
  };
  await assert.rejects(ask(), /Al farol.*fuera del alcance de Ana/u);
  assert.equal(play("ana", { kind: "move_local", targetId: "lantern" }).results[0].status, "applied");
  assert.deepEqual(pendingClarification(await ask())?.optionIntents, options.map(({ intent }) => intent));
});

test("a successful boost grants only the beneficiary reach to the specified feature", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!.zone = "cuerpo_a_cuerpo";
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const light = { kind: "interact", featureId: "lantern", transitionId: "light" } as const;
  const attempt = (actor: string) => play(actor, light, "Enciendo el farol").results[0];
  const span = "Alzo a Bea para que alcance el farol";
  const boost = (face: number) => {
    const plan = {
      runId: ctx.sessionId, turn: store.read().at(-1)!.seq, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: "ana", text: span }],
      intents: [{
        id: "lift", kind: "improvise", actor: "ana", span, targetId: "bea", reachFeatureId: "lantern",
        improvisation: { id: "lift", name: "Alzar a Bea", target: "ally", roll: "check", stat: "FUE", difficulty: "media" },
      }],
    } as const;
    const draft: TurnPlan = { ...plan, inputs: [...plan.inputs], intents: [...plan.intents] };
    const first = executeTurnPlan(draft, store, ctx, { manualRolls: true });
    assert.equal(first.pendingRoll?.playerId, "ana");
    return executeTurnPlan(draft, store, ctx, { manualRolls: true, existingResults: first.results,
      resumedRoll: { rollId: first.pendingRoll!.rollId, answer: { faces: [face] } } });
  };
  boost(2);
  assert.equal(attempt("bea").rejection?.code, "out_of_range");
  boost(18);
  assert.equal(attempt("ana").rejection?.code, "out_of_range");
  assert.equal(play("bea", { kind: "interact", featureId: "door", transitionId: "force" }, "Fuerzo la puerta").results[0].rejection?.code,
    "gate_closed");
  assert.equal(projectScene(state(), ctx.sessionId)?.positions.get("bea"), undefined, "a boost is not a move");
  assert.equal(attempt("bea").status, "applied");
});

test("a structured reach answer takes precedence over general help", (t) => {
  const kit = sluiceKit();
  const lantern = kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!;
  lantern.zone = "cuerpo_a_cuerpo";
  lantern.approach = "cruzar el patio hasta el farol";
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const execution = play("ana", { kind: "scene_question", reachQuestion: true, targetId: "lantern" },
    "¿Qué puedo hacer para acercarme al farol?");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.match(outcome.beats.find(({ ref }) => ref === "r:i1")?.confirmedResult ?? "", /cruzar el patio hasta el farol/);
});

test("a boost refused because the ally is down does not imply a spent action", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!.zone = "cuerpo_a_cuerpo";
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  store.record({ type: "set_sheet", playerId: "bea", sheet: { ...makeSheet("bea", "Bea"), hp: 0, caido: true } }, ctx);
  const execution = play("ana", {
    kind: "improvise", targetId: "bea", reachFeatureId: "lantern",
    improvisation: { id: "lift", name: "Alzar a Bea", target: "ally", roll: "check", stat: "FUE", difficulty: "media" },
  }, "Alzo a Bea para que alcance el farol");
  assert.equal(execution.results[0].rejection?.code, "invalid_target");
  assert.equal(execution.results[0].spentAction, false);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const refusal = outcome.beats.find(({ kind }) => kind === "rejected");
  assert.match(refusal?.requiredText ?? "", /Bea no está en condiciones/);
  assert.equal(refusal?.occupiedActors, undefined);
});

test("an NPC's repeated known answer confirms the canonical fact directly without re-quoting the speech", (t) => {
  const kit = sluiceKit();
  Object.assign(kit.kit.npcs[0], { answers: [{ id: "mechanism", topic: "Cómo abrir la compuerta",
    line: "Primero giren la manija de bronce." }] });
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  const ask = () => play("ana", { kind: "talk", npcId: "guard", dialogueKind: "known", answerId: "mechanism" },
    "Sereno, ¿cómo abrimos la compuerta?");
  const narrator: DmModel = { generate: async () => ({ text: "not JSON" }) };
  const narrate = (execution: PlanExecutionResult, delivered: string[] = []) => narrateTurnOutcome(narrator,
    { events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered });
  return (async () => {
    const first = await narrate(ask());
    assert.match(first.text, /«Primero giren la manija de bronce\.»/);
    const repeated = await narrate(ask(), first.motifIds);
    assert.match(repeated.text, /Centinela confirma: Primero giren la manija de bronce\./);
    assert.doesNotMatch(repeated.text, /indicaciones anteriores/);
    assert.doesNotMatch(repeated.text, /«/);
  })();
});

test("examining a feature or asking what to do never lists the feature's maneuvers", async (t) => {
  const { store, ctx, state, play } = combatTable(t, 12, sluiceKit());
  const narrator: DmModel = { generate: async () => ({ text: "not JSON" }) };
  const narrate = (execution: PlanExecutionResult) => narrateTurnOutcome(narrator,
    { events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const inspected = await narrate(play("ana", { kind: "move_local", targetId: "lantern" }, "Reviso el farol"));
  assert.doesNotMatch(inspected.text, /Ahora pueden|Encender el farol/i);
  const asked = await narrate(play("bea", { kind: "scene_question" }, "¿Qué puedo hacer?"));
  assert.doesNotMatch(asked.text, /Encender el farol|Por ejemplo/i);
});

test("asking an NPC's name does not prevent striking the escort deal in the same beat", (t) => {
  const { store, ctx } = setupStore(t);
  const text = "¿Cómo te llamás? Te cubro hasta la sala si nos guiás. Trato hecho.";
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text }],
    intents: [
      { id: "name", actor: "ana", span: "¿Cómo te llamás?", kind: "talk", npcId: "guard", dialogueKind: "identity" },
      { id: "deal", actor: "ana", span: "Te cubro hasta la sala si nos guiás.", kind: "talk", npcId: "guard",
        dialogueKind: "deal", offerId: "proof", escort: true },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  assert.equal(projectScene(replay(store.read()), ctx.sessionId)?.npcs.get("guard")?.escorting, true);
});

test("a direct question with no visible lead gets a scoped answer alongside other actions", (t) => {
  const { store, ctx, state } = combatTable(t);
  const span = "¿Vieron algún mensajero para escoltar?";
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: span }, { seat: "bea", text: "Enciendo el farol" }],
    intents: [
      turnPlanIntentSchema.parse({ id: "ask", actor: "ana", kind: "scene_question", span }),
      { id: "light", actor: "bea", span: "Enciendo el farol", kind: "interact", featureId: "lantern", transitionId: "light" },
    ],
  }, store, ctx);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const answer = outcome.beats.find(({ ref }) => ref === "r:ask")?.fact ?? "";
  assert.match(answer, /Ana.*no alcanza para saberlo/i);
  assert.ok(!answer.includes(span));
  assert.equal(execution.results[1]?.status, "applied");
});

test("a planned Huir carries the named ally through the exit and narrates both names", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const carrier = combat()!.actor!;
  const carryId = carrier === "ana" ? "bea" : "ana";
  const carrierName = carrier === "ana" ? "Ana" : "Bea";
  const allyName = carryId === "ana" ? "Ana" : "Bea";
  const sheet = state().party.get(carrier)!.sheet as CharacterSheet;
  store.record({ type: "set_sheet", playerId: carryId, sheet: {
    ...makeSheet(carryId, allyName), hp: 0, caido: true,
    zone: projectScene(state(), ctx.sessionId)?.positions.get(carrier) ?? sheet.zone,
  } }, ctx);
  const intent = { kind: "flee", exitId: "enter_travel", carryId } as const;
  assert.ok(turnPlanIntentSchema.safeParse({ ...intent, id: "carry", actor: carrier, span: `Cargo a ${allyName} y huyo` }).success);
  const execution = play(carrier, intent, `Cargo a ${allyName} y huyo a la sala`);
  assert.equal(execution.results[0].status, "applied");
  assert.match(execution.results[0].summary ?? "", new RegExp(`${carrierName} logra escapar.*llevando a ${allyName}`));
  assert.equal(combat(), undefined);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(outcome.beats.some(({ fact }) => fact.includes(`${carrierName} logra escapar`) && fact.includes(`llevando a ${allyName}`)));
});

test("combat positioning beside an ally does not engage and leaves the declared dodge available", (t) => {
  const { store, ctx, state, play, combat, rules } = combatTable(t);
  play("bea", { kind: "attack", targetId: "guard" });
  const actor = combat()!.actor!;
  const ally = actor === "ana" ? "bea" : "ana";
  const span = "Me pongo al lado de mi aliada y esquivo";
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 2, sequence: state().seq, inputs: [{ seat: actor, text: span }],
    intents: [
      { id: "step", actor, kind: "move_local", targetId: ally, span: "Me pongo al lado de mi aliada" },
      { id: "dodge", actor, kind: "defend", span: "esquivo", dependsOn: ["step"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  assert.equal(rules("dodge").length, 1);
  assert.ok(!state().sceneWorld?.actions.get(ctx.sessionId)?.engagements.has(actor));
});

test("same-band positioning beside an ally spends movement before an out-of-range melee attack", (t) => {
  const { store, ctx, state, combat, rules } = combatTable(t);
  const record = (command: Command) => store.record(command, ctx);
  const guard = createMonster("E", { id: "guard", name: "Sereno", zone: "cuerpo_a_cuerpo" });
  record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 1 }, { id: "bea", isPlayer: true, agi: 1 },
    { id: "guard", isPlayer: false, agi: guard.agi, monster: guard },
  ] } });
  record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "bea", initiative: 15 }, { id: "guard", initiative: 10 }] });
  advanceCombat(state, ctx.sessionId, record);
  const actor = "ana";
  const ally = "bea";
  assert.equal(combat()?.actor, actor);
  const start = state();
  const fight = start.sceneWorld!.actions.get(ctx.sessionId)!;
  for (const id of [actor, ally]) assert.equal(fight.positions.get(id) ?? start.party.get(id)?.sheet.zone, "cerca");
  assert.equal(fight.positions.get("guard") ?? fight.monsters.get("guard")?.zone, "cuerpo_a_cuerpo");
  assert.equal(fight.engagements.size, 0);
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: actor, text: "Me pongo junto a mi aliada y ataco al Sereno" }],
    intents: [
      { id: "step", actor, kind: "move_local", targetId: ally, span: "Me pongo junto a mi aliada" },
      { id: "attack", actor, kind: "attack", targetId: "guard", span: "ataco al Sereno", dependsOn: ["step"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status, rejection }) => [status, rejection?.code]), [
    ["applied", undefined], ["rejected", "out_of_range"],
  ]);
  assert.deepEqual(store.read().filter(({ seq }) => seq > start.seq).filter((event) => event.type === "local_moved")
    .flatMap(({ payload }) => payload.action === "step" ? [[payload.actorId, payload.targetZone]] : []), [[actor, "cerca"]]);
  assert.equal(rules("act").length, 0);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const refusal = outcome.beats.find(({ ref }) => ref === "r:attack");
  assert.deepEqual(refusal?.rejectedAction, { actor: "Ana", reason: "out_of_reach", target: "Centinela" });
  assert.equal(refusal?.requiredText, undefined);
  assert.doesNotMatch(JSON.stringify(outcome), /\bzona\b|Esquivar|Pasar turno|combat:finish-turn/u);
});

function sharedFoeCombat(t: TestContext) {
  const { store, ctx, state, rules } = combatTable(t);
  const record = (command: Command) => store.record(command, ctx);
  const foe = createMonster("E", { id: "guard", name: "Sereno", zone: "cuerpo_a_cuerpo" });
  record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 1 }, { id: "bea", isPlayer: true, agi: 1 },
    { id: "guard", isPlayer: false, agi: foe.agi, monster: foe },
  ] } });
  record({ type: "start_combat", order: [{ id: "guard", initiative: 20 }, { id: "ana", initiative: 15 }, { id: "bea", initiative: 10 }] });
  const next = (actorId: string) => {
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId } });
  };
  const engage = (actorId: string, targetId: string) => record({
    type: "move_local", sceneId: "yard", actorId, action: "step", targetZone: "cuerpo_a_cuerpo", targetId, cause: { sourceId: actorId },
  });
  next("guard"); engage("guard", "bea");
  next("ana"); engage("ana", "guard");
  next("bea"); next("guard"); next("ana");
  return { store, ctx, state, rules };
}

test("interposing beside an ally engaged with the same foe preserves melee reach", (t) => {
  const { store, ctx, state, rules } = sharedFoeCombat(t);
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: "Me planto entre Bea y el Sereno y le pego." }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "Me planto entre Bea y el Sereno" },
      { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: "le pego" },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status, rejection }) => [status, rejection?.code]), [
    ["applied", undefined], ["applied", undefined],
  ]);
  assert.equal(rules("act").filter(({ payload }) => payload.args.actorId === "ana").length, 1);
});

test("approaching a shared foe's adjacent ally puts that ally within checking reach", (t) => {
  const { store, ctx, state, rules } = sharedFoeCombat(t);
  const local = () => state().sceneWorld!.actions.get(ctx.sessionId)!;
  assert.equal(local().positions.get("ana"), "cuerpo_a_cuerpo");
  assert.equal(state().party.get("bea")?.sheet.zone, "cerca");
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: "Me pongo junto a Bea, reviso si está consciente y le pego al Sereno." }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "Me pongo junto a Bea" },
      { id: "check", actor: "ana", kind: "check_condition", targetId: "bea", span: "reviso si está consciente" },
      { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: "le pego al Sereno" },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status, rejection }) => [status, rejection?.code]), [
    ["applied", undefined], ["applied", undefined], ["applied", undefined],
  ]);
  const afterStep = replay(store.read().filter(({ seq }) => seq <= execution.results[0].eventSeqs[0]), d20Ruleset);
  assert.equal(afterStep.sceneWorld?.actions.get(ctx.sessionId)?.engagements.get("ana"), "guard");
  assert.equal(rules("act").filter(({ payload }) => payload.args.actorId === "ana").length, 1);
});

function positionedCombat(t: TestContext, {
  zone = "cerca", allyZone = "cerca", engaged = true, guardDef,
}: { zone?: ZoneId; allyZone?: ZoneId; engaged?: boolean; guardDef?: number } = {}) {
  const table = combatTable(t);
  const { store, ctx, state } = table;
  const record = (command: Command) => store.record(command, ctx);
  for (const [id, name, band] of [["ana", "Ana", zone], ["bea", "Bea", allyZone]] as const) {
    record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: band } });
  }
  const guard = createMonster("E", { id: "guard", name: "Sereno", zone: "cuerpo_a_cuerpo" });
  if (guardDef !== undefined) Object.assign(guard, { def: guardDef, hp: 50, maxHp: 50 });
  record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 1 }, { id: "bea", isPlayer: true, agi: 1 },
    { id: "guard", isPlayer: false, agi: guard.agi, monster: guard },
  ] } });
  record({ type: "start_combat", order: [{ id: "guard", initiative: 20 }, { id: "ana", initiative: 15 }, { id: "bea", initiative: 10 }] });
  record({ type: "next_turn" });
  record({ type: "resolve_rule", action: "start_turn", args: { actorId: "guard" } });
  if (engaged) record({ type: "move_local", sceneId: "yard", actorId: "guard", action: "step",
    targetZone: "cuerpo_a_cuerpo", targetId: "ana", cause: { sourceId: "guard" } });
  record({ type: "next_turn" });
  record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
  const fight = () => state().sceneWorld!.actions.get(ctx.sessionId)!;
  const position = (id: string) => fight().positions.get(id) ?? state().party.get(id)?.sheet.zone;
  assert.equal(fight().engagements.get("guard"), engaged ? "ana" : undefined);
  assert.equal(position("ana"), zone);
  assert.equal(position("bea"), allyZone);
  return { ...table, fight, position };
}

test("a free quick look reaches an active enemy at Lejos without spending the turn", (t) => {
  const { play, combat, rules } = positionedCombat(t, { zone: "lejos", engaged: false });
  const execution = play("ana", { kind: "improvise", quickLook: true, targetId: "guard",
    improvisation: { id: "gaze", name: "Seguir la mirada", target: "any", roll: "check", stat: "PER", skill: "percibir", difficulty: "media" },
  }, "Sigo la mirada del Sereno");
  assert.equal(execution.results[0].status, "applied", execution.results[0].rejection?.message);
  assert.equal(execution.results[0].spentAction, false);
  assert.equal(combat()?.actor, "ana");
  assert.equal(rules("improvise").length, 1);
});

test("fear explains the blocked approach and the declared carry that depended on it", (t) => {
  const { store, ctx, state, combat, position } = positionedCombat(t, { allyZone: "cuerpo_a_cuerpo", engaged: false });
  store.record({ type: "set_sheet", playerId: "ana", sheet: {
    ...makeSheet("ana", "Ana"), conditions: [{ kind: "asustado", sourceId: "guard" }],
  } }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), zone: "cuerpo_a_cuerpo", hp: 0, caido: true,
  } }, ctx);
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: "Me acerco a Bea y uso Huir cargándola" }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "Me acerco a Bea" },
      { id: "carry", actor: "ana", kind: "flee", exitId: "enter_travel", carryId: "bea",
        span: "uso Huir cargándola", dependsOn: ["step"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ rejection }) => rejection?.code), ["combat_restriction", "dependency_not_met"]);
  assert.equal(position("ana"), "cerca");
  assert.equal(combat()?.actor, "ana");
  assert.equal(store.read().some(({ type }) => type === "combat_fled"), false);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.deepEqual(outcome.beats.map(({ requiredText }) => requiredText), [
    "el miedo hacia centinela le impide acercarse a Bea",
    "no puede cargar a Bea para huir sin llegar antes a su zona",
  ]);
});

test("a failed prerequisite does not imply the ally needs approaching when already in the same zone", (t) => {
  const { store, ctx, state, position } = positionedCombat(t, { engaged: false });
  store.record({ type: "set_sheet", playerId: "ana", sheet: {
    ...makeSheet("ana", "Ana"), conditions: [{ kind: "asustado", sourceId: "guard" }],
  } }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Bea"), hp: 0, caido: true,
  } }, ctx);
  assert.equal(position("ana"), position("bea"));
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: "Me acerco al Sereno y uso Huir cargando a Bea" }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "guard", span: "Me acerco al Sereno" },
      { id: "carry", actor: "ana", kind: "flee", exitId: "enter_travel", carryId: "bea",
        span: "uso Huir cargando a Bea", dependsOn: ["step"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ rejection }) => rejection?.code), ["combat_restriction", "dependency_not_met"]);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.equal(outcome.beats[1].requiredText, "no pudo concretar la huida cargando a Bea");
});

test("an out-of-range carry names Mara and points to the movement that would help", (t) => {
  const { store, ctx, play, state } = positionedCombat(t, { allyZone: "lejos", engaged: false });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Mara"), zone: "lejos", hp: 0, caido: true,
  } }, ctx);
  const execution = play("ana", { kind: "flee", exitId: "enter_travel", carryId: "bea" }, "Cargo a Mara y huyo");
  assert.equal(execution.results[0].rejection?.code, "out_of_range");
  const text = JSON.stringify(buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] }).beats);
  assert.doesNotMatch(text, /cargarlo|esquivar/i);
  assert.match(text, /Acercarse a Mara/);
});

test("a two-zone combat move reports who is out of reach without quoting the movement limit", (t) => {
  const { store, ctx, state, play, position } = positionedCombat(t, {
    zone: "lejos", allyZone: "cuerpo_a_cuerpo", engaged: false,
  });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Mara"), zone: "cuerpo_a_cuerpo", hp: 0, caido: true,
  } }, ctx);
  const execution = play("ana", { kind: "move_local", targetId: "bea", zone: "cuerpo_a_cuerpo" },
    "Me acerco a Mara, hacia la zona de cuerpo a cuerpo.");
  assert.equal(execution.results[0].rejection?.code, "out_of_range");
  assert.equal(position("ana"), "lejos");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const refusal = outcome.beats.find(({ kind }) => kind === "rejected");
  assert.deepEqual(refusal?.rejectedAction, { actor: "Ana", reason: "out_of_reach", target: "Mara" });
  assert.equal(refusal?.requiredText, undefined);
  const attack = play("ana", { kind: "attack", targetId: "guard" }, "Ataco al Sereno.");
  assert.equal(attack.results[0].rejection?.code, "out_of_range");
  assert.match(attack.results[0].rejection?.obstacle ?? "", /Sereno está a 2 zonas/u);
});

test("a refused move reports the destination's distance without naming an ally who left it", (t) => {
  const { store, ctx, state, play, position } = positionedCombat(t, {
    zone: "lejos", allyZone: "cuerpo_a_cuerpo", engaged: false,
  });
  const record = (command: Command) => store.record(command, ctx);
  record({ type: "next_turn" });
  record({ type: "resolve_rule", action: "start_turn", args: { actorId: "bea" } });
  assert.equal(play("bea", { kind: "move_local", zone: "cerca" }, "Retrocedo a cerca").results[0].status, "applied");
  for (const actorId of ["guard", "ana"]) {
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId } });
  }
  assert.equal(state().party.get("bea")?.sheet.zone, "cuerpo_a_cuerpo");
  assert.equal(position("bea"), "cerca");
  const execution = play("ana", { kind: "move_local", targetId: "bea", zone: "cuerpo_a_cuerpo" },
    "Me acerco a Bea, hacia la zona de cuerpo a cuerpo.");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  const refusal = outcome.beats.find(({ kind }) => kind === "rejected");
  assert.deepEqual(refusal?.rejectedAction, { actor: "Ana", reason: "out_of_reach" });
  assert.equal(refusal?.requiredText, undefined);
});

test("a planned Paso turno hands off after movement without spending a primary action", async (t) => {
  const { store, ctx, state, play, combat, fight } = positionedCombat(t, { engaged: false });
  const moved = play("ana", { kind: "move_local", zone: "lejos" }, "Retrocedo a lejos");
  assert.equal(moved.results[0].status, "applied");
  assert.equal(fight().moved, true);
  assert.equal(combat()?.actor, "ana");
  const model: DmModel = {
    async generate() {
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan",
        args: { intents: [{ id: "pass", actor: "ana", kind: "pass_turn", span: "Paso turno" }] },
      }] };
    },
  };
  const plan = await planTurn(model, {
    runId: ctx.sessionId, sessionId: ctx.sessionId, turn: 2, state: state(), events: store.read(),
    inputs: [{ seat: "ana", text: "Mara, aguantá. Paso turno." }], mustAdvance: true,
  });
  const execution = executeTurnPlan(plan, store, ctx);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].spentAction, false);
  assert.equal(combat()?.actor, "bea");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.match(outcome.beats[0].fact, /Ana deja que otro actúe/u);
  assert.equal(outcome.beats[0].confirmedResult, undefined);
  const outOfTurn = executeTurnPlan({ ...plan, turn: 3, sequence: state().seq }, store, ctx);
  assert.equal(outOfTurn.results[0].rejection?.code, "invalid_timing");
  assert.equal(combat()?.actor, "bea");
});

test("checking Mara's breathing reports her condition without suggesting dodge or spending an action", (t) => {
  const { store, ctx, play } = positionedCombat(t, { engaged: false });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Mara"), hp: 0, caido: true,
  } }, ctx);
  const { results } = play("ana", { kind: "check_condition", targetId: "bea" }, "Le reviso la respiración a Mara");
  assert.equal(results[0].status, "applied");
  assert.equal(results[0].spentAction, false);
  assert.match(results[0].summary ?? "", /Mara.*inconsciente/);
});

test("a short rescue step and subsequent movement refusal offer finish-turn controls outside the fiction", (t) => {
  const { store, ctx, play, state, combat, rules } = positionedCombat(t, {
    zone: "cuerpo_a_cuerpo", allyZone: "lejos", engaged: false,
  });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Mara"), zone: "lejos", hp: 0, caido: true,
  } }, ctx);
  const text = "Me muevo junto a Mara y trato de huir cargándola";
  const attempt = (turn: number) => executeTurnPlan({
    runId: ctx.sessionId, turn, sequence: state().seq, inputs: [{ seat: "ana", text }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "Me muevo junto a Mara" },
      { id: "carry", actor: "ana", kind: "flee", exitId: "enter_travel", carryId: "bea",
        span: "trato de huir cargándola", dependsOn: ["step"] },
    ],
  }, store, ctx);
  const first = attempt(100);
  const retry = attempt(101);
  assert.equal(first.results[0].status, "applied");
  assert.equal(first.results[1].rejection?.code, "out_of_range");
  assert.equal(retry.results[0].rejection?.code, "movement_budget_exhausted");
  assert.equal(combat()?.actor, "ana");
  for (const execution of [first, retry]) {
    const combatGuidance: { seat: string; text: string }[] = [];
    const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [], combatGuidance });
    assert.equal(combatGuidance.length, 1);
    assert.equal(combatGuidance[0].seat, "ana");
    assert.match(combatGuidance[0].text, /Ana.*movimiento.*Esquivar.*Pasar turno/u);
    assert.doesNotMatch(JSON.stringify(outcome), /(?:Esquivar|Pasar turno|combat:finish-turn)/u);
  }
  assert.equal(play("ana", { kind: "defend" }, "Uso Esquivar").results[0].status, "applied");
  assert.equal(rules("dodge").length, 1);
  assert.ok(store.read().some((event) => event.type === "turn_started" && event.seq > rules("dodge")[0].seq));
});

test("readiness to support an ally does not spend the explicitly declared Dodge", (t) => {
  const { store, ctx, state, rules } = positionedCombat(t, { engaged: false });
  const text = "Me mantengo disponible para ayudar a Mara a salir y uso Esquivar.";
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq, inputs: [{ seat: "ana", text }],
    intents: [
      { id: "support", actor: "ana", kind: "support", supportAction: "assist", targetId: "bea",
        span: "Me mantengo disponible para ayudar a Mara a salir" },
      { id: "dodge", actor: "ana", kind: "defend", span: "uso Esquivar" },
    ],
  }, store, ctx);
  assert.equal(execution.results.find(({ intentId }) => intentId === "support")?.spentAction, false);
  assert.equal(execution.results.find(({ intentId }) => intentId === "dodge")?.status, "applied");
  assert.equal(rules("dodge").length, 1);
});

test("a carry range failure cannot be reclassified by the ally's name", (t) => {
  const { store, ctx, play, state } = positionedCombat(t, { allyZone: "lejos", engaged: false });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Manami"), zone: "lejos", hp: 0, caido: true,
  } }, ctx);
  const execution = play("ana", { kind: "flee", exitId: "enter_travel", carryId: "bea" }, "Cargo a Manami y huyo");
  assert.equal(execution.results[0].rejection?.code, "out_of_range");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(outcome.beats.some(({ fact }) => fact.includes("Manami está fuera de alcance")));
});

test("a rescued ally can be checked after the party travels to safety", (t) => {
  const { store, ctx, play, state } = positionedCombat(t, { engaged: false });
  store.record({ type: "set_sheet", playerId: "bea", sheet: {
    ...makeSheet("bea", "Mara"), hp: 0, caido: true,
  } }, ctx);
  const flee = play("ana", { kind: "flee", exitId: "enter_travel", carryId: "bea" }, "Cargo a Mara y huyo");
  assert.equal(flee.results[0].status, "applied", JSON.stringify(flee.results[0].rejection));
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside", "the full retreat carries the party to safety");
  const { results: [check] } = play("ana", { kind: "check_condition", targetId: "bea" }, "Le reviso la respiración a Mara");
  assert.equal(check.status, "applied", JSON.stringify(check.rejection));
  assert.match(check.summary ?? "", /Mara.*inconsciente/);
});

test("retreating beside an ally at Cerca breaks an existing melee engagement without Huir", (t) => {
  const { play, fight, combat } = positionedCombat(t);
  const execution = play("ana", { kind: "move_local", moveAction: "disengage", targetId: "bea" }, "Retrocedo junto a Bea");
  assert.equal(execution.results[0].status, "applied");
  assert.equal(fight().engagements.has("guard"), false);
  assert.equal(fight().positions.get("ana"), "cerca");
  assert.equal(fight().moved, true);
  assert.equal(combat()?.actor, "ana", "this spends movement, not the action or combat turn");
});

test("stepping beside an ally at Cerca without retreating preserves an engaged melee attack", (t) => {
  const { store, ctx, state, rules } = positionedCombat(t);
  const sequence = state().seq;
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence,
    inputs: [{ seat: "ana", text: "Me pongo junto a Bea y ataco al Sereno" }],
    intents: [
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "Me pongo junto a Bea" },
      { id: "attack", actor: "ana", kind: "attack", targetId: "guard", span: "ataco al Sereno", dependsOn: ["step"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  assert.ok(rules("act").some(({ payload }) => payload.args.actorId === "ana" && payload.args.targetId === "guard"));
  const heroMoves = store.read().filter((event) =>
    event.seq > sequence && event.type === "local_moved" && event.payload.actorId === "ana");
  assert.equal(heroMoves.length, 1);
});

test("destinationless retreat moves one band outward, breaks melee, and holds at Lejos", (t) => {
  for (const [zone, engaged, expected] of [
    ["cuerpo_a_cuerpo", true, "cerca"], ["cuerpo_a_cuerpo", false, "cerca"],
    ["cerca", true, "lejos"], ["cerca", false, "lejos"], ["lejos", false, "lejos"],
  ] as const) {
    const { play, fight, position, combat } = positionedCombat(t, { zone, engaged });
    const [result] = play("ana", { kind: "move_local", moveAction: "disengage" }, "Retrocedo").results;
    assert.equal(result.status, "applied", JSON.stringify({ zone, engaged, result }));
    assert.equal(position("ana"), expected, JSON.stringify({ zone, engaged }));
    assert.equal(fight().engagements.size, 0);
    assert.equal(fight().moved, zone !== expected);
    assert.equal(result.eventSeqs.length, zone === expected ? 0 : 1);
    assert.equal(combat()?.actor, "ana");
  }
});

test("outside combat, backing away from danger resolves as ordinary movement", (t) => {
  for (const [zone, targetId, expected] of [
    ["cuerpo_a_cuerpo", undefined, "cerca"], ["cerca", undefined, "lejos"], ["cerca", "guard", "lejos"],
    ["lejos", undefined, "lejos"], ["cerca", "bea", "cerca"],
  ] as const) {
    const { store, ctx, play, state, combat } = combatTable(t);
    store.record({ type: "set_sheet", playerId: "ana", sheet: { ...makeSheet("ana", "Ana"), zone } }, ctx);
    const position = () => state().sceneWorld?.actions.get(ctx.sessionId)?.positions.get("ana") ?? state().party.get("ana")?.sheet.zone;
    const [result] = play("ana", { kind: "move_local", moveAction: "disengage", ...targetId && { targetId } },
      "Retrocedo despacio, sin perder de vista la masa").results;
    const scenario = JSON.stringify({ zone, targetId, result });
    assert.equal(result.status, "applied", scenario);
    assert.equal(position(), expected, scenario);
    assert.equal(result.eventSeqs.length, zone === expected ? 0 : 1, scenario);
    assert.equal(combat(), undefined, "a retreat does not start a fight");
  }
});

test("outside combat, a retreat heads for a landmark further out and away from one that is not", (t) => {
  for (const [zone, featureZone, expected, arrived] of [
    ["cuerpo_a_cuerpo", "lejos", "cerca", false], ["cerca", "lejos", "lejos", true],
    ["cerca", "cerca", "lejos", undefined], ["cerca", "cuerpo_a_cuerpo", "lejos", undefined],
  ] as const) {
    const kit = sluiceKit();
    kit.kit.topologies[0].scenes[0].features.find(({ id }) => id === "door")!.zone = featureZone;
    const { store, ctx, play, state, combat } = combatTable(t, 12, kit);
    store.record({ type: "set_sheet", playerId: "ana", sheet: { ...makeSheet("ana", "Ana"), zone } }, ctx);
    const [result] = play("ana", { kind: "move_local", moveAction: "disengage", targetId: "door" },
      "Retrocedo, con la puerta como referencia").results;
    const scenario = JSON.stringify({ zone, featureZone, result });
    assert.equal(result.status, "applied", scenario);
    assert.deepEqual(result.approach, arrived === undefined ? undefined : { targetId: "door", arrived }, scenario);
    assert.equal(state().sceneWorld?.actions.get(ctx.sessionId)?.positions.get("ana") ?? zone, expected, scenario);
    assert.equal(combat(), undefined);
  }
});

test("a same-band combat move without a destination explains why it cannot resolve", (t) => {
  const { store, ctx, play, state } = positionedCombat(t, { engaged: false });
  const execution = play("ana", { kind: "move_local", zone: "cerca" }, "Me arrimo por el costado");
  assert.equal(execution.results[0].rejection?.code, "rule_rejected");
  assert.match(execution.results[0].rejection?.message ?? "", /misma distancia.*destino/u);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.match(renderSceneOutcome(outcome), /misma distancia.*destino/u);
});

test("a retreat toward an ally cannot move inward, but can reposition beside an ally in the same band", (t) => {
  const inward = positionedCombat(t, { zone: "lejos", engaged: false });
  const [blocked] = inward.play("ana", { kind: "move_local", moveAction: "disengage", targetId: "bea" },
    "Retrocedo junto a Bea").results;
  assert.equal(blocked.status, "rejected");
  assert.equal(inward.position("ana"), "lejos");
  assert.equal(inward.fight().moved, false);

  const lateral = positionedCombat(t, { engaged: false });
  const [stepped] = lateral.play("ana", { kind: "move_local", moveAction: "disengage", targetId: "bea" },
    "Retrocedo junto a Bea").results;
  assert.equal(stepped.status, "applied");
  assert.equal(lateral.position("ana"), "cerca");
  assert.equal(lateral.fight().moved, true);

  const outward = positionedCombat(t, { allyZone: "lejos" });
  const [retreated] = outward.play("ana", { kind: "move_local", moveAction: "disengage", targetId: "bea" },
    "Retrocedo junto a Bea").results;
  assert.equal(retreated.status, "applied");
  assert.equal(outward.position("ana"), "lejos");
  assert.equal(outward.fight().engagements.size, 0);
});

test("holding at Lejos does not spend the plan's movement", (t) => {
  const { store, ctx, state, fight, position } = positionedCombat(t, { zone: "lejos", engaged: false });
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: state().seq,
    inputs: [{ seat: "ana", text: "Retrocedo; si ya no hay lugar, me acerco a Bea" }],
    intents: [
      { id: "retreat", actor: "ana", kind: "move_local", moveAction: "disengage", span: "Retrocedo" },
      { id: "step", actor: "ana", kind: "move_local", targetId: "bea", span: "me acerco a Bea", dependsOn: ["retreat"] },
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  assert.deepEqual(execution.results.map(({ eventSeqs }) => eventSeqs.length), [0, 1]);
  assert.equal(position("ana"), "cerca");
  assert.equal(fight().moved, true);
});

test("approach steps resolve relative to the anchor without engaging; explicit engage makes contact", (t) => {
  for (const [zone, targetId, allyZone, expected] of [
    ["lejos", "guard", "cerca", "cerca"],
    ["cerca", "guard", "cerca", "cuerpo_a_cuerpo"],
    ["cuerpo_a_cuerpo", "guard", "cerca", "cuerpo_a_cuerpo"],
    ["cuerpo_a_cuerpo", "bea", "lejos", "cerca"],
  ] as const) {
    const { play, fight, position } = positionedCombat(t, { zone, allyZone, engaged: false });
    const [result] = play("ana", { kind: "move_local", targetId }, "Me acerco").results;
    assert.equal(result.status, "applied");
    assert.equal(position("ana"), expected);
    assert.equal(fight().engagements.size, 0);
    assert.equal(fight().moved, true);
  }
  const explicit = positionedCombat(t, { engaged: false });
  const [result] = explicit.play("ana", { kind: "move_local", moveAction: "engage", targetId: "guard" },
    "Me trabo cuerpo a cuerpo con el Sereno").results;
  assert.equal(result.status, "applied");
  assert.equal(explicit.position("ana"), "cuerpo_a_cuerpo");
  assert.equal(explicit.fight().engagements.get("ana"), "guard");
});

test("a step toward a distant enemy moves one band without engaging", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const actor = combat()!.actor!;
  const execution = play(actor, { kind: "move_local", targetId: "guard", zone: "cerca" }, "Corro un tramo hacia el Sereno");
  assert.equal(execution.results[0].status, "applied", JSON.stringify(execution.results[0].rejection));
  assert.equal(projectScene(state(), ctx.sessionId)?.positions.get(actor), "cerca");
  assert.ok(!state().sceneWorld?.actions.get(ctx.sessionId)?.engagements.has(actor));
  const head = state().seq;
  const repeated = executeTurnPlan(execution.plan, store, ctx);
  assert.deepEqual(repeated.results, execution.results);
  assert.equal(state().seq, head, "replaying the plan does not take a second step");
});

test("the roll feed shows contested Huir while carrying an ally, and the free counterattack only on failure", (t) => {
  for (const die of [1, 20]) {
    const { store, ctx, state, play, combat } = combatTable(t);
    for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
      store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "cuerpo_a_cuerpo" } }, ctx);
    }
    play("bea", { kind: "attack", targetId: "guard" });
    const actor = combat()!.actor!;
    const carryId = actor === "ana" ? "bea" : "ana";
    const actorName = actor === "ana" ? "Ana" : "Bea";
    const allyName = carryId === "ana" ? "Ana" : "Bea";
    store.record({ type: "move_local", sceneId: "yard", actorId: actor, action: "step",
      targetZone: "cuerpo_a_cuerpo", targetId: "guard", cause: { sourceId: actor } }, ctx);
    store.record({ type: "set_sheet", playerId: carryId, sheet: {
      ...makeSheet(carryId, allyName), hp: 0, caido: true, zone: "cuerpo_a_cuerpo",
    } }, ctx);
    const requested = store.record({ type: "resolve_rule", action: "flee", manual: [actor],
      args: { actorId: actor, exitId: "enter_travel", carryId } }, ctx);
    assert.equal(requested.type, "roll_requested");
    store.record({ type: "answer_roll", rollId: requested.payload.rollId, answer: { faces: [die] } }, { ...ctx, actor });
    const event = store.record(resumeRule(state(), requested.payload.rollId), ctx);
    assert.equal(event.type, die === 1 ? "rule_resolved" : "combat_fled");
    const events = store.read();
    const table = d20Canon(state(), events, ctx.sessionId);
    const lines = tableRollResults(events, requested.seq, ctx.sessionId, table);
    assert.equal(lines.length, die === 1 ? 2 : 1);
    assert.ok(lines.every(({ seq }) => seq === event.seq));
    assert.match(lines[0].text, new RegExp(`${actorName} · Huir.*${allyName}.*vs CD.*${die === 1 ? "fallo" : "éxito"}`));
    if (die === 1) assert.match(lines[1].text, new RegExp(`Sereno · Contraataque contra ${actorName}.*vs DEF`));
    assert.deepEqual(tableRollResults(events, event.seq, ctx.sessionId, table), []);
  }
});

test("Inspiración spent on an attack grants Ventaja once through the sourced act", (t) => {
  const { state, play, combat, rules } = combatTable(t, 30);
  play("ana", { kind: "check", checkId: "force_door" });
  assert.equal(inspirationBalance(state(), "ana"), 1);

  play("bea", { kind: "attack", targetId: "guard" });
  while (combat()?.actor !== "ana") play(combat()!.actor!, { kind: "defend" });
  const inspired = play("ana", { kind: "attack", targetId: "guard", inspiration: true });
  assert.equal(inspired.results[0].status, "applied", JSON.stringify(inspired.results[0].rejection));
  const attack = rules("act").find(({ payload }) => payload.inspiration);
  assert.equal(attack?.payload.args.actorId, "ana");
  assert.equal((attack?.payload.outcome as { attack: { roll: { mode: string } } }).attack.roll.mode, "ventaja");
  assert.equal(inspirationBalance(state(), "ana"), 0);
});

test("Defend makes the next enemy attack roll with Desventaja, and a non-engine primary action still ends the turn", (t) => {
  const { store, ctx, play, combat, rules } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), hp: 40, maxHp: 40 } }, { ...ctx, actor: "setup" });
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const hero = combat()!.actor!;
  const defended = play(hero, { kind: "defend" });
  assert.equal(defended.results[0].status, "applied", JSON.stringify(defended.results[0].rejection));
  const dodge = rules("dodge");
  assert.equal(dodge.length, 1);

  const lighter = combat()!.actor!;
  const lit = play(lighter, { kind: "interact", featureId: "lantern", transitionId: "light" });
  assert.equal(lit.results[0].status, "applied", JSON.stringify(lit.results[0].rejection));
  const strikes = rules("act").filter(({ seq, payload }) => seq > dodge[0].seq && payload.args.actorId === "guard");
  assert.ok(strikes.length > 0, "the turn passes to the enemy after the lantern is lit");
  assert.equal(strikes[0].payload.args.targetId, hero);
  assert.equal((strikes[0].payload.outcome as { attack: { roll: { mode: string } } }).attack.roll.mode, "desventaja");
  assert.notEqual(combat()?.actor, lighter, "the turn passes after the hero spends their action");
  const helper = combat()!.actor!;
  const help = play(helper, { kind: "help", helpedPlayerId: helper === "ana" ? "bea" : "ana", participation: "Cubro su flanco" });
  assert.equal(help.results[0].rejection?.code, "combat_restriction");
  assert.equal(combat()?.actor, helper, "a Help with no Huir to back keeps the hero's turn");
});

test("an action taken in exploration does not cost the hero their first combat turn", (t) => {
  const { store, ctx, combat } = combatTable(t);
  executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Enciendo el farol." }, { seat: "bea", text: "Ataco al Sereno." }],
    intents: [
      { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      { id: "strike", kind: "attack", actor: "bea", span: "Ataco al Sereno", targetId: "guard" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(combat()?.order.map(({ id }) => id), ["guard", "ana", "bea"]);
  assert.equal(combat()?.actor, "ana");
});

test("an action the first hero takes after the plan opened combat spends their opening turn", (t) => {
  const { store, ctx, combat } = combatTable(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "bea", text: "Ataco al Sereno." }, { seat: "ana", text: "Enciendo el farol." }],
    intents: [
      { id: "strike", kind: "attack", actor: "bea", span: "Ataco al Sereno", targetId: "guard" },
      { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
    ],
  }, store, ctx, { manualRolls: false });
  assert.equal(execution.results[1].status, "applied", JSON.stringify(execution.results[1].rejection));
  assert.deepEqual(combat()?.order.map(({ id }) => id), ["guard", "ana", "bea"]);
  assert.deepEqual(execution.results.map(({ actor, status }) => [actor, status]), [["bea", "applied"], ["ana", "applied"], ["bea", "applied"]]);
  assert.equal(combat()?.actor, "ana");
});

test("Huir ends the fight hero by hero with no XP while the NPC keeps its state", (t) => {
  const { state, play, combat, store, ctx } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), hp: 40, maxHp: 40 } }, { ...ctx, actor: "setup" });
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const guard = () => state().sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard");
  assert.ok(combat() && guard()?.hp !== undefined);
  for (let i = 0; combat() && i < 20; i++) {
    const fled = play(combat()!.actor!, { kind: "flee", exitId: "enter_travel" });
    assert.notEqual(fled.results[0].status, "rejected", JSON.stringify(fled.results[0].rejection));
  }
  assert.equal(combat(), undefined);
  assert.ok(store.read().some(({ type }) => type === "combat_fled"));
  assert.equal(store.read().some(({ type }) => type === "xp_granted" || type === "combat_ended"), false);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside", "the retreating party leaves the yard");
  assert.equal(state().sceneWorld?.npcs.get("guard")?.disposition, "neutral");
});

function downedBeside(store: SqliteCanonLog, ctx: { sessionId: string; actor: string }, state: () => ReturnType<typeof replay>,
  carrier: string) {
  const carryId = carrier === "ana" ? "bea" : "ana";
  const allyName = carryId === "ana" ? "Ana" : "Bea";
  const zone = projectScene(state(), ctx.sessionId)?.positions.get(carrier)
    ?? (state().party.get(carrier)!.sheet as CharacterSheet).zone;
  store.record({ type: "set_sheet", playerId: carryId, sheet: { ...makeSheet(carryId, allyName), hp: 0, caido: true, zone } }, ctx);
  return { carryId, allyName, carrierName: carrier === "ana" ? "Ana" : "Bea" };
}

test("a full Huir retreat moves the whole party, carried ally included, out through the exit", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const carrier = combat()!.actor!;
  const { carryId, carrierName, allyName } = downedBeside(store, ctx, state, carrier);
  const execution = play(carrier, { kind: "flee", exitId: "enter_travel", carryId }, `Cargo a ${allyName} y huyo`);
  assert.equal(execution.results[0].status, "applied", JSON.stringify(execution.results[0].rejection));
  assert.equal(combat(), undefined);
  const travels = store.read().filter((event): event is Extract<CanonEvent, { type: "scene_traveled" }> => event.type === "scene_traveled");
  assert.deepEqual(travels.map(({ payload }) => [payload.routeId, [...payload.actorIds].sort()]), [["enter_travel", ["ana", "bea"]]]);
  assert.ok(execution.results[0].eventSeqs.includes(travels[0].seq));
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(outcome.beats.some(({ fact }) => fact.includes(`${carrierName} logra escapar`)));
  assert.ok(outcome.beats.some(({ fact }) => fact.includes(`${carrierName} llega a Sala de cadenas cargando a ${allyName}`)));

  const stale = play(carryId, { kind: "attack", targetId: "guard" }, "Ataco al Sereno con el mandoble");
  assert.equal(stale.results[0].status, "rejected");
  assert.match(stale.results[0].rejection?.message ?? "", new RegExp(`${allyName} está caído`));
  assert.equal(combat(), undefined, "a downed hero's attack must not reopen the fight");
  assert.equal(store.read().filter(({ type }) => type === "combat_started").length, 1);
});

test("a contested Huir resumed from a manual roll also moves the retreating party out", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "cuerpo_a_cuerpo" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const carrier = combat()!.actor!;
  store.record({ type: "move_local", sceneId: "yard", actorId: carrier, action: "step",
    targetZone: "cuerpo_a_cuerpo", targetId: "guard", cause: { sourceId: carrier } }, ctx);
  const { carryId, allyName } = downedBeside(store, ctx, state, carrier);
  const plan: TurnPlan = {
    runId: "run_1", turn: 50, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: carrier, text: `Cargo a ${allyName} y huyo` }],
    intents: [{ id: "run", actor: carrier, kind: "flee", exitId: "enter_travel", carryId, span: `Cargo a ${allyName} y huyo` }],
  };
  const first = executeTurnPlan(plan, store, ctx, { manualRolls: true });
  assert.ok(first.pendingRoll, JSON.stringify(first.results));
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "yard");
  const resumed = executeTurnPlan(plan, store, ctx, {
    manualRolls: true, existingResults: first.results, resumedRoll: { rollId: first.pendingRoll.rollId, answer: { faces: [20] } },
  });
  assert.equal(resumed.results[0].status, "applied");
  assert.equal(combat(), undefined);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  const travel = store.read().find(({ type }) => type === "scene_traveled");
  assert.ok(travel && resumed.results[0].eventSeqs.includes(travel.seq));
});

test("a partial Huir retreat takes the escaped heroes out, leaves the fallen behind and picks them up on the way back", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  store.record({ type: "set_sheet", playerId: "cai", sheet: { ...makeSheet("cai", "Caro"), zone: "lejos" } }, ctx);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  play("bea", { kind: "attack", targetId: "guard" });
  const carrier = combat()!.actor!;
  const { carryId } = downedBeside(store, ctx, state, carrier);
  const left = ["ana", "bea", "cai"].find((id) => id !== carrier && id !== carryId)!;
  store.record({ type: "set_sheet", playerId: left, sheet: { ...(state().party.get(left)!.sheet as CharacterSheet), hp: 0, caido: true } }, ctx);
  const fled = play(carrier, { kind: "flee", exitId: "enter_travel", carryId }, "Cargo a mi aliada y huyo");
  assert.equal(fled.results[0].status, "applied", JSON.stringify(fled.results[0].rejection));
  assert.equal(combat(), undefined);
  const ended = store.read().find((event): event is Extract<CanonEvent, { type: "combat_ended" }> => event.type === "combat_ended");
  assert.equal(ended?.payload.reason, "partial_retreat");
  const travels = () => store.read().filter((event): event is Extract<CanonEvent, { type: "scene_traveled" }> =>
    event.type === "scene_traveled").map(({ payload }) => [payload.routeId, [...payload.actorIds].sort()]);
  assert.deepEqual(travels(), [["enter_travel", [carrier, carryId].sort()]], "the escaped heroes arrive together");
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside", "the table follows the heroes still standing");
  const planned = buildPlanContext(state(), store.read(), ctx.sessionId, []);
  assert.deepEqual(planned.party.map(({ id, leftIn }) => [id, leftIn]).sort(),
    [[carrier, null], [carryId, null], [left, "Patio de la compuerta"]].sort());
  const arrival = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: fled, delivered: [] });
  const leftName = left === "cai" ? "Caro" : left === "ana" ? "Ana" : "Bea";
  assert.ok(arrival.beats.some(({ fact }) => fact.includes(`${leftName} queda inconsciente en Patio de la compuerta`)),
    JSON.stringify(arrival.beats.map(({ fact }) => fact)));
  store.record({ type: "set_sheet", playerId: carrier, sheet: {
    ...(state().party.get(carrier)!.sheet as CharacterSheet), job: "sanador", jobSkills: ["curar"], mp: 5, maxMp: 5,
  } }, ctx);
  const farHeal = play(carrier, { kind: "skill", abilityId: "curar", targetId: left }, "Curo a mi compañera");
  assert.equal(farHeal.results[0].rejection?.code, "invalid_target", "a hero left in another room is out of reach");
  assert.equal((state().party.get(left)!.sheet as CharacterSheet).hp, 0);

  const shout = play(carrier, { kind: "callout", targetId: left }, `¡Aguantá, ${leftName}!`);
  assert.equal(shout.results[0].rejection?.code, "invalid_target", "a hero left in another scene cannot hear a callout");

  const back = play(carrier, { kind: "travel", routeId: "back" }, "Vuelvo al patio a buscar a mi compañera");
  assert.equal(back.results[0].status, "applied", JSON.stringify(back.results[0].rejection));
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "yard");
  assert.deepEqual(buildPlanContext(state(), store.read(), ctx.sessionId, []).party.map(({ leftIn }) => leftIn), [null, null, null]);
  const reunion = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: back, delivered: [] });
  assert.ok(reunion.beats.some(({ fact }) => fact.includes(`${leftName} sigue inconsciente en Patio de la compuerta`)),
    JSON.stringify(reunion.beats.map(({ fact }) => fact)));
  const out = play(carrier, { kind: "travel", routeId: "enter_travel" }, "Salimos todos");
  assert.equal(out.results[0].status, "applied", JSON.stringify(out.results[0].rejection));
  const onward = play(carrier, { kind: "travel", routeId: "walk" }, "Seguimos hasta el final");
  assert.equal(onward.results[0].status, "applied", JSON.stringify(onward.results[0].rejection));
  assert.deepEqual(travels().slice(1), [
    ["back", [carrier, carryId].sort()], ["enter_travel", ["ana", "bea", "cai"]], ["walk", ["ana", "bea", "cai"]],
  ]);
  assert.equal(projectScene(state(), ctx.sessionId)?.terminal, true, "the reunited party can still reach the ending");
});

test("the last hero standing carries one ally out by Huir and leaves a hero who fell before the fight in the room", (t) => {
  const { store, ctx, state, play, combat } = combatTable(t);
  for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
  }
  store.record({ type: "set_sheet", playerId: "cai", sheet: { ...makeSheet("cai", "Caro"), zone: "lejos", hp: 0, caido: true } }, ctx);
  play("bea", { kind: "attack", targetId: "guard" });
  const carrier = combat()!.actor!;
  const { carryId } = downedBeside(store, ctx, state, carrier);
  const fled = play(carrier, { kind: "flee", exitId: "enter_travel", carryId }, "Cargo a mi aliada y huyo");
  assert.equal(fled.results[0].status, "applied", JSON.stringify(fled.results[0].rejection));
  assert.ok(store.read().some(({ type }) => type === "combat_fled"));
  const travels = store.read().filter((event): event is Extract<CanonEvent, { type: "scene_traveled" }> =>
    event.type === "scene_traveled").map(({ payload }) => [payload.routeId, [...payload.actorIds].sort()]);
  assert.deepEqual(travels, [["enter_travel", [carrier, carryId].sort()]]);
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
  assert.deepEqual(buildPlanContext(state(), store.read(), ctx.sessionId, []).party.find(({ id }) => id === "cai")?.leftIn,
    "Patio de la compuerta");
});

test("the spotlight only goes to heroes standing in the scene", (t) => {
  const { store, ctx } = setupStore(t);
  const state = () => replay(store.read(), d20Ruleset);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Caro") }, ctx);
  assert.deepEqual(spotlightSeats(state(), ctx.sessionId), ["ana", "bea", "cai"]);
  store.record({ type: "set_sheet", playerId: "bea", sheet: { ...makeSheet("bea", "Bea"), hp: 0, caido: true } }, ctx);
  assert.deepEqual(spotlightSeats(state(), ctx.sessionId), ["ana", "cai"], "a downed hero cannot take the spotlight");
});

test("a retreat split across exits does not move anyone", (t) => {
  {
    const kit = sluiceKit();
    kit.kit.topologies[0].routes.push({ id: "dash", from: "yard", to: "end", method: "travel", requires: [] });
    const { store, ctx, state, play, combat } = combatTable(t, 12, kit);
    for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
      store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
    }
    play("bea", { kind: "attack", targetId: "guard" });
    const exits: Record<string, string> = { ana: "enter_travel", bea: "dash" };
    for (let i = 0; combat() && i < 10; i++) play(combat()!.actor!, { kind: "flee", exitId: exits[combat()!.actor!] });
    assert.ok(store.read().some(({ type }) => type === "combat_fled"));
    assert.equal(store.read().some(({ type }) => type === "scene_traveled"), false, "the party split across two exits");
    assert.equal(projectScene(state(), ctx.sessionId)?.id, "yard");
  }
});

for (const split of [false, true]) test(split ? "a split retreat publishes the resume recap to both seats"
  : "a hosted runtime 2 table drops talk queued before a fight and leaves the room after a full retreat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-retreat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planned: { text: string; inCombat: boolean }[][] = [];
  let fought = false;
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "El agua golpea la reja.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs } = JSON.parse(user.text) as { inputs: { id?: string; seat: string; text: string }[] };
      planned.push(inputs.map(({ text }) => ({ text, inCombat: fought })));
      const intents = inputs.flatMap(({ seat, text }, i): Record<string, string>[] => {
        if (text === "Ataco al Sereno") return [{ id: `a${i}`, kind: "attack", actor: seat, span: text, targetId: "guard" }];
        if (text === "Huyo a la sala" || text === "Huyo por el otro lado") return [{ id: `f${i}`, kind: "flee", actor: seat,
          span: text, exitId: text === "Huyo a la sala" ? "enter_travel" : "dash" }];
        return [];
      });
      const attack = inputs.find(({ text }) => text === "Ataco al Sereno");
      if (attack) fought = true;
      const consumedInputIds = attack?.id ? [attack.id] : undefined;
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents, ...(consumedInputIds && { decision: "advance", consumedInputIds }),
      } }] };
    },
  };
  const hostToken = "retreat-host";
  const kit = sluiceKit(12);
  if (split) kit.kit.topologies[0].routes.push({ id: "dash", from: "yard", to: "end", method: "travel", requires: [] });
  const srv = createGameServer(model, {
    audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, manualRolls: false, kitCampaign: kit,
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const tokens = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  for (let i = 0; i < 200; i++) {
    const body = await req(`/games/${gameId}?after=0`, tokens[0]);
    if (body.turn === 1 && body.phase === "waiting") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await req(`/games/${gameId}/messages`, tokens[0], { kind: "action", turn: 1, inputId: "a1", text: "Ataco al Sereno" });
  await req(`/games/${gameId}/messages`, tokens[1], { kind: "action", turn: 1, inputId: "b1", text: "Me guardo la llave del dique" });

  let state: Record<string, any> = {};
  for (let poll = 0; poll < 400; poll++) {
    const states = await Promise.all(tokens.map((token) => req(`/games/${gameId}?after=0`, token)));
    state = states[0];
    if (fought && state.turn > 1 && !state.combat.monsters.length && state.phase === "waiting") break;
    for (const [i, { body }] of states.map((body) => ({ body })).entries()) {
      const seat = body.party[i].id;
      if (body.combat.monsters.length && body.phase === "waiting" && body.eligible.includes(seat) && !body.submitted.includes(seat)) {
        await req(`/games/${gameId}/messages`, tokens[i], { kind: "action", turn: body.turn, inputId: `t${body.turn}`,
          text: split && i === 1 ? "Huyo por el otro lado" : "Huyo a la sala" });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (split) {
    await srv.close();
    const path = join(dir, `${gameId}.sqlite`);
    const log = new SqliteCanonLog(path, undefined, { readOnly: true });
    try {
      assert.ok(log.read().some(({ type }) => type === "combat_fled"), "the party retreats");
      assert.ok(!log.read().some(({ type }) => type === "scene_traveled"), "the party split across exits");
    } finally { log.close(); }
    const resumed = new MultiplayerGame(model, gameId, path, () => {});
    t.after(() => resumed.close());
    resumed.resume();
    for (const token of tokens) assert.match(
      resumed.playerState(Number(state.cursor), 0, 0, token).narration.map(({ text }) => text).join(" "), /Hasta acá:/u);
    return;
  }
  const regrouped = Number(state.turn);
  await req(`/games/${gameId}/messages`, tokens[0], { kind: "action", turn: regrouped, inputId: "a-after", text: "Miro a Bea" });
  await req(`/games/${gameId}/messages`, tokens[1], { kind: "action", turn: regrouped, inputId: "b-after", text: "Respiro hondo" });
  for (let i = 0; i < 200 && !planned.some((inputs) => inputs.some(({ text }) => text === "Miro a Bea")); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const events = log.read();
  assert.ok(events.some(({ type }) => type === "combat_fled"), "the party retreats");
  assert.equal(projectScene(replay(events, d20Ruleset), gameId)?.id, "inside", "the hosted scene follows the retreat");
  assert.equal(events.filter(({ type }) => type === "combat_started").length, 1);
  const afterFight = planned.slice(1).flat().map(({ text }) => text);
  assert.ok(afterFight.includes("Miro a Bea"), "the table plays on after the retreat");
  assert.ok(!afterFight.includes("Me guardo la llave del dique"), `stale talk replayed: ${JSON.stringify(planned)}`);
});

async function hostedFight(t: TestContext, { timeoutMs, idle }: { timeoutMs: number; idle?: number }) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-combat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "El acero choca en el patio.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs } = JSON.parse(user.text) as { inputs: { seat: string }[] };
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan",
          args: {
            intents: inputs.map(({ seat }, i) => ({ id: `a${i}`, kind: "attack", actor: seat, span: "ataco al Sereno", targetId: "guard" })),
            declarations: inputs.map(({ seat }) => ({ actor: seat, kind: "attack", span: "ataco al Sereno" })),
          },
        }],
      };
    },
  };
  const hostToken = "combat-host";
  const srv = createGameServer(model, {
    audit: () => {}, dataDir: dir, seed: 7, timeoutMs, hostToken, manualRolls: false, kitCampaign: sluiceKit(12),
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await srv.close(); });
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };

  const game = await req("/games", hostToken, { size: 2, runtime: 2 });
  const gameId = String(game.body.gameId);
  const tokens = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).body.token)));

  let fought = false;
  let sheets: { xp: number }[] = [];
  for (let poll = 0; poll < 400; poll++) {
    const states = await Promise.all(tokens.map((token) => req(`/games/${gameId}?after=0`, token)));
    fought ||= states[0].body.combat.monsters.length > 0;
    sheets = states.map(({ body }) => body.panels.sheet);
    if (fought && states[0].body.combat.monsters.length === 0 && states[0].body.phase === "waiting") break;
    for (const [i, { body }] of states.entries()) {
      const seat = body.party[i].id;
      if (i !== idle && body.phase === "waiting" && body.eligible.includes(seat) && !body.submitted.includes(seat)) {
        await req(`/games/${gameId}/messages`, tokens[i], { kind: "action", turn: body.turn, inputId: `t${body.turn}`, text: "ataco al Sereno" });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(fought, "the declared attack starts combat");
  const narration = ((await req(`/games/${gameId}?after=0`, tokens[0])).body.narration as { text: string }[]).map(({ text }) => text);
  return { sheets, narration };
}

test("a hosted runtime 2 table fights a declared attack to victory through the endpoint", async (t) => {
  const { sheets, narration } = await hostedFight(t, { timeoutMs: 30_000 });
  assert.deepEqual(sheets.map(({ xp }) => xp), [25, 25]);
  assert.ok(narration.some((text) => /Comienza el combate/.test(text) || /acero/.test(text)));
});

test("a hosted runtime 2 combat turn that times out hands the turn on and narrates the enemy's turn", async (t) => {
  const { narration } = await hostedFight(t, { timeoutMs: 300, idle: 1 });
  const timedOut = narration.indexOf("Se agotó el tiempo de este turno.");
  assert.ok(timedOut > 0);
  assert.match(narration[timedOut + 1], /(?:recibe|evita) el ataque de centinela/iu);
});

test("new hosted games default to runtime 2 on the canon-demo kit with a fresh seed; legacy checkpoints still restore", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-default-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = { async generate() { throw new Error("Unexpected model call"); } };
  const hostToken = "test-host-token";
  const start = async () => {
    const srv = createGameServer(model, { audit() {}, dataDir: dir, timeoutMs: 30_000, hostToken });
    await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
    return { ...srv, base: `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}` };
  };
  const create = async (base: string, input: object) => {
    const response = await fetch(`${base}/games`, {
      method: "POST", body: JSON.stringify(input),
      headers: { "content-type": "application/json", authorization: `Bearer ${hostToken}` },
    });
    assert.equal(response.status, 201);
    return await response.json() as { gameId: string; runtime: number };
  };
  const header = (gameId: string) => {
    const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
    try {
      const [first] = log.read();
      assert.equal(first.type, "run_started");
      return { ...first.payload, snapshot: textSnapshot(log) };
    } finally {
      log.close();
    }
  };

  let srv = await start();
  const first = await create(srv.base, { size: 2 });
  const second = await create(srv.base, { size: 3 });
  const legacy = await create(srv.base, { size: 2, runtime: 1 });
  assert.deepEqual([first.runtime, second.runtime, legacy.runtime], [2, 2, 1]);
  await srv.close();

  const [a, b, old] = [first, second, legacy].map(({ gameId }) => header(gameId));
  for (const run of [a, b]) {
    assert.equal(run.runtimeVersion, CURRENT_RUNTIME_VERSION);
    assert.equal(run.campaignId, "canon_demo");
    assert.ok(run.snapshot.includes('"sceneWorld"'));
  }
  assert.notEqual(a.seed, b.seed);
  assert.equal(old.runtimeVersion ?? LEGACY_RUNTIME_VERSION, LEGACY_RUNTIME_VERSION);

  srv = await start();
  t.after(() => srv.close());
  for (const { gameId, runtime } of [first, legacy]) {
    const response = await fetch(`${srv.base}/games/${gameId}/join`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ana", job: "guerrero" }),
    });
    assert.equal(response.status, 201, `rejoin runtime ${runtime}`);
    const { token } = await response.json() as { token: string };
    const state = await fetch(`${srv.base}/games/${gameId}?after=0`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(state.status, 200);
    assert.equal(((await state.json()) as { phase: string }).phase, "lobby");
  }
});

function socialKit() {
  const input = sluiceKit();
  const guard = { type: "npc" as const, npcId: "guard" };
  const alarm = [{ type: "clock" as const, clockId: "alarm", amount: 1 }];
  const helpful = [{ ...guard, from: "neutral", disposition: "helpful" }];
  input.kit.topologies[0].scenes[0].checks!.push({
    id: "cow_guard", target: guard, stat: "FUE", skill: "intimidar", dc: 2, reason: "Intimidar al Sereno para que se aparte",
    success: helpful, failure: alarm, natural20: [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }], natural1: alarm,
  });
  return input;
}

const utterances = (store: SqliteCanonLog) => store.read()
  .filter((event): event is Extract<CanonEvent, { type: "npc_utterance" }> => event.type === "npc_utterance");

test("a farewell gets an acknowledgment before travel, not a refusal or an escort change", (t) => {
  const { store, ctx } = setupStore(t);
  const intent = turnPlanIntentSchema.parse({
    id: "bye", kind: "talk", dialogueKind: "farewell", npcId: "guard", actor: "ana", span: "Gracias, Sereno",
  });
  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Me voy a la sala. Gracias, Sereno." }],
    intents: [
      { id: "go", kind: "travel", routeId: "enter_travel", actor: "ana", span: "Me voy a la sala" },
      intent,
    ],
  }, store, ctx);
  assert.deepEqual(execution.results.map(({ intentId, status }) => [intentId, status]), [["bye", "applied"], ["go", "applied"]]);
  assert.deepEqual(utterances(store).map(({ payload }) => payload.response?.kind), ["farewell"]);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.id, "inside");
});

test("an unmatched NPC acknowledges not knowing without stock dialogue or an unrelated offer", (t) => {
  const { store, state, ctx, play } = combatTable(t);
  const execution = play("ana", { kind: "talk", npcId: "guard" }, "Sereno, ¿quién construyó este dique?");
  const [reply] = utterances(store);
  assert.deepEqual(reply.payload.response, { kind: "refusal", reason: "unknown" });
  assert.deepEqual(reply.payload.disclosures, []);
  const [beat] = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [] }).beats;
  assert.equal(beat.quote, undefined);
  assert.match(beat.fact, /Centinela admite que no lo sabe/i);
  assert.equal(beat.price, undefined);

  play("ana", { kind: "talk", npcId: "guard", dialogueKind: "fear" }, "Sereno, ¿qué te preocupa?");
  assert.equal(utterances(store).at(-1)?.payload.gist, "De eso no quiero hablar.");
});

test("NPCs acknowledge a commitment and honor it after a scene change instead of reopening the offer", (t) => {
  const kit = sluiceKit();
  kit.kit.topologies[0].scenes.find(({ id }) => id === "inside")!.npcIds = ["guard"];
  const { store, state, ctx, play } = combatTable(t, 12, kit);
  const outcome = (execution: PlanExecutionResult) => buildSceneOutcome({
    events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [],
  });
  play("ana", { kind: "talk", npcId: "guard", dialogueKind: "offer", offerId: "proof" });
  const [offer] = utterances(store);
  const acceptance = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" },
    "Aceptamos: demostramos que el dique está firme y esperamos la inspección.");
  assert.deepEqual(executeTurnPlan(acceptance.plan, store, ctx, { manualRolls: false }).results, acceptance.results);
  const sealed = outcome(acceptance);
  assert.match(sealed.beats[0].quote ?? "", /trato hecho/i);
  assert.doesNotMatch(sealed.beats[0].fact, /Esperar inspección/);
  assert.ok(!sealed.callbacks.some(({ ref }) => ref === `callback:e${offer.seq}`));
  const draft = { ambience: null, segments: [{ kind: "reply", replyId: sealed.beats[0].ref, lead: "Sereno cierra el acuerdo" }], callback: null, invitation: null };
  assert.deepEqual(checkNarration(sealed, draft), []);
  assert.match(checkNarration(sealed, { ...draft, segments: [{ kind: "narration", text: "Sereno: «Todavía no hay trato.»" }] }).join(" "), /réplica sellada/);

  assert.equal(play("bea", { kind: "travel", routeId: "talk" }).results[0].status, "applied");
  const context = buildPlanContext(state(), store.read(), ctx.sessionId, []);
  assert.equal(context.scene?.npcs[0]?.offers[0]?.status, "struck");
  const followUp = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "offer", offerId: "proof" },
    "Sereno, ¿sigue en pie el trato que cerramos?");
  assert.equal(followUp.results[0].status, "applied");
  assert.deepEqual(utterances(store).map(({ payload }) => payload.response), [
    { kind: "offer", offerId: "proof" }, { kind: "deal", offerId: "proof" }, { kind: "acknowledge", offerId: "proof" },
  ]);
  assert.match(outcome(followUp).beats[0].quote ?? "", /seguimos como quedamos/i);
  assert.doesNotMatch(outcome(followUp).beats[0].fact, /ya está acordado|Esperar inspección/i);
});

test("an agreed escort is shown in arrival narration and remains available to the next planner and dialogue", (t) => {
  const { store, state, ctx, play } = combatTable(t);
  const outcome = (execution: PlanExecutionResult) => buildSceneOutcome({
    events: store.read(), state: state(), sessionId: ctx.sessionId, execution, delivered: [],
  });
  const agreement = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof", escort: true },
    "Acepto el trato. Sereno, vení con nosotros.");
  assert.equal(agreement.results[0].status, "applied", JSON.stringify(agreement.results[0].rejection));
  assert.match(outcome(agreement).beats[0].quote ?? "", /voy con ustedes/i);
  const journey = play("bea", { kind: "travel", routeId: "talk" });
  const arrival = outcome(journey);
  assert.match(arrival.beats[0].fact, /junto a centinela/i);
  const incomplete = {
    ambience: null, segments: [{ kind: "narration", text: "El grupo llega a la sala de cadenas." }],
    callback: null, invitation: null,
  };
  assert.match(checkNarration(arrival, incomplete).join(" "), /falta el resultado confirmado: junto a centinela/);
  const context = buildPlanContext(state(), store.read(), ctx.sessionId, []);
  assert.ok(context.scene?.npcs.some(({ id, escorting }) => id === "guard" && escorting));
  const reply = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "fear" });
  assert.equal(reply.results[0].status, "applied");
});

test("a second deal with an existing escort opens its route without relocating the NPC again", (t) => {
  const kit = sluiceKit();
  kit.kit.npcs[0].offers.push({ id: "company", terms: "Los acompaño hasta el valle", cost: "Traer una linterna" });
  const { store, state, ctx, play } = combatTable(t, 12, kit);
  const deal = (offerId: string) =>
    play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId, escort: true });
  assert.equal(deal("company").results[0].status, "applied");
  const guard = () => state().sceneWorld?.npcs.get("guard");
  const joined = guard()?.relocations;
  assert.equal(joined?.length, 1);
  assert.equal(play("bea", { kind: "travel", routeId: "talk" }).results[0].status, "rejected");

  const second = deal("proof");
  assert.equal(second.results[0].status, "applied", JSON.stringify(second.results[0].rejection));
  assert.deepEqual(utterances(store).at(-1)?.payload.response, { kind: "deal", offerId: "proof", escort: true });
  assert.deepEqual(guard()?.relocations, joined);
  const [beat] = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: second, delivered: [] }).beats;
  assert.doesNotMatch(beat.quote ?? "", /voy con ustedes/i);
  assert.equal(play("bea", { kind: "travel", routeId: "talk" }).results[0].status, "applied");
  const scene = projectScene(replay(store.read(), "pinned"), ctx.sessionId);
  assert.equal(scene?.id, "inside");
  assert.equal(scene?.npcs.get("guard")?.escorting, true);
  assert.deepEqual(scene, projectScene(state(), ctx.sessionId));
});

test("a present NPC can offer terms, refuse a gated question, keep their agenda private and recall a prior offer", (t) => {
  const { store, ctx, state, play, executions } = combatTable(t);
  const outcome = () => buildSceneOutcome({
    events: store.read(), state: state(), sessionId: ctx.sessionId, execution: executions.at(-1)!, delivered: [],
  });

  const offer = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "offer", offerId: "proof" });
  assert.equal(offer.results[0].status, "applied");
  assert.deepEqual(utterances(store).map(({ payload }) => payload.response), [{ kind: "offer", offerId: "proof" }]);
  const offerBeat = outcome().beats.find(({ kind }) => kind === "utterance");
  assert.equal(offerBeat?.fact, "Centinela propone un trato: «Demostrar que el dique está firme» A cambio de: Esperar inspección");
  assert.equal(offerBeat?.price, "Esperar inspección");

  play("bea", { kind: "talk", npcId: "guard", dialogueKind: "refusal_gated", clueId: "latch" });
  play("ana", { kind: "talk", npcId: "guard", dialogueKind: "agenda" }, "¿Cuáles son tus motivos?");
  assert.deepEqual(utterances(store).slice(1).map(({ payload }) => [payload.response, payload.gist]), [
    [{ kind: "refusal", reason: "gated", clueId: "latch" }, "Primero aseguren la puerta."],
    [{ kind: "agenda" }, "Prefiero guardarme eso."],
  ]);
  assert.deepEqual(utterances(store).map(({ payload }) => [...payload.recipients].sort()), Array(3).fill(["ana", "bea"]));

  const repeat = play("bea", { kind: "talk", npcId: "guard", dialogueKind: "offer", offerId: "proof" });
  assert.equal(utterances(store).length, 3, "nothing new is re-read into canon");
  assert.deepEqual(repeat.results[0].eventSeqs, []);
  assert.equal(repeat.results[0].repeatOf, utterances(store)[0].seq);
  const callback = outcome().beats;
  assert.deepEqual(callback.map(({ kind }) => kind), ["result"]);
  assert.equal(callback[0].fact, "Centinela mantiene su propuesta.");
  assert.doesNotMatch(callback[0].fact, /[«»]/);

  const deal = play("ana", { kind: "talk", npcId: "guard", dialogueKind: "deal", offerId: "proof" });
  assert.equal(deal.results[0].status, "applied", JSON.stringify(deal.results[0].rejection));
  assert.deepEqual(utterances(store).at(-1)?.payload.response, { kind: "deal", offerId: "proof" });
  assert.equal(play("bea", { kind: "travel", routeId: "talk" }).results[0].status, "applied");
  assert.equal(projectScene(state(), ctx.sessionId)?.id, "inside");
});

test("the group hears one answer to a repeated question, then a callback instead of a re-read", (t) => {
  const { store, ctx } = setupStore(t, 2);
  store.record({ type: "set_sheet", playerId: "cai", sheet: makeSheet("cai", "Cai") }, { ...ctx, actor: "setup" });
  const ask = (turn: number, seats: string[]) => {
    const execution = executeTurnPlan({
      runId: "run_1", turn, sequence: store.read().at(-1)!.seq,
      inputs: seats.map((seat) => ({ seat, text: "¿Cómo se abre la puerta?" })),
      intents: seats.map((seat) => ({
        id: `${seat}${turn}`, kind: "talk", actor: seat, span: "¿Cómo se abre?", npcId: "guard", dialogueKind: "answer", clueId: "latch",
      })),
    }, store, ctx, { manualRolls: false });
    return { execution, outcome: buildSceneOutcome({
      events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
    }) };
  };

  const gated = ask(1, ["ana"]);
  assert.equal(gated.execution.results[0].status, "rejected", "the engine reveal gate still holds");
  assert.equal(utterances(store).length, 0);

  store.record({ type: "resolve_stakes_check", playerId: "bea", checkId: "force_door" }, ctx);
  assert.equal(projectScene(replay(store.read(), d20Ruleset), ctx.sessionId)?.features.get("door")?.state, "forced");
  const first = ask(2, ["ana", "bea"]);
  assert.equal(utterances(store).length, 1);
  assert.deepEqual(utterances(store)[0].payload.recipients, ["ana", "bea", "cai"]);
  assert.equal(first.execution.results[1].repeatOf, utterances(store)[0].seq);
  assert.deepEqual(first.outcome.beats.map(({ kind }) => kind), ["utterance"]);

  const later = ask(3, ["cai", "ana"]);
  assert.equal(utterances(store).length, 1);
  assert.deepEqual(later.outcome.beats.map(({ kind }) => kind), ["result"]);
  assert.match(later.outcome.beats[0].fact, /^Centinela se remite a lo que ya les dijo: El pestillo oculto/);
});

test("a threat becomes the NPC's authored social check and a plea without one meets the NPC's boundary", (t) => {
  const social = combatTable(t, 12, socialKit());
  const threat = social.play("ana", { kind: "talk", npcId: "guard", dialogueKind: "threat" });
  assert.equal(threat.results[0].kind, "check");
  assert.equal(threat.results[0].status, "applied", JSON.stringify(threat.results[0].rejection));
  const check = social.store.read().find((event) => event.seq === threat.results[0].eventSeqs[0]);
  assert.equal(check?.type, "rule_resolved");
  assert.equal(check?.type === "rule_resolved" && (check.payload.args as { checkId?: string }).checkId, "cow_guard");
  const after = projectScene(social.state(), social.ctx.sessionId)!;
  assert.ok(after.npcs.get("guard")?.disposition === "helpful" || after.clocks.get("alarm")?.progress === 1,
    "the check commits its stakes");

  const plain = combatTable(t);
  const plea = plain.play("ana", { kind: "talk", npcId: "guard", dialogueKind: "plea" });
  assert.equal(plea.results[0].status, "applied");
  assert.deepEqual(utterances(plain.store).map(({ payload }) => [payload.response, payload.gist]), [
    [{ kind: "refusal", reason: "boundary" }, "En eso no puedo ceder."],
  ]);
});

test("re-running a committed NPC reply after a lost journal returns the same line", (t) => {
  const { store, ctx } = setupStore(t);
  const plan: TurnPlan = {
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "¿Qué querés?" }],
    intents: [{ id: "t1", kind: "talk", actor: "ana", span: "¿Qué querés?", npcId: "guard" }],
  };
  const first = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  const again = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.deepEqual(again.results, first.results);
  assert.equal(utterances(store).length, 1);
});

test("approaching a present NPC succeeds and the dependent question is answered", (t) => {
  const { store, ctx } = setupStore(t);
  const execution = executeTurnPlan({
    runId: "run_1", turn: 1, sequence: store.read().at(-1)!.seq,
    inputs: [{ seat: "ana", text: "Me acerco al Sereno y le pregunto qué quiere" }],
    intents: [
      { id: "m1", kind: "move_local", actor: "ana", span: "Me acerco al Sereno", targetId: "guard" },
      { id: "t1", kind: "talk", actor: "ana", span: "le pregunto qué quiere", npcId: "guard", dependsOn: ["m1"] },
    ],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"], JSON.stringify(execution.results));
  assert.equal(execution.results[0].summary, "Ana se acerca a Sereno.");
  assert.equal(utterances(store).length, 1);
});

test("sanitized T29/T31/T44 replay pays eleven held clauses on later beats without replaying actions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-replies-"));
  const path = join(dir, "game.sqlite");
  const asks = [
    ["¿Me escuchaste?", "¿Qué encontraste en la garita?", "¿Quién tiene la llave?"],
    ["Ya le avisé a la campanera.", "¿Me oyó?", "¿Qué se decidió sobre el puente?"],
    ["¿Qué falta reparar?", "¿Alguien trajo tablones?", "¿Hay una escalera?", "¿Quién vigila?", "¿Nos espera el barquero?"],
  ];
  const answers = [
    ["Sí, te escucho.", "No vieron nada nuevo en la garita.", "Todavía no saben quién tiene la llave."],
    ["Tomo nota de que ya le avisaste.", "No te consta que te haya oído.", "Sobre el puente todavía no decidieron nada."],
    ["Todavía no saben qué falta reparar.", "No vieron llegar tablones.", "A simple vista no hay una escalera.",
      "No alcanzan a ver quién vigila.", "Todavía no saben si el barquero los espera."],
  ];
  const contexts: { id: string; seat: string; span: string }[][] = [];
  let group = 0;
  let pay = false;
  let triedWrong = false;
  const repairs: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const owed = payload.owedReplies ?? [];
        if (pay) {
          contexts.push(owed);
          if (messages.length > 1) repairs.push((messages.at(-1) as { text: string }).text);
        }
        const dispositions = payload.inputs.flatMap(({ text }: { text: string }, input: number) => {
          if (text !== asks[group]?.join(" ")) return [{ input, span: text, status: group === 3 ? "ooc" : "table_talk",
            reason: "Te escucho." }];
          return asks[group].filter((_, i) => group !== 0 || i !== 0)
            .map((span) => ({ input, span, status: "held", reason: "Lo retomamos en un momento." }));
        });
        const replyAnswers = pay ? owed.map(({ id, span }: { id: string; span: string }) => ({
          id, span, answer: answers[group][asks[group].indexOf(span)],
        })) : [];
        if (pay && replyAnswers.length && !triedWrong) {
          triedWrong = true;
          replyAnswers[0].span = "Una pregunta distinta.";
        }
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          intents: [], dispositions, ...(replyAnswers.length && { replyAnswers }),
        } }] };
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  let game = new MultiplayerGame(model, "reply-replay", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const bea = game.join("Bea", "guerrero", "femenino");
  const ledgerAt = (turn: number): MessageReply[] => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT json_extract(journal, '$.replyLedger') AS ledger FROM turn_journal WHERE turn = ? AND stage = 'narrated'")
        .get(turn);
      assert.ok(row?.ledger, `Turn ${turn} did not persist a reply ledger`);
      return JSON.parse(String(row.ledger));
    } finally {
      db.close();
    }
  };
  const play = async (turn: number, line: string) => {
    game.submit(ana.token, turn, line);
    game.submit(bea.token, turn, "Sigo escuchando.");
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  for (; group < asks.length; group++) {
    const turn = group * 2 + 1;
    const shape = [29, 31, 44][group];
    pay = false;
    const held = await play(turn, asks[group].join(" "));
    assert.doesNotMatch(held, /me quedó algo pendiente con vos\.|lo retomamos en un momento\./iu);
    if (group === 0) {
      await game.close();
      game = new MultiplayerGame(model, "reply-replay", path, () => {});
    }
    pay = true;
    const answered = await play(turn + 1, "Sigamos con la charla.");
    assert.deepEqual(contexts.at(-1)?.map(({ seat, span }) => [seat, span]).sort(),
      asks[group].map((span) => [ana.playerId, span]).sort());
    const opened = ledgerAt(turn).filter(({ status }) => status === "held");
    const paid = ledgerAt(turn + 1).filter(({ status }) => status === "answered_by");
    assert.deepEqual(opened.map(({ span }) => span).sort(), [...asks[group]].sort());
    assert.deepEqual(paid.map(({ id }) => id).sort(), opened.map(({ id }) => id).sort());
    for (const { id, span } of opened) {
      const answer = answers[group][asks[group].indexOf(span)];
      assert.equal(answered.split(`Ana, ${answer[0].toLowerCase()}${answer.slice(1)}`).length - 1, 1, answer);
      t.diagnostic(`T${shape} shape | ${id} | beat ${turn} held: ${span} | beat ${turn + 1} answered_by: ${answer}`);
    }
  }
  await play(7, "Gracias por contestar.");
  assert.deepEqual(contexts.at(-1), []);
  assert.ok(triedWrong, "wrong-span answer was attempted before repair");
  assert.equal(repairs.filter((repair) => repair.includes("id y span exactos de owedReplies")).length, 1);
});

test("an NPC who left a reply owed settles it instead of deferring it again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-owed-"));
  const path = join(dir, "game.sqlite");
  const ask = "¿Te quedan antorchas para vender?";
  const stall = "Tengo que revisar qué me queda.";
  const answer = "No, antorchas no me quedan.";
  const owedSeen: { id: string; npcId?: string }[][] = [];
  const repairs: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const owed: { id: string; span: string; npcId?: string }[] = payload.owedReplies ?? [];
        const repair = messages.length > 1 ? (messages.at(-1) as { text: string }).text : undefined;
        if (repair) repairs.push(repair);
        else owedSeen.push(owed);
        const [input] = payload.inputs as { seat: string; text: string }[];
        const talk = { id: `t${owedSeen.length}`, kind: "talk", actor: input.seat, span: input.text, npcId: "vigia" };
        if (input.text === ask) return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [{ ...talk,
          dialogueKind: "known", answerId: "buscar_a_tomas",
          questionOutcome: { status: "partially_answered", unresolved: "No sé si me quedan antorchas." } }] } }] };
        if (owed.length) return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
          intents: [{ ...talk, dialogueKind: "refusal_unknown", questionOutcome: { status: "unknown", reason: stall } }],
          ...(repair && { replyAnswers: owed.map(({ id, span }) => ({ id, span, answer })) }),
        } }] };
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [],
          dispositions: [{ input: 0, span: input.text, status: "table_talk", reason: "Te escucho." }] } }] };
      }
      const segments = (payload.beats ?? []).map(({ ref, confirmedResult, requiredText }: {
        ref: string; confirmedResult?: string; requiredText?: string;
      }) => ({ kind: "narration", ref, text: requiredText ?? confirmedResult ?? "La escena responde." }));
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: null, segments }) };
    },
  };
  const game = new MultiplayerGame(model, "owed-reply", path, () => {}, {
    size: 1, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "mago", "femenino");
  const play = async (turn: number, line: string) => {
    game.submit(ana.token, turn, line);
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn + 1) return state.narration.map(({ text }) => text).join(" ");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not finish`);
  };
  await play(1, ask);
  const settled = await play(2, "¿Te fijás si te queda alguna?");
  await play(3, "Gracias.");
  assert.match(settled, /antorchas no me quedan/u);
  assert.deepEqual(owedSeen[2], []);
  assert.deepEqual(owedSeen[1]?.map(({ npcId }) => npcId), ["vigia"]);
  assert.equal(repairs.filter((repair) => repair.includes("diferir otra vez")).length, 1);
});

test("a held opening attack appears in the prompt and resolves on confirmation in round 1", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-held-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const intents = (payload.inputs as { seat: string; text: string }[]).flatMap(({ seat, text }, i) => text.includes("ataco")
          ? [{ id: `i${i}`, kind: "attack", actor: seat, span: text, targetId: "vigia" }] : []);
        return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      const beats = payload.beats as { ref: string; confirmedResult?: string; requiredText?: string }[];
      return { text: JSON.stringify({
        ambience: null, callback: null, invitation: null,
        beats: beats.map(({ ref, confirmedResult, requiredText }) => ({ ref, text: confirmedResult ?? requiredText ?? "La escena responde." })),
      }) };
    },
  };
  const game = new MultiplayerGame(model, "held", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 2, topologyId: "compuerta_seca",
  });
  t.after(() => game.close());
  const settled = async (turn: number) => {
    for (let i = 0; i < 400; i++) {
      const state = game.state(0, 0, 0, null);
      if (state.phase === "waiting" && state.turn === turn) return state;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return assert.fail(`Turn ${turn} did not open`);
  };
  const events = () => {
    const log = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
    try { return log.read(); }
    finally { log.close(); }
  };
  const ana = game.join("Ana", "mago", "femenino");
  const bea = game.join("Bea", "guerrero", "femenino");
  game.submit(ana.token, 1, "Miro alrededor");
  game.submit(bea.token, 1, "Te ataco, Mireya");
  assert.equal((await settled(2)).combat.currentActor, ana.playerId);
  const strikes = () => events().filter((event): event is Extract<CanonEvent, { type: "rule_resolved" }> => event.type === "rule_resolved"
    && event.payload.action === "act" && event.payload.args.actorId === bea.playerId);
  assert.deepEqual(strikes(), []);

  game.message(ana.token, { kind: "ready", turn: 2, inputId: "pass-2" });
  const pending = await settled(3);
  assert.equal(pending.combat.currentActor, bea.playerId);
  assert.ok(game.playerState(0, 0, 0, bea.token).narration.some(({ text }) => text.includes("Te ataco, Mireya") && text.includes("Confirmo")));
  assert.deepEqual(strikes(), []);
  game.submit(bea.token, 3, "Confirmo");
  await settled(4);
  const [strike] = strikes();
  assert.ok(strike, "Bea's declared attack resolved without her typing it again");
  const turn = events().filter((event) => event.type === "turn_started" && event.seq < strike.seq).at(-1);
  assert.deepEqual(turn?.payload, { actor: bea.playerId, round: 1 });
});

test("the planner flags table frustration without changing what it resolves", async (t) => {
  const { store, ctx } = setupStore(t);
  const events = store.read();
  const inputs = [{ id: "m1", seat: "ana", text: "Ya no sé qué hacer, llevamos un rato dando vueltas." }];
  const options = { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs, mustAdvance: false };
  const reply = (frustrated: boolean) => ({ async generate() {
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: { decision: "wait", intents: [], frustrated } }] };
  } });
  const flagged = await planTurn(reply(true), options);
  assert.equal(flagged.frustrated, true);
  assert.equal(flagged.decision, "wait");
  assert.equal((await planTurn(reply(false), options)).frustrated, undefined);
});

test("looting a defeated enemy takes its authored coins and items once, with a canon receipt", (t) => {
  const kit = sluiceKit();
  kit.kit.clues[0].prop = {
    holderNpcId: "guard", name: "el papel del pestillo", releases: [{ topologyId: "sluice", sceneId: "yard" }],
  };
  kit.kit.npcs[0].loot = [{ kind: "coins", amount: 12 }, { kind: "item", id: "llave_compuerta", name: "Llave de la compuerta", quantity: 1 }];
  const { store, ctx, state, play } = combatTable(t, 12, kit);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);

  const search = play("ana", { kind: "search_body", npcId: "guard", bodyAction: "search" }, "Reviso el cuerpo").results[0];
  assert.match(search.summary!, /encuentra: el papel del pestillo, 12 monedas, Llave de la compuerta/u);
  assert.deepEqual(search.eventSeqs, []);

  const scabbard = [{ kind: "item" as const, id: "funda", name: "Funda de espada", quantity: 1 }];
  assert.equal(lootNamed(scabbard, "la espada"), false);
  assert.equal(lootNamed(scabbard, "la funda"), true);
  const oldKey = [{ kind: "item" as const, id: "llave_vieja", name: "Vieja llave de hierro", quantity: 1 }];
  assert.equal(lootNamed(oldKey, "la llave"), true);
  assert.equal(lootNamed(oldKey, "la llave de hierro"), true);
  assert.equal(lootNamed(oldKey, "el hierro"), false);
  assert.equal(lootNamed([{ kind: "item", id: "mapa", name: "Mapa hacia el tesoro", quantity: 1 }], "el tesoro"), false);
  const span = "Me llevo la llave";
  const named = play("ana", { kind: "search_body", npcId: "guard", bodyAction: "take", itemSpan: "la llave" }, span);
  assert.equal(named.results[0].status, "applied", JSON.stringify(named.results[0].rejection));
  const looted = store.read().filter((event) => event.type === "body_looted");
  assert.equal(looted.length, 1);
  assert.deepEqual(named.results[0].eventSeqs, [looted[0].seq]);
  assert.equal(store.read().some(({ type }) => type === "clue_handed_off"), false, "naming loot leaves the prop on the body");
  assert.deepEqual([...state().party.get("ana")!.inventory], [["coins", 12], ["llave_compuerta", 1]]);
  assert.deepEqual(heldItems(state(), "ana"), ["Llave de la compuerta × 1"]);
  const coins = d20Canon(state(), store.read(), ctx.sessionId).party.find(({ id }) => id === "ana")?.inventory.coins;
  assert.equal(coins, (state().party.get("ana")!.sheet as CharacterSheet).inventory.coins + 12);

  const retry = executeTurnPlan(named.plan, store, ctx, { manualRolls: false });
  assert.deepEqual(retry.results[0].eventSeqs, named.results[0].eventSeqs);
  assert.equal(store.read().filter(({ type }) => type === "body_looted").length, 1);
  const outcome = buildSceneOutcome({ events: store.read(), state: state(), sessionId: ctx.sessionId, execution: named, delivered: [] });
  const fact = outcome.beats.map(({ fact }) => fact).join(" ");
  assert.match(fact, /Ana toma del cuerpo de centinela: 12 monedas y Llave de la compuerta\./u);
  assert.ok(outcome.beats.some(({ numbers }) => numbers.includes(12)));

  const again = play("bea", { kind: "search_body", npcId: "guard", bodyAction: "search" }, "Reviso el cuerpo").results[0];
  assert.match(again.summary!, /encuentra: el papel del pestillo\./u);
  const rest = play("bea", { kind: "search_body", npcId: "guard", bodyAction: "take" }, "Saqueo el cuerpo").results[0];
  assert.equal(rest.status, "applied");
  assert.deepEqual(store.read().filter(({ seq }) => rest.eventSeqs.includes(seq)).map(({ type }) => type), ["clue_handed_off"]);
  assert.equal(state().party.get("bea")?.inventory.size, 0);
  assert.equal(replay(store.read(), d20Ruleset).seq, state().seq);
});

test("a combat attack naming a weapon the hero lacks is retried as an attack instead of refused whole", async (t) => {
  const { store, ctx, state, play, combat, rules } = combatTable(t);
  play("bea", { kind: "attack", targetId: "guard" });
  const actor = combat()!.actor!;
  const text = "Uso mi daga contra el centinela";
  let attempts = 0;
  let review = "";
  const plan = await planTurn({
    async generate(_system, messages) {
      if (++attempts === 2) {
        const last = messages.at(-1);
        review = last?.role === "user" ? last.text : "";
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: attempts === 1
        ? { consumedInputIds: ["m1"], intents: [], dispositions: [{ input: 0, span: text, status: "rejected", reason: "No lleva daga." }] }
        : { consumedInputIds: ["m1"], intents: [{ id: "stab", actor, kind: "attack", targetId: "guard", span: text }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: state(), events: store.read(),
    inputs: [{ id: "m1", seat: actor, text }], mustAdvance: true });
  assert.equal(attempts, 2);
  assert.match(review, /rechazaste todo lo que declaró .*kind:"attack"/u);
  assert.deepEqual(plan.intents.map(({ kind, targetId }) => [kind, targetId]), [["attack", "guard"]]);
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results[0].status, "applied");
  assert.ok(rules("act").some(({ seq, payload }) => seq > plan.sequence && payload.args.actorId === actor));
});

test("a declaration the Brain keeps refusing whole asks that hero what they do instead", async (t) => {
  const { store, ctx } = setupStore(t);
  const text = "Apuñalo al centinela";
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["m1"], intents: [],
        dispositions: [{ input: 0, span: text, status: "rejected", reason: "No corresponde." }] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(store.read()), events: store.read(),
    inputs: [{ id: "m1", seat: "ana", text }], mustAdvance: true });
  assert.equal(attempts, 2);
  assert.deepEqual(plan.intents, []);
  const execution = executeTurnPlan(plan, store, ctx);
  const outcome = buildSceneOutcome({ events: store.read(), state: replay(store.read()), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.ok(outcome.beats.some(({ fact }) => fact === "Ana, eso no llega a pasar así. ¿Qué hacés en cambio?"),
    JSON.stringify(outcome.beats.map(({ fact }) => fact)));
  const carried = { ...plan, inputs: plan.inputs.map((input) => ({ ...input, carriedOver: true })) };
  assert.equal(buildSceneOutcome({ events: store.read(), state: replay(store.read()), sessionId: ctx.sessionId,
    execution: { ...execution, plan: carried }, delivered: [] }).beats.some(({ ref }) => ref.startsWith("refused:")), false);
});

test("a refusal retry that drops another hero's action keeps the original plan", async (t) => {
  const { store, ctx } = setupStore(t);
  const stab = "Apuñalo al centinela";
  const ask = "¿Y por qué entrarías vos?";
  const why = { id: "why", kind: "talk", actor: "bea", npcId: "guard", span: ask, dialogueKind: "agenda",
    questionOutcome: { status: "unknown", reason: "Prefiero guardarme mis motivos." } };
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const first = ++attempts === 1;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { consumedInputIds: ["m1", "m2"], intents: first ? [why] : [],
        dispositions: [{ input: 0, span: stab, status: "rejected", reason: "No corresponde." },
          ...first ? [] : [{ input: 1, span: ask, status: "rejected", reason: "No corresponde." }]] } }] };
    },
  }, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(store.read()), events: store.read(),
    inputs: [{ id: "m1", seat: "ana", text: stab }, { id: "m2", seat: "bea", text: ask }], mustAdvance: true });
  assert.equal(attempts, 2);
  assert.deepEqual(plan.intents.map(({ id, actor }) => [id, actor]), [["why", "bea"]]);
});
