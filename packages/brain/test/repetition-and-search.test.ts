import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { MultiplayerGame } from "../src/multiplayer.js";
import type { DmModel } from "../src/model.js";
import { narrateSceneOutcome } from "@astarion/narrator/narrator";
import { buildSceneOutcome, checkNarration, renderedOutcomeKeys, renderSceneOutcome } from "../src/scene-outcome.js";
import type { RepetitionAudit, SceneOutcome } from "../src/scene-outcome.js";
import { planTurn } from "../src/turn-plan.js";
import type { PlanCritique, TurnPlan, TurnPlanIntent } from "../src/turn-plan.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";

function makeSheet(id: string, name: string): CharacterSheet {
  return {
    id,
    name,
    job: "guerrero",
    weapon: "espada",
    armor: "ligera",
    stats: { FUE: 2, AGI: 1, PER: 1, VIT: 2, INT: 1 },
    trainedSkills: ["atletismo"],
    jobSkills: [],
    level: 1,
    xp: 0,
    hp: 20,
    maxHp: 20,
    mp: 8,
    maxMp: 8,
    inventory: { weapons: ["espada"], armors: ["ligera"], consumables: { pocion_vida: 1, pocion_mana: 0 }, coins: 0 },
    conditions: [],
    caido: false,
    zone: "cerca",
    deathSaves: { successes: 0, failures: 0, stabilized: false, dead: false },
  };
}

function templeKit(options?: { routeCrossing?: string }): CampaignPackageV2 {
  return {
    schemaVersion: 2,
    id: "temple_repetition_kit",
    title: "Templo del Eco",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es",
    toneNotes: ["Rioplatense voseo"],
    contentToAvoid: [],
    kit: {
      regions: [{ id: "valley", name: "Valle" }],
      topologies: [{
        id: "main",
        entrySceneId: "courtyard",
        scenes: [
          {
            id: "courtyard",
            name: "Patio de piedra",
            regionId: "valley",
            x: 0,
            y: 0,
            sensoryFrame: "El viento barre polvo seco sobre las losas rotas.",
            question: "¿Qué hacen ahora?",
            npcIds: ["dazlyn"],
            features: [
              {
                id: "statue",
                name: "Estatua agrietada",
                initialState: "intact",
                states: ["intact"],
                transitions: [],
              },
            ],
            clocks: [],
          },
          {
            id: "altar",
            name: "Cámara del altar",
            regionId: "valley",
            x: 1,
            y: 0,
            sensoryFrame: "La luz de afuera se achica y un resplandor amarillo tiembla sobre el altar de piedra.",
            question: "¿Qué hacen ahora?",
            resolutionRouteId: "to_hall",
            npcIds: ["dazlyn"],
            features: [
              {
                id: "altar_stone",
                name: "Altar tallado",
                initialState: "intact",
                states: ["intact"],
                transitions: [],
              },
              {
                id: "secret_vault",
                name: "Cámara oculta de gemas",
                initialState: "oculta",
                states: ["oculta", "abierta"],
                transitions: [],
              },
            ],
            clocks: [],
          },
          {
            id: "hall",
            name: "Salón del alcalde",
            regionId: "valley",
            x: 2,
            y: 0,
            sensoryFrame: "Una puerta gruesa da al salón tranquilo.",
            question: "¿Qué hacen ahora?",
            npcIds: [],
            features: [],
            clocks: [],
            terminal: true,
          },
        ],
        routes: [
          { id: "enter_altar", from: "courtyard", to: "altar", method: "travel", requires: [] },
          { id: "fight_altar", from: "courtyard", to: "altar", method: "combat", npcId: "dazlyn", requires: [] },
          { id: "bargain_altar", from: "courtyard", to: "altar", method: "social", npcId: "dazlyn", offerId: "escort", requires: [] },
          { id: "search_altar", from: "courtyard", to: "altar", method: "investigation", clueId: "mark", requires: [] },
          { id: "exit_altar", from: "altar", to: "courtyard", method: "travel", requires: [] },
          { id: "to_hall", from: "altar", to: "hall", method: "travel", requires: [], ...(options?.routeCrossing && { crossing: options.routeCrossing }) },
        ],
      }],
      npcs: [
        {
          id: "dazlyn",
          name: "Dazlyn",
          archetype: "excavador con martillo",
          voice: "seco y práctico",
          want: "Volver sano al pueblo.",
          fear: "Quedarse atrapado en las ruinas.",
          boundary: "No firma nada mientras haya peligro cerca.",
          answers: [
            { id: "constancia", topic: "constancia", line: "Cuando podamos salir del templo sin peligro, te firmo una hoja para el alcalde." },
            { id: "entrega", topic: "carta", line: "Cuando despejen el templo te doy la carta firmada para el alcalde." },
          ],
          offers: [
            { id: "escort", terms: "Acompañar al grupo hasta la cámara", cost: "Revisar el paso primero" },
          ],
        },
      ],
      clues: [
        {
          id: "mark",
          fact: "Una marca tallada indica el paso hacia el altar.",
          discoveries: [{ topologyId: "main", sceneId: "courtyard", featureId: "statue", method: "inspect" }],
        },
      ],
      objectives: [{ id: "report", topologyId: "main", goal: "Volver al Salón del alcalde", routeIds: ["fight_altar", "bargain_altar", "search_altar"] }],
      complications: [],
      twists: [],
      bosses: [],
      palettes: [],
    },
  };
}

