import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { buildSceneOutcome, narrateSceneOutcome, renderedOutcomeKeys, renderSceneOutcome } from "../src/scene-outcome.js";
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
