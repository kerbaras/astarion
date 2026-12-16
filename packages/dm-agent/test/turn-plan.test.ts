import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { projectScene, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { DmModel, Reply } from "../src/model.js";
import { createGameServer } from "../src/serve.js";
import {
  planTurn,
  TURN_PLAN_KINDS,
  turnPlanIntentSchema,
} from "../src/turn-plan.js";
import type { TurnPlan } from "../src/turn-plan.js";
import { executeTurnPlan, narrateTurnOutcome } from "../src/turn-plan-executor.js";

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

function setupStore(t: TestContext, dc = 12) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  store.initialize(sluiceKit(dc), 7, { ...ctx, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, { ...ctx, actor: "setup" });
  return { store, ctx };
}

test("closed catalog enforces exact 14 kinds and Brain planner exposes only submit_turn_plan", async (t) => {
  assert.deepEqual([...TURN_PLAN_KINDS], [
    "attack", "skill", "item", "stunt", "move_local", "travel",
    "check", "talk", "help", "flee", "interact", "query", "defend", "rest",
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

test("executor enforces movement + primary action budget, read-only queries, and typed rejections", (t) => {
  const { store, ctx } = setupStore(t);
  const beforeSeq = store.read().at(-1)!.seq;

  const plan: TurnPlan = {
    runId: "run_1",
    turn: 1,
    sequence: beforeSeq,
    inputs: [{ seat: "ana", text: "¿PV? Me acerco, enciendo el farol y viajo." }],
    intents: [
      { id: "q1", kind: "query", actor: "ana", span: "¿Cuántos PV tengo?", question: "¿Cuántos PV tengo?" },
      { id: "m1", kind: "move_local", actor: "ana", span: "Me acerco", zone: "cuerpo_a_cuerpo" },
      { id: "m2", kind: "move_local", actor: "ana", span: "Me alejo", zone: "lejos" },
      { id: "unauth", kind: "rest", actor: "bea", span: "Bea descansa sin enviar turno", restKind: "corto" },
      { id: "a1", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      { id: "a2", kind: "travel", actor: "ana", span: "Voy a la sala", routeId: "enter_travel" },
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

test("hosted runtime 2 server selector, queries, manual roll continuation across restart, and runtime-1 isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let planCalls = 0;
  const fakeModel: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (tools.some((tool) => tool.name === "submit_turn_plan")) {
        planCalls++;
        const userMessages = messages.filter((m): m is { role: "user"; text: string } => m.role === "user");
        const lastUser = userMessages.at(-1)?.text ?? "";
        if (lastUser.includes("fuerzo")) {
          return {
            text: "",
            calls: [{
              id: `plan_${planCalls}`,
              name: "submit_turn_plan",
              args: {
                intents: [
                  { id: "h1", kind: "help", actor: "hero_2", span: "ayudo", checkId: "force_door", helpedPlayerId: "hero_1", participation: "Sostengo la hoja" },
                  { id: "c1", kind: "check", actor: "hero_1", span: "fuerzo", checkId: "force_door", dependsOn: ["h1"] },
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
                  { id: "d1", kind: "talk", actor: "hero_1", span: "pregunto al Sereno", npcId: "guard", dialogueKind: "answer", clueId: "latch" },
                  { id: "t1", kind: "travel", actor: "hero_2", span: "entramos a la sala", routeId: "enter_travel", dependsOn: ["d1"] },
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
                { id: "t2", kind: "travel", actor: "hero_1", span: "caminamos hacia la salida", routeId: "walk" },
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

  // Default POST /games still creates runtime 1.
  const r1 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2 }),
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.runtime, undefined);

  // POST /games with runtime: 2 creates a hosted runtime-2 game.
  const r2 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2, runtime: 2 }),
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
    body: JSON.stringify({ kind: "action", turn: 2, inputId: "t2_a1", text: "le pregunto al Sereno por el pestillo" }),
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