function setupTemple(t: TestContext, options?: { routeCrossing?: string }) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(templeKit(options), 7, ctx, { topologyId: "main" });
  store.record({ type: "enter_scene", sceneId: "courtyard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, ctx);
  return { store, ctx };
}

function goodDraft(outcome: SceneOutcome) {
  return {
    ambience: null,
    segments: outcome.beats.map((beat) => beat.quote
      ? { kind: "reply" as const, replyId: beat.ref }
      : { kind: "narration" as const, text: beat.fact }),
    callback: null,
    invitation: outcome.invitation?.question ?? null,
  };
}

test("planTurn catches a repeated NPC reply with one validator nudge and critique callback, letting the planner say something new", async (t) => {
  const { store, ctx } = setupTemple(t);
  const firstPlan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "¿Nos firmás la constancia?" }],
    intents: [{
      id: "ask1",
      kind: "talk",
      actor: "ana",
      span: "¿Nos firmás la constancia?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "constancia",
    }],
  };
  executeTurnPlan(firstPlan, store, ctx, { manualRolls: false });

  const span = "Firmame la hoja ahora que ya limpiamos el templo.";
  const critiques: PlanCritique[] = [];
  const seenPrompts: string[] = [];
  let attempts = 0;
  const plan = await planTurn({
    async generate(_system, messages) {
      seenPrompts.push(messages.map((message) => "text" in message ? message.text : "").join("\n"));
      const attempt = attempts++;
      if (attempt === 0) {
        return {
          text: "",
          calls: [{
            id: "plan",
            name: "submit_turn_plan",
            args: {
              intents: [{
                id: "repeat_talk",
                kind: "talk",
                actor: "ana",
                span,
                npcId: "dazlyn",
                dialogueKind: "known",
                answerId: "constancia",
              }],
            },
          }],
        };
      }
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [{
              id: "fresh_talk",
              kind: "talk",
              actor: "ana",
              span,
              npcId: "dazlyn",
              dialogueKind: "banter",
              questionOutcome: {
                status: "social",
                reply: "Bien, con el paso despejado ya puedo firmarte esa constancia apenas salgamos.",
              },
            }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: span }],
    onCritique: (critique) => critiques.push(critique),
  });

  assert.equal(attempts, 2, "nudges once when the planner repeats an already-delivered NPC line");
  assert.equal(critiques.length, 1);
  assert.equal((critiques[0] as { kind?: string }).kind, "repeated_npc_reply");
  assert.match(seenPrompts[1], /ya le dijo|No repitas/iu);
  assert.equal(plan.intents[0].dialogueKind, "banter");
});

test("planTurn accepts a repeated NPC reply after one nudge instead of crashing the turn", async (t) => {
  const { store, ctx } = setupTemple(t);
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "¿Nos firmás la constancia?" }],
    intents: [{
      id: "ask1",
      kind: "talk",
      actor: "ana",
      span: "¿Nos firmás la constancia?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "constancia",
    }],
  }, store, ctx, { manualRolls: false });

  const span = "¿Me firmás la hoja?";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts++;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [{
              id: "repeat_talk",
              kind: "talk",
              actor: "ana",
              span,
              npcId: "dazlyn",
              dialogueKind: "known",
              answerId: "constancia",
            }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: span }],
    onCritique: (critique) => critiques.push(critique),
  });

  assert.equal(attempts, 2, "nudges at most once for the same repeated NPC reply");
  assert.equal(critiques.filter((c) => (c as { nudged?: boolean }).nudged).length, 1);
  assert.equal((critiques.at(-1) as { nudged?: boolean }).nudged, false);
  assert.equal(plan.intents[0].kind, "talk");
});

test("planTurn catches an empty standalone observe search with one nudge and lets the planner provide a ruled-out finding", async (t) => {
  const { store, ctx } = setupTemple(t);
  const span = "Busco si hay una puerta secreta en las paredes";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const attempt = attempts++;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: [{ actor: "ana", span, kind: "observe" }],
            intents: [attempt === 0
              ? { id: "search", kind: "observe", actor: "ana", span }
              : {
                id: "search",
                kind: "observe",
                actor: "ana",
                span,
                observationResult: "Ana revisa las paredes y no encuentra ninguna puerta secreta, lo que descarta una salida oculta por ese lado.",
              }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 1,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: `${span}.` }],
    onCritique: (critique) => critiques.push(critique),
  });

  assert.equal(attempts, 2, "nudges once when standalone observe has no featureId or observationResult");
  assert.equal(critiques.length, 1);
  assert.equal((critiques[0] as { kind?: string }).kind, "empty_observe");

  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results[0].status, "applied");
  assert.match(execution.results[0].summary ?? "", /ninguna puerta secreta/iu);
  const outcome = buildSceneOutcome({
    events: store.read(),
    state: store.project(),
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
  });
  assert.ok(outcome.beats.some(({ fact }) => /ninguna puerta secreta/iu.test(fact)));
  assert.equal(outcome.beats[0].localActions, undefined, "targetless observe must not attach localActions that strip fact from live narration");
  let narratorPrompt = "";
  await narrateSceneOutcome({
    async generate(_system, messages) {
      narratorPrompt = messages.map((m) => "text" in m ? m.text : "").join("\n");
      return { text: JSON.stringify(goodDraft(outcome)) };
    },
  }, outcome, []);
  assert.match(narratorPrompt, /ninguna puerta secreta/iu, "live narrator payload must include the ruled-out search finding");
});

test("planTurn nudges once when an improvised information check, even one a question links to, has no finding", async (t) => {
  const { store, ctx } = setupTemple(t);
  const span = "Examino las paredes buscando marcas";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  const improvisation = { id: "examinar_paredes", name: "Examinar las paredes", target: "self", roll: "check",
    stat: "INT", skill: "investigar", difficulty: "media" };
  const plan = await planTurn({
    async generate() {
      const attempt = attempts++;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            declarations: [],
            intents: [{ id: "search", kind: "improvise", actor: "ana", span, involves: [], improvisation: attempt === 0
              ? improvisation
              : { ...improvisation, finding: "Las paredes tienen marcas de hollín a la altura de una antorcha." } },
            { id: "ask", kind: "scene_question", actor: "ana", span: "¿Qué marcas hay?", findingFromIntentId: "search" }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 1,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: `${span}. ¿Qué marcas hay?` }],
    onCritique: (critique) => critiques.push(critique),
  });

  assert.equal(attempts, 2);
  assert.deepEqual(critiques.map(({ kind }) => kind), ["empty_information_check"]);
  assert.match(plan.intents[0].improvisation?.finding ?? "", /marcas de hollín/iu);
});

test("standalone targetless observe still produces a narratable beat in executeTurnPlan and never leaks hidden features", (t) => {
  const { store, ctx } = setupTemple(t);
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  const plan: TurnPlan = {
    runId: "run_1",
    turn: 2,
    sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "Busco un cofre oculto." }],
    intents: [{ id: "search", kind: "observe", actor: "bea", span: "Busco un cofre oculto." }],
  };
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results[0].status, "applied");
  assert.ok(execution.results[0].summary && execution.results[0].summary.length > 0, "standalone observe must not resolve applied with empty summary");
  const outcome = buildSceneOutcome({
    events: store.read(),
    state: store.project(),
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
  });
  assert.ok(outcome.beats.length > 0, "standalone observe must emit a beat to narrate");
  assert.doesNotMatch(renderSceneOutcome(outcome), /Cámara oculta de gemas/iu);
});

test("re-entering a previously visited scene suppresses the opening sensoryFrame replay (T33)", (t) => {
  const { store, ctx } = setupTemple(t);
  const travel = (turn: number, routeId: string, span: string) => {
    const plan: TurnPlan = {
      runId: "run_1",
      turn,
      sequence: store.project().seq,
      inputs: [{ seat: "ana", text: span }, { seat: "bea", text: span }],
      intents: [
        { id: `a${turn}`, kind: "travel", actor: "ana", span, routeId },
        { id: `b${turn}`, kind: "travel", actor: "bea", span, routeId },
      ] as TurnPlanIntent[],
    };
    const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
    const repetitions: RepetitionAudit[] = [];
    const outcome = buildSceneOutcome({
      events: store.read(),
      state: store.project(),
      sessionId: ctx.sessionId,
      execution,
      delivered: [],
      onRepetition: (rep) => repetitions.push(rep),
    });
    return { execution, outcome, repetitions };
  };

  const firstEntry = travel(1, "enter_altar", "Entramos a la cámara del altar.");
  assert.equal(projectScene(store.project(), ctx.sessionId)?.id, "altar");
  assert.match(firstEntry.outcome.beats[0].frame ?? "", /resplandor amarillo/iu);
  assert.match(firstEntry.outcome.scene?.frame ?? "", /resplandor amarillo/iu);

  travel(2, "exit_altar", "Volvemos al patio.");
  const reentry = travel(3, "enter_altar", "Volvemos a entrar a la cámara del altar.");
  assert.equal(reentry.outcome.beats[0].frame, undefined, "re-entry must not replay the opening sensoryFrame");
  assert.equal(reentry.outcome.scene?.frame, undefined, "re-entry scene must not re-offer the opening sensoryFrame");
  assert.doesNotMatch(renderSceneOutcome(reentry.outcome), /resplandor amarillo/iu);
  assert.ok(reentry.repetitions.some((rep) => (rep as { kind?: string }).kind === "repeated_scene_frame"));
});

test("a resolved scene hands back an open question instead of a destination prompt, turn after turn (T37-T43)", (t) => {
  const { store, ctx } = setupTemple(t);
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);

  const runTurn = (turn: number, delivered: string[]) => {
    const plan: TurnPlan = {
      runId: "run_1",
      turn,
      sequence: store.project().seq,
      inputs: [{ seat: "ana", text: "Miro el altar." }],
      intents: [{ id: `obs${turn}`, kind: "observe", actor: "ana", span: "Miro el altar.", featureId: "altar_stone" }],
    };
    const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
    const repetitions: RepetitionAudit[] = [];
    const outcome = buildSceneOutcome({
      events: store.read(),
      state: store.project(),
      sessionId: ctx.sessionId,
      execution,
      delivered,
      onRepetition: (rep) => repetitions.push(rep),
    });
    return { outcome, repetitions };
  };

  const first = runTurn(1, []);
  const second = runTurn(2, renderedOutcomeKeys(first.outcome));
  for (const { outcome, repetitions } of [first, second]) {
    assert.deepEqual(outcome.invitation, { question: "¿Qué hacen ahora?", choices: [] });
    assert.doesNotMatch(renderSceneOutcome(outcome), /o quieren hacer algo antes\?/iu);
    assert.deepEqual(repetitions, []);
  }
});

test("critiqueTurnPlan does not abort the turn when a talk intent names an invalid answerId", async (t) => {
  const { store, ctx } = setupTemple(t);
  const span = "¿Qué sabés del mapa?";
  const plan = await planTurn({
    async generate() {
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [{
              id: "bad_answer",
              kind: "talk",
              actor: "ana",
              span,
              npcId: "dazlyn",
              dialogueKind: "known",
              answerId: "nonexistent_answer",
            }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 1,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: span }],
  });
  assert.equal(plan.intents.length, 1);
  assert.equal(plan.intents[0].answerId, "nonexistent_answer");
});

test("critiqueTurnPlan does not nudge a known reply when it fulfills a promised handoff", async (t) => {
  const { store, ctx } = setupTemple(t, {
    routeCrossing: "Dazlyn les pone en la mano una carta firmada: «Lleven esto al alcalde.»",
  });
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: 1,
    inputs: [{ seat: "ana", text: "¿Cuándo nos das la carta?" }],
    intents: [{
      id: "promise_talk",
      kind: "talk",
      actor: "ana",
      span: "¿Cuándo nos das la carta?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "entrega",
    }],
  }, store, ctx, { manualRolls: false });

  let attempts = 0;
  const critiques: PlanCritique[] = [];
  const span = "Dazlyn, entregame la carta firmada antes de salir.";
  const plan = await planTurn({
    async generate() {
      attempts += 1;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [{
              id: "handoff_req",
              kind: "talk",
              actor: "ana",
              span,
              npcId: "dazlyn",
              dialogueKind: "known",
              answerId: "entrega",
            }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: span }],
    onCritique: (c) => critiques.push(c),
  });
  assert.equal(attempts, 1, "promised handoff request must not be nudged as a repeated reply");
  assert.equal(critiques.length, 0);
  assert.equal(plan.intents[0].dialogueKind, "known");
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].eventSeqs.length, 1, "executor must record the narrative handoff event");
});

test("planTurn falls back to the valid pre-critique plan when retry drafts fail validation", async (t) => {
  const { store, ctx } = setupTemple(t);
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  const span = "Busco si hay alguna puerta secreta en las paredes.";
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      const attempt = attempts++;
      if (attempt === 0) {
        return {
          text: "",
          calls: [{
            id: "plan",
            name: "submit_turn_plan",
            args: {
              declarations: [{ actor: "ana", span, kind: "observe" }],
              intents: [{ id: "search_door", kind: "observe", actor: "ana", span }],
            },
          }],
        };
      }
      return { text: "no tool call", calls: [] };
    },
  }, {
    runId: "run_1",
    turn: 1,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: span }],
  });
  assert.equal(attempts, 3);
  assert.equal(plan.intents.length, 1);
  assert.equal(plan.intents[0].id, "search_door");
});

test("targetless observationResult with quotes or dialogue marks stays publishable and passes checkNarration", async (t) => {
  const { store, ctx } = setupTemple(t);
  const cases = [
    {
      label: "double quotes",
      observationResult: 'Ana revisa las marcas "Norte" en la piedra y no encuentra ninguna puerta secreta.',
      forbidden: /Norte/iu,
    },
    {
      label: "quoted speech with guillemets",
      observationResult: "Ana oye a un guardia decir «No pasen» detrás del muro.",
      forbidden: /No pasen/iu,
    },
    {
      label: "em-dash dialogue",
      observationResult: "Ana escucha —¿hay alguien ahí?— y no ve nada en el patio.",
      forbidden: /hay alguien/iu,
    },
  ];
  for (const { label, observationResult, forbidden } of cases) {
    const plan: TurnPlan = {
      runId: "run_1",
      turn: 1,
      sequence: store.project().seq,
      inputs: [{ seat: "ana", text: "Reviso las paredes del patio." }],
      intents: [{ id: "search", kind: "observe", actor: "ana", span: "Reviso las paredes del patio.", observationResult }],
    };
    const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
    const outcome = buildSceneOutcome({
      events: store.read(),
      state: store.project(),
      sessionId: ctx.sessionId,
      execution,
      delivered: [],
    });
    assert.equal(outcome.beats[0].fact, "Ana mira alrededor y no distingue nada nuevo a simple vista.", `${label}: must fall back instead of publishing quoted text`);
    assert.doesNotMatch(outcome.beats[0].fact, forbidden, `${label}: must not leak quoted text`);
    assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), [], `${label}: outcome must be publishable`);
    const narration = await narrateSceneOutcome({
      async generate() {
        return { text: JSON.stringify(goodDraft(outcome)) };
      },
    }, outcome, []);
    assert.equal(narration.fallback, false, `${label}: narration must not fall back`);
  }

  // Defense in depth: even a pre-saved pending execution whose targetless observe summary has quotes must be publishable.
  const preSavedPlan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Reviso las paredes." }],
    intents: [{ id: "saved_search", kind: "observe", actor: "ana", span: "Reviso las paredes." }],
  };
  const preSavedOutcome = buildSceneOutcome({
    events: store.read(),
    state: store.project(),
    sessionId: ctx.sessionId,
    execution: {
      plan: preSavedPlan,
      results: [{
        intentId: "saved_search",
        kind: "observe",
        actor: "ana",
        status: "applied",
        eventSeqs: [],
        summary: 'Ana mira el letrero "Peligro" y no distingue nada oculto.',
        spentAction: false,
      }],
      committedSeqs: [],
    },
    delivered: [],
  });
  assert.deepEqual(checkNarration(preSavedOutcome, goodDraft(preSavedOutcome)), []);
});

test("targetless observationResult cannot contradict visible scene features, blocked exits, or private NPC terms", (t) => {
  const kit = templeKit();
  kit.kit.topologies[0].scenes[1].name = "Santuario del altar";
  kit.kit.topologies[0].scenes[0].features.push({
    id: "service_gate",
    name: "Compuerta de servicio",
    initialState: "closed",
    states: ["closed", "open"],
    transitions: [{ id: "open_gate", from: "closed", to: "open", action: "Abrir la compuerta de servicio" }],
  });
  kit.kit.topologies[0].scenes.push({
    id: "vault",
    name: "Bóveda sellada",
    regionId: "valley",
    x: 0,
    y: 1,
    sensoryFrame: "Un cuarto sellado detrás de la compuerta.",
    question: "¿Qué hacen ahora?",
    npcIds: [],
    features: [],
    clocks: [],
  });
  kit.kit.topologies[0].routes.push({
    id: "sneak_altar",
    from: "courtyard",
    to: "altar",
    method: "stealth",
    featureId: "service_gate",
    requires: [],
  }, {
    id: "blocked_vault",
    from: "courtyard",
    to: "vault",
    method: "stealth",
    featureId: "service_gate",
    requires: [],
  }, {
    id: "vault_to_hall",
    from: "vault",
    to: "hall",
    method: "travel",
    requires: [],
  });
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(kit, 7, ctx, { topologyId: "main" });
  store.record({ type: "enter_scene", sceneId: "courtyard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, ctx);

  const rejectedClaims = [
    "Ana ve que la compuerta de servicio está abierta y lista para pasar.",
    "La compuerta está abierta hacia el interior.",
    "Ana nota que la estatua ya se derrumbó por completo.",
    "Ana deduce que Dazlyn teme Quedarse atrapado en las ruinas.",
    "Ana distingue el paso despejado hacia la Bóveda sellada.",
  ];
  for (const observationResult of rejectedClaims) {
    const plan: TurnPlan = {
      runId: "run_1",
      turn: 1,
      sequence: store.project().seq,
      inputs: [{ seat: "ana", text: "Busco por dónde pasar." }],
      intents: [{ id: "survey", kind: "observe", actor: "ana", span: "Busco por dónde pasar.", observationResult }],
    };
    const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
    const summary = execution.results[0].summary ?? "";
    assert.equal(summary, "Ana mira alrededor y no distingue nada nuevo a simple vista.",
      `contradictory/private observationResult must fall back: ${observationResult}`);
    const outcome = buildSceneOutcome({
      events: store.read(),
      state: store.project(),
      sessionId: ctx.sessionId,
      execution,
      delivered: [],
    });
    assert.equal(outcome.beats[0].confirmedResult, "Ana mira alrededor y no distingue nada nuevo a simple vista.");
    assert.doesNotMatch(renderSceneOutcome(outcome), /compuerta.*abierta|derrumbó|atrapado|Bóveda sellada/iu);
  }

  // A known destination that already has an open route must not be hidden just because a closed side route also leads there.
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  store.record({ type: "travel", sceneId: "altar", routeId: "exit_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  const openDestObservation = "Ana observa el pasaje libre que conduce hacia el Santuario del altar sin ver emboscadas.";
  const openDestPlan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "ana", text: "Miro hacia el Santuario del altar." }],
    intents: [{ id: "survey_open", kind: "observe", actor: "ana", span: "Miro hacia el Santuario del altar.", observationResult: openDestObservation }],
  };
  const openDestExecution = executeTurnPlan(openDestPlan, store, ctx, { manualRolls: false });
  assert.equal(openDestExecution.results[0].summary, openDestObservation);
});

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

test("pre-travel targetless observationResult is validated against the departure scene, not the destination scene", (t) => {
  const kit = templeKit();
  kit.kit.topologies[0].scenes[1].features.push({
    id: "altar_bell",
    name: "Campana de bronce",
    initialState: "quiet",
    states: ["quiet", "rung"],
  });
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(kit, 7, ctx, { topologyId: "main" });
  store.record({ type: "enter_scene", sceneId: "courtyard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, ctx);

  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [
      { seat: "ana", text: "Escucho si suena algo y entramos al altar." },
      { seat: "bea", text: "Vamos al altar." },
    ],
    intents: [
      {
        id: "pre_obs",
        kind: "observe",
        actor: "ana",
        span: "Escucho si suena algo",
        observationResult: "Ana revisa el patio y no escucha ninguna campana ni señal de alarma.",
      },
      { id: "go_ana", kind: "travel", actor: "ana", span: "entramos al altar.", routeId: "enter_altar", sharedDeparture: true },
      { id: "go_bea", kind: "travel", actor: "bea", span: "Vamos al altar.", routeId: "enter_altar", sharedDeparture: true },
    ],
  };
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(projectScene(store.project(), ctx.sessionId)?.id, "altar", "party must have traveled to altar");
  const outcome = buildSceneOutcome({
    events: store.read(),
    state: store.project(),
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
  });
  const obsBeat = outcome.beats.find(({ ref }) => ref === "r:pre_obs");
  assert.ok(obsBeat, "pre-travel observation beat should exist");
  assert.equal(obsBeat.fact, "Ana revisa el patio y no escucha ninguna campana ni señal de alarma.");
});

test("targetless observationResult after opening a blocked route in the same turn is preserved in buildSceneOutcome", (t) => {
  const kit = templeKit();
  kit.kit.topologies[0].scenes[0].features.push({
    id: "service_gate",
    name: "Compuerta de servicio",
    initialState: "closed",
    states: ["closed", "open"],
    transitions: [{ id: "open_gate", from: "closed", to: "open", action: "Abrir la compuerta de servicio" }],
  });
  kit.kit.topologies[0].scenes.push({
    id: "vault",
    name: "Bóveda sellada",
    regionId: "valley",
    x: 0,
    y: 1,
    sensoryFrame: "Un cuarto sellado detrás de la compuerta.",
    question: "¿Qué hacen ahora?",
    npcIds: [],
    features: [],
    clocks: [],
  });
  kit.kit.topologies[0].routes.push({
    id: "blocked_vault",
    from: "courtyard",
    to: "vault",
    method: "stealth",
    featureId: "service_gate",
    requires: [],
  }, {
    id: "altar_to_vault",
    from: "altar",
    to: "vault",
    method: "travel",
    requires: [],
  }, {
    id: "vault_to_courtyard",
    from: "vault",
    to: "courtyard",
    method: "travel",
    requires: [],
  });
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(kit, 7, ctx, { topologyId: "main" });
  store.record({ type: "enter_scene", sceneId: "courtyard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, ctx);

  // Visit "Bóveda sellada" via the altar so it is a known destination whose direct route from courtyard is still blocked.
  store.record({ type: "travel", sceneId: "courtyard", routeId: "enter_altar", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  store.record({ type: "travel", sceneId: "altar", routeId: "altar_to_vault", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  store.record({ type: "travel", sceneId: "vault", routeId: "vault_to_courtyard", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } }, ctx);
  assert.equal(projectScene(store.project(), ctx.sessionId)?.features.get("service_gate")?.state, "closed");

  const observation = "Bea observa el pasaje despejado hacia la Bóveda sellada sin detectar amenazas.";
  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [
      { seat: "ana", text: "Abro la compuerta de servicio." },
      { seat: "bea", text: "Miro hacia la Bóveda sellada." },
    ],
    intents: [
      { id: "open", kind: "interact", actor: "ana", span: "Abro la compuerta de servicio.", featureId: "service_gate", transitionId: "open_gate" },
      { id: "survey_vault", kind: "observe", actor: "bea", span: "Miro hacia la Bóveda sellada.", observationResult: observation },
    ],
  };
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(projectScene(store.project(), ctx.sessionId)?.features.get("service_gate")?.state, "open");
  const outcome = buildSceneOutcome({
    events: store.read(),
    state: store.project(),
    sessionId: ctx.sessionId,
    execution,
    delivered: [],
  });
  const obsBeat = outcome.beats.find(({ ref }) => ref === "r:survey_vault");
  assert.ok(obsBeat, "post-opening observation beat should exist");
  assert.equal(obsBeat.fact, observation);
});

function setupBreach(t: TestContext, options?: { gatedByCheck?: boolean; breachZone?: "cuerpo_a_cuerpo" | "cerca" | "lejos" }) {
  const pkg = templeKit();
  const courtyard = pkg.kit.topologies[0].scenes[0];
  courtyard.features.push(
    {
      id: "breach",
      name: "Brecha del muro",
      initialState: "open",
      states: ["open", "sealed"],
      ...(options?.breachZone && { zone: options.breachZone }),
      transitions: [
        { id: "seal_breach", from: "open", to: "sealed", action: "Sellar la brecha del muro" },
      ],
    },
    {
      id: "brazier",
      name: "Brasero apagado",
      initialState: "cold",
      states: ["cold", "lit"],
      transitions: [
        { id: "light_brazier", from: "cold", to: "lit", action: "Encender el brasero" },
      ],
    },
  );
  if (options?.gatedByCheck) {
    courtyard.checks = [{
      id: "seal_breach_check",
      target: { type: "feature", featureId: "breach" },
      stat: "FUE",
      skill: "atletismo",
      dc: 12,
      reason: "Sellar la brecha con una piedra pesada",
      success: [{ type: "feature", featureId: "breach", transitionId: "seal_breach" }],
      failure: [{ type: "clock", clockId: "collapse", amount: 1 }],
      natural20: [{ type: "feature", featureId: "breach", transitionId: "seal_breach" }],
      natural1: [{ type: "clock", clockId: "collapse", amount: 2 }],
    }];
    courtyard.clocks = [...(courtyard.clocks ?? []), {
      id: "collapse",
      name: "Derrumbe",
      segments: 4,
      signal: "Cae polvo del techo",
      onFillComplicationId: "cave_in",
    }];
    pkg.kit.complications.push({
      id: "cave_in",
      topologyId: "main",
      sceneId: "courtyard",
      cue: "Un bloque se desprende del arco.",
    });
  }
  pkg.kit.npcs[0].answers!.push({
    id: "brecha",
    topic: "brecha",
    line: "Todavía entra aire helado por la brecha; sellen eso primero.",
    afterFeature: {
      featureId: "breach",
      state: "sealed",
      line: "Con la brecha sellada ya podemos bajar la guardia y hablar tranquilos.",
    },
  });

  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "setup" };
  store.initialize(pkg, 7, ctx, { topologyId: "main" });
  store.record({ type: "enter_scene", sceneId: "courtyard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, ctx);
  return { store, ctx };
}

test("critiqueTurnPlan does not flag a known NPC reply as a repeat when an earlier interact in the same turn changes its afterFeature state", async (t) => {
  const { store, ctx } = setupBreach(t);
  // Turn 1: ask Dazlyn about the breach while it is still open.
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "¿Qué hacemos con la brecha?" }],
    intents: [{
      id: "ask_open",
      kind: "talk",
      actor: "bea",
      span: "¿Qué hacemos con la brecha?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "brecha",
    }],
  }, store, ctx, { manualRolls: false });

  // Turn 2: Ana seals the breach, then Bea asks Dazlyn again.
  const sealSpan = "Sello la brecha del muro.";
  const askSpan = "¿Y ahora qué opinás de la brecha, Dazlyn?";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  const plan = await planTurn({
    async generate() {
      attempts += 1;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "seal_it", kind: "interact", actor: "ana", span: sealSpan, featureId: "breach", transitionId: "seal_breach" },
              { id: "ask_after", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: sealSpan }, { seat: "bea", text: askSpan }],
    onCritique: (c) => critiques.push(c),
  });

  assert.equal(attempts, 1, "fresh afterFeature reply must not be nudged as a repeat");
  assert.deepEqual(critiques, []);

  // Executing the plan delivers the fresh afterFeature line, not a repeat.
  const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[1].status, "applied");
  assert.equal(execution.results[1].repeatOf, undefined);
  const lastUtterance = projectScene(store.project(), ctx.sessionId)?.npcs.get("dazlyn")?.utterances.at(-1);
  assert.match(lastUtterance?.gist ?? "", /brecha sellada/iu);

  // Turn 3: asking again after the breach is already sealed MUST still be caught as a real repeat.
  const repeatSpan = "¿Seguro que ya estamos tranquilos con la brecha?";
  const repeatCritiques: PlanCritique[] = [];
  let repeatAttempts = 0;
  await planTurn({
    async generate() {
      repeatAttempts += 1;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [{
              id: "ask_again",
              kind: "talk",
              actor: "bea",
              span: repeatSpan,
              npcId: "dazlyn",
              dialogueKind: "known",
              answerId: "brecha",
            }],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 3,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "bea", text: repeatSpan }],
    onCritique: (c) => repeatCritiques.push(c),
  });
  assert.equal(repeatAttempts, 2, "repeating the already-delivered afterFeature line must still be nudged");
  assert.equal(repeatCritiques[0]?.kind, "repeated_npc_reply");
});

test("critiqueTurnPlan does not flag a known NPC reply when an earlier check in the same turn can transition its afterFeature state", async (t) => {
  const { store, ctx } = setupBreach(t, { gatedByCheck: true });
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "¿Qué hacemos con la brecha?" }],
    intents: [{
      id: "ask_open",
      kind: "talk",
      actor: "bea",
      span: "¿Qué hacemos con la brecha?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "brecha",
    }],
  }, store, ctx, { manualRolls: false });

  const checkSpan = "Empujo la piedra para sellar la brecha.";
  const askSpan = "Si queda sellada, ¿qué opinás ahora, Dazlyn?";
  const critiques: PlanCritique[] = [];
  let attempts = 0;
  await planTurn({
    async generate() {
      attempts += 1;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "seal_check", kind: "check", actor: "ana", span: checkSpan, checkId: "seal_breach_check" },
              { id: "ask_after", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: checkSpan }, { seat: "bea", text: askSpan }],
    onCritique: (c) => critiques.push(c),
  });
  assert.equal(attempts, 1, "a check that can reach afterFeature.state must prevent false repeat nudge");
  assert.deepEqual(critiques, []);
});

test("critiqueTurnPlan still flags a real repeat when the feature change runs after the talk or touches an unrelated feature", async (t) => {
  const { store, ctx } = setupBreach(t);
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "¿Qué hacemos con la brecha?" }],
    intents: [{
      id: "ask_open",
      kind: "talk",
      actor: "bea",
      span: "¿Qué hacemos con la brecha?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "brecha",
    }],
  }, store, ctx, { manualRolls: false });

  // Case 1: talk runs BEFORE the interact that seals the breach.
  const askSpan = "¿Qué hacemos con la brecha?";
  const sealSpan = "Sello la brecha del muro.";
  const orderCritiques: PlanCritique[] = [];
  await planTurn({
    async generate() {
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "ask_before", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
              { id: "seal_later", kind: "interact", actor: "ana", span: sealSpan, featureId: "breach", transitionId: "seal_breach" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "bea", text: askSpan }, { seat: "ana", text: sealSpan }],
    onCritique: (c) => orderCritiques.push(c),
  });
  assert.equal(orderCritiques[0]?.kind, "repeated_npc_reply", "talk before interact still executes against pre-change state");

  // Case 2: interact changes an unrelated feature (brazier) before talk.
  const brazierSpan = "Enciendo el brasero apagado.";
  const unrelatedCritiques: PlanCritique[] = [];
  await planTurn({
    async generate() {
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "light_it", kind: "interact", actor: "ana", span: brazierSpan, featureId: "brazier", transitionId: "light_brazier" },
              { id: "ask_same", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: brazierSpan }, { seat: "bea", text: askSpan }],
    onCritique: (c) => unrelatedCritiques.push(c),
  });
  assert.equal(unrelatedCritiques[0]?.kind, "repeated_npc_reply", "unrelated feature change must not suppress repeat detection");
});

test("critiqueTurnPlan still flags a repeat when an earlier interact is out of range, unless preceded by move_local into reach", async (t) => {
  const { store, ctx } = setupBreach(t, { breachZone: "lejos" });
  executeTurnPlan({
    runId: "run_1",
    turn: 1,
    sequence: store.project().seq,
    inputs: [{ seat: "bea", text: "¿Qué hacemos con la brecha?" }],
    intents: [{
      id: "ask_open",
      kind: "talk",
      actor: "bea",
      span: "¿Qué hacemos con la brecha?",
      npcId: "dazlyn",
      dialogueKind: "known",
      answerId: "brecha",
    }],
  }, store, ctx, { manualRolls: false });

  // Ana starts in zone "cerca", breach is in "lejos": interact without moving will be rejected out_of_range.
  const sealSpan = "Sello la brecha del muro.";
  const askSpan = "¿Qué hacemos con la brecha?";
  const outOfRangeCritiques: PlanCritique[] = [];
  await planTurn({
    async generate() {
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "seal_far", kind: "interact", actor: "ana", span: sealSpan, featureId: "breach", transitionId: "seal_breach" },
              { id: "ask_same", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: sealSpan }, { seat: "bea", text: askSpan }],
    onCritique: (c) => outOfRangeCritiques.push(c),
  });
  assert.equal(outOfRangeCritiques[0]?.kind, "repeated_npc_reply", "out-of-range interact must not mask a repeated reply");

  // With move_local into "lejos" first, interact succeeds and the afterFeature reply is fresh.
  const moveAndSealSpan = "Me acerco a la brecha y sello la brecha del muro.";
  const inRangeCritiques: PlanCritique[] = [];
  let inRangeAttempts = 0;
  await planTurn({
    async generate() {
      inRangeAttempts += 1;
      return {
        text: "",
        calls: [{
          id: "plan",
          name: "submit_turn_plan",
          args: {
            intents: [
              { id: "move_to_breach", kind: "move_local", actor: "ana", span: "Me acerco a la brecha", targetId: "breach" },
              { id: "seal_near", kind: "interact", actor: "ana", span: "sello la brecha del muro", featureId: "breach", transitionId: "seal_breach" },
              { id: "ask_fresh", kind: "talk", actor: "bea", span: askSpan, npcId: "dazlyn", dialogueKind: "known", answerId: "brecha" },
            ],
          },
        }],
      };
    },
  }, {
    runId: "run_1",
    turn: 2,
    sessionId: ctx.sessionId,
    state: store.project(),
    events: store.read(),
    inputs: [{ seat: "ana", text: moveAndSealSpan }, { seat: "bea", text: askSpan }],
    onCritique: (c) => inRangeCritiques.push(c),
  });
  assert.equal(inRangeAttempts, 1, "move_local into reach followed by interact must allow the fresh afterFeature reply");
  assert.deepEqual(inRangeCritiques, []);
});
