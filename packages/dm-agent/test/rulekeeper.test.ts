import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { propose, replay } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import { ARMORS, builtinPreset, CONSUMABLES, d20Ruleset, JOB_SKILLS, MONSTER_RANKS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { openEncounter } from "../src/combat-driver.js";
import { createDefaultContextSystem, tableKnowledge, withRulekeeper } from "../src/context-system.js";
import type { BrainContextRequest, ContextBundle, ContextTool } from "../src/context-system.js";
import { actTool } from "../src/act.js";
import type { DmModel, Reply } from "../src/model.js";
import { DmTracer, observeGeneration } from "../src/observability.js";
import type { TurnTrace } from "../src/observability.js";
import { commitTurnPlan, previewIntents, RULEKEEPER_SYSTEM } from "../src/rulekeeper.js";
import { citesPublicRules, engineRuleEntries, loadRulesManual, ruleEntries, searchRules } from "../src/rules-manual.js";
import type { RuleEntry } from "../src/rules-manual.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import { planTurn } from "../src/turn-plan.js";
import type { PlanContext, TurnPlan } from "../src/turn-plan.js";

const sessionId = "rk-test";

function setupSceneGame(t: TestContext) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const init = { sessionId, actor: "setup" };
  store.initialize(campaign, 43, init, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, init);
  const ana: CharacterSheet = {
    id: "ana", name: "Ana", job: "mago", gender: "femenino", weapon: "baston", armor: "ninguna",
    stats: { INT: 3, PER: 2, AGI: 1, VIT: 0, FUE: -1 }, trainedSkills: ["investigar", "saber_arcano", "percibir"], jobSkills: [],
    level: 1, xp: 0, hp: 10, maxHp: 10, mp: 10, maxMp: 10,
    inventory: { weapons: ["baston"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [], caido: false, zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
  store.record({ type: "set_sheet", playerId: "ana", sheet: ana }, init);
  return { store, ana, context: { sessionId, actor: "dm" } };
}

function brainRequest(store: SqliteCanonLog): BrainContextRequest {
  const events = store.read();
  const state = replay(events, d20Ruleset);
  return { sessionId, turn: 1, state, events, inputs: [], planContext: {} as PlanContext, knowledge: tableKnowledge(state, sessionId) };
}

const rulingModel = (ruling: object): DmModel => ({
  async generate(system): Promise<Reply> {
    assert.equal(system, RULEKEEPER_SYSTEM);
    return { calls: [{ id: "ruling-1", name: "submit_ruling", args: ruling }] };
  },
});

async function brainTools(model: DmModel, store: SqliteCanonLog) {
  const system = withRulekeeper(createDefaultContextSystem)({ sessionId, model });
  const bundle = await system.buildBrainContext(brainRequest(store)) as ContextBundle;
  return { system, bundle, tool: (name: string) => bundle.tools!.find(({ tool }) => tool.name === name) as ContextTool };
}

const inspectGate = { id: "i1", kind: "check", actor: "ana", span: "Inspecciono la compuerta.", checkId: "inspeccionar_compuerta" } as const;

test("rules manual cites docs/v2/rules.md and the engine's job skills, items and rank stat blocks", () => {
  const entries = [...loadRulesManual(), ...engineRuleEntries()];
  assert.equal(searchRules(entries, "¿Cómo funcionan ventaja y desventaja?")[0].source, "docs/v2/rules.md#core-roll");
  assert.match(searchRules(entries, "condiciones derribado")[0].text, /Derribado \(attacks against it have Ventaja/);
  assert.equal(searchRules(entries, "proyectil arcano", { kinds: ["spell"] })[0].id, "spell.proyectil_arcano");
  assert.match(searchRules(entries, "pocion de vida", { kinds: ["item"] })[0].text, /recupera 2d4 \+ 2 PV/);
  assert.match(entries.find(({ id }) => id === "creature.rank_S")!.text, /280 PV, DEF 18/);
  assert.ok(!entries.some(({ source }) => source.endsWith("#balance-targets-for-phase-2-simulated-sweeps")));
});

test("exact compendium lookup returns every engine definition, while broad searches return summaries", () => {
  const entries = engineRuleEntries();
  for (const skill of Object.values(JOB_SKILLS)) {
    const preset = builtinPreset(skill.id);
    assert.ok(preset, skill.id);
    assert.deepEqual(searchRules(entries, `spell.${skill.id}`)[0].data, { ...skill, preset });
  }
  for (const item of [...Object.values(WEAPONS), ...Object.values(ARMORS)]) {
    assert.deepEqual(searchRules(entries, `item.${item.id}`)[0].data, item);
  }
  for (const item of Object.values(CONSUMABLES)) {
    assert.deepEqual(searchRules(entries, `item.${item.id}`)[0].data, { ...item, preset: builtinPreset(item.id) });
  }
  for (const rank of Object.values(MONSTER_RANKS)) {
    assert.deepEqual(searchRules(entries, `creature.rank_${rank.rank}`)[0].data, rank);
  }
  assert.deepEqual(searchRules(entries, "Pocion de mana")[0].data, {
    ...CONSUMABLES.pocion_mana, preset: builtinPreset("pocion_mana"),
  });
  const summaries = searchRules(entries, "monstruos de rango", { kinds: ["creature"], limit: 2 });
  assert.equal(summaries.length, 2);
  assert.ok(summaries.every((entry) => !("data" in entry) && !("aliases" in entry)));
  assert.deepEqual(searchRules(entries, "spell.proyectil_arcano", { kinds: ["item"] }), []);
  const manualEntry = loadRulesManual().find(({ source }) => source.endsWith("#combat"))!;
  assert.deepEqual(searchRules(loadRulesManual(), manualEntry.id), [manualEntry]);
});

test("withRulekeeper adds Brain tools over kit creatures and the active scene's checks, keeping the base system", async (t) => {
  const { store } = setupSceneGame(t);
  const { system, bundle, tool } = await brainTools(rulingModel({}), store);
  assert.equal(system.id, "default+rulekeeper");
  assert.deepEqual(bundle.tools!.map(({ tool }) => tool.name), ["apply", "rules_lookup", "rules_ruling", "rules_preview"]);
  assert.equal(bundle.maxToolRounds, 3);
  assert.match(bundle.systemAddendum!, /única vía de tus propuestas al motor/);

  const checks = await tool("rules_lookup").execute({ query: "compuerta", kinds: ["check"] }) as { matches: { id: string; text: string }[] };
  assert.equal(checks.matches[0].id, "check.inspeccionar_compuerta");
  assert.match(checks.matches[0].text, /INT .*DC 12/);
  const creatures = await tool("rules_lookup").execute({ query: "jefe", kinds: ["creature"] }) as { matches: { source: string; text: string }[] };
  assert.ok(creatures.matches.some(({ source, text }) => source.startsWith("kit:") && /PV, DEF \d+/.test(text)));
  assert.deepEqual(await tool("rules_lookup").execute({}), { error: "✖ Invalid input: expected string, received undefined\n  → at query" });
});

test("the lookup tool finds the active kit's NPC blocks, alternate boss variants and props privately", async (t) => {
  const { store } = setupSceneGame(t);
  const { tool } = await brainTools(rulingModel({}), store);
  const lookup = async (query: string) => (await tool("rules_lookup").execute({ query }) as { matches: RuleEntry[] }).matches;
  const events = store.read();
  const { state } = brainRequest(store);
  const [vigia] = await lookup("vigia");
  assert.equal(vigia.id, "creature.npc.vigia");
  assert.match(vigia.text, /12 PV, DEF 11/);
  assert.deepEqual(vigia.data, {
    id: "vigia", name: "Mireya, la Vigía", rank: "E", isBoss: false, maxHp: 12, hp: 12, def: 11, attackBonus: 4,
    damageDice: { count: 1, sides: 6 }, damageBonus: 2, actionsPerRound: 1, xp: 25, traits: [],
    telegraphedSpecial: null, conditions: [], zone: "cuerpo_a_cuerpo", agi: 1,
  });
  const [queen] = await lookup("queen");
  assert.equal(queen.id, `creature.kit.${state.generatedWorld?.bossId}`);
  assert.deepEqual((await lookup("Reina Druida")).map(({ id }) => id), [queen.id]);
  for (const id of ["reina_guardiana", "reina_desconfiada"]) {
    const [variant] = await lookup(`creature.kit.${id}`);
    assert.equal(variant.id, `creature.kit.${id}`);
    assert.ok(variant.data && "tactics" in variant.data);
  }
  const [prop] = await lookup("carta_de_contencion");
  assert.equal(prop.id, "item.kit.carta_de_contencion");
  assert.ok(prop.data && "holderNpcId" in prop.data && !("releases" in prop.data) && !("fact" in prop.data));
  for (const entry of [vigia, queen, prop]) assert.equal(citesPublicRules([entry.id], d20Ruleset), false);
  assert.deepEqual(store.read(), events);
});

test("a replayed runtime-2 save looks up the same first boss variant that combat opens with", (t) => {
  const { store, ana, context } = setupSceneGame(t);
  const [run] = store.read();
  assert.equal(run.type, "run_started");
  assert.ok(run.payload.runtimeVersion === 3 && run.payload.topologyId);
  const { checkOptions: _checkOptions, topologyId, ...payload } = run.payload;
  const events: CanonEvent[] = [{ ...run, payload: { ...payload, runtimeVersion: 2, topologyId } }];
  const read = () => replay(events, d20Ruleset);
  const record = (command: Command) => {
    const event = propose(events, command, context, d20Ruleset);
    events.push(event);
    return event;
  };
  const cause = { sourceId: "setup" };
  record({ type: "enter_scene", sceneId: "crossroads", cause });
  record({ type: "enter_scene", sceneId: "boveda_de_raices", routeId: "bajar_al_umbral", cause });
  record({ type: "enter_scene", sceneId: "camara_del_portal", routeId: "irrupcion_forzada", cause });
  record({ type: "set_sheet", playerId: ana.id, sheet: ana });
  const state = read();
  assert.equal(state.run.runtimeVersion, 2);
  assert.equal(state.generatedWorld, undefined);
  const entries = ruleEntries(state, sessionId);
  const byId = searchRules(entries, "queen");
  const byName = searchRules(entries, "Reina Druida");
  assert.deepEqual(byId.map(({ id }) => id), ["creature.kit.reina_guardiana"]);
  assert.deepEqual(byName, byId);
  assert.equal(searchRules(entries, "reina_desconfiada")[0].title, "Reina Druida (reina_desconfiada)");
  const [initiative] = openEncounter(read, sessionId, ["queen"], record);
  assert.equal(initiative.type, "rule_resolved");
  const { combatants } = initiative.payload.args as { combatants: { id: string; monster?: object }[] };
  const { tactics: _tactics, ...monster } = byId[0].data as { tactics: unknown };
  assert.deepEqual(combatants.find(({ id }) => id === "queen")?.monster, monster);
});

test("rules_ruling is traced under the rulekeeper role and keeps an authored check's stat and DC", async (t) => {
  const { store } = setupSceneGame(t);
  const traces: TurnTrace[] = [];
  const tracer = new DmTracer((trace) => { traces.push(trace); });
  const model: DmModel = {
    generate: observeGeneration("Test", "rulekeeper-medium", {}, rulingModel({
      roll: "authored_check", checkId: "inspeccionar_compuerta", stat: "FUE", difficulty: "facil",
      reason: "La compuerta tiene una prueba autorizada.", citations: ["check.inspeccionar_compuerta", "invented"],
    }).generate),
  };
  const { tool } = await brainTools(model, store);
  let result: unknown;
  await tracer.turn(sessionId, {}, async () => {
    result = await tool("rules_ruling").execute({ actor: "ana", action: "Inspecciono la compuerta." });
    return "";
  });
  assert.deepEqual(result, {
    ruling: {
      roll: "authored_check", reason: "La compuerta tiene una prueba autorizada.", citations: ["check.inspeccionar_compuerta"],
      checkId: "inspeccionar_compuerta", stat: "INT", skill: "investigar", dc: 12, trained: true, bonus: 4,
    },
    intent: { kind: "check", checkId: "inspeccionar_compuerta" },
  });
  const observations = traces[0].observations;
  assert.ok(observations.some((entry) => entry.kind === "generation" && entry.name === "rulekeeper"));
  const span = observations.find((entry) => entry.kind === "tool" && entry.name === "rulekeeper.ruling");
  assert.deepEqual(span?.kind === "tool" && span.output, result);
  assert.ok(span!.end >= span!.start);
});

test("rules_ruling prices an improvised Prueba from the difficulty table and refuses rulings canon cannot back", async (t) => {
  const { store } = setupSceneGame(t);
  const improvised = await brainTools(rulingModel({
    roll: "check", stat: "INT", skill: "saber_arcano", difficulty: "dificil", reason: "Descifrar runas antiguas es incierto.", citations: [],
  }), store);
  assert.deepEqual(await improvised.tool("rules_ruling").execute({ actor: "ana", action: "Descifro las runas." }), {
    ruling: { roll: "check", reason: "Descifrar runas antiguas es incierto.", citations: [], difficulty: "dificil",
      stat: "INT", skill: "saber_arcano", dc: 16, trained: true, bonus: 4 },
    intent: { kind: "improvise", improvisation: { roll: "check", stat: "INT", difficulty: "dificil", skill: "saber_arcano" } },
  });
  const unknown = await brainTools(rulingModel({ roll: "authored_check", checkId: "nope", reason: "x", citations: [] }), store);
  assert.deepEqual(await unknown.tool("rules_ruling").execute({ actor: "ana", action: "Abro la puerta." }),
    { error: "La escena no tiene la prueba nope." });
  const vague = await brainTools(rulingModel({ roll: "check", stat: "AGI", reason: "x", citations: [] }), store);
  assert.deepEqual(await vague.tool("rules_ruling").execute({ actor: "ana", action: "Salto." }),
    { error: "Una Prueba improvisada necesita stat y difficulty." });
  assert.deepEqual(await vague.tool("rules_ruling").execute({ actor: "zoe", action: "Salto." }), { error: "Héroe desconocido: zoe" });
});

test("rules_preview runs drafts through the engine on a scratch log: no canon written, no dice rolled", async (t) => {
  const { store } = setupSceneGame(t);
  const before = store.read();
  const { tool } = await brainTools(rulingModel({}), store);
  const preview = await tool("rules_preview").execute({ intents: [
    inspectGate,
    { id: "i2", kind: "check", actor: "ana", span: "Fuerzo la reja.", checkId: "no_existe" },
  ] });
  const { results } = preview as { results: Record<string, unknown>[] };
  assert.deepEqual(results[0],
    { intentId: "i1", verdict: "needs_roll", roll: { playerId: "ana", label: "prueba de Investigar", roll: "1d20 + 3 (INT) + 1 (rango)" } });
  const { alternatives: _alternatives, ...rejected } = results[1];
  assert.deepEqual(rejected, { intentId: "i2", verdict: "rejected", code: "rule_rejected", reason: "No authored check no_existe in the active scene" });
  assert.deepEqual(store.read(), before);
});

test("rules_preview withholds what the engine would roll: opening combat, and anything after a pending roll", async (t) => {
  const { store } = setupSceneGame(t);
  const before = store.read();
  const { tool } = await brainTools(rulingModel({}), store);
  const combat = await tool("rules_preview").execute({ intents: [
    { id: "a1", kind: "attack", actor: "ana", span: "Le pego a la vigía.", targetId: "vigia" },
    { id: "a2", kind: "check", actor: "ana", span: "Inspecciono la compuerta.", checkId: "inspeccionar_compuerta" },
  ] });
  assert.deepEqual(combat, { committed: false, results: [
    { intentId: "a1", verdict: "rolls_at_commit" },
    { intentId: "a2", verdict: "after_roll" },
  ] });
  const fallback = await tool("rules_preview").execute({ intents: [
    inspectGate,
    { id: "f1", kind: "check", actor: "ana", span: "Si no, convenzo a la vigía.", checkId: "persuadir_vigia", fallbackFor: { intentId: "i1" } },
  ] }) as { results: { intentId: string; verdict: string }[] };
  assert.deepEqual(fallback.results.map(({ intentId, verdict }) => [intentId, verdict]), [["i1", "needs_roll"], ["f1", "after_roll"]]);
  assert.deepEqual(store.read(), before);
});

test("rules_preview reports a pass that hands initiative to attacking enemies as rolling at commit", async (t) => {
  const { store, context } = setupSceneGame(t);
  executeTurnPlan({ runId: sessionId, turn: 1, sequence: store.read().length, inputs: [],
    intents: [{ id: "a1", kind: "attack", actor: "ana", span: "Le pego a la vigía.", targetId: "vigia" }] }, store, context);
  const request = brainRequest(store);
  assert.equal(request.state.sessions.get(sessionId)?.combat?.actor, "ana");
  assert.deepEqual(previewIntents([{ id: "p", kind: "pass_turn", actor: "ana", span: "Paso turno" }], request),
    { committed: false, results: [{ intentId: "p", verdict: "rolls_at_commit" }] });
  assert.equal(store.read().length, request.events.length);
});

test("commitTurnPlan is the one gate to canon: the engine records the plan, traced as rulekeeper.commit", async (t) => {
  const { store, context } = setupSceneGame(t);
  const before = store.read().length;
  const traces: TurnTrace[] = [];
  const tracer = new DmTracer((trace) => { traces.push(trace); });
  const plan: TurnPlan = { runId: sessionId, turn: 1, sequence: before, inputs: [], intents: [inspectGate] };
  const preview = previewIntents(plan.intents, brainRequest(store));
  let execution: ReturnType<typeof commitTurnPlan> | undefined;
  await tracer.turn(sessionId, {}, async () => {
    execution = commitTurnPlan(plan, store, context, { manualRolls: true });
    return "";
  });
  assert.equal(execution!.results[0].status, "awaiting_roll");
  assert.equal(preview.results![0].verdict, "needs_roll");
  assert.equal(store.read().length, before + 1);
  assert.equal(store.read().at(-1)!.type, "roll_requested");
  assert.ok(traces[0].observations.some((entry) => entry.kind === "tool" && entry.name === "rulekeeper.commit"));
});

test("planTurn lets the Brain consult the Rulekeeper before submitting its plan", async (t) => {
  const { store } = setupSceneGame(t);
  const events = store.read();
  const brainCalls: Parameters<DmModel["generate"]>[] = [];
  const model: DmModel = {
    async generate(system, messages, tools): Promise<Reply> {
      if (system === RULEKEEPER_SYSTEM) {
        return { calls: [{ id: "r", name: "submit_ruling", args: {
          roll: "authored_check", checkId: "inspeccionar_compuerta", reason: "Prueba autorizada.", citations: [],
        } }] };
      }
      brainCalls.push([system, [...messages], tools]);
      if (brainCalls.length === 1) {
        return { calls: [{ id: "ask", name: "rules_ruling", args: { actor: "ana", action: "Inspecciono la compuerta." } }] };
      }
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [inspectGate],
      } }] };
    },
  };
  const plan = await planTurn(model, {
    runId: sessionId, turn: 1, sessionId, state: replay(events, d20Ruleset), events,
    inputs: [{ seat: "ana", text: "Inspecciono la compuerta." }],
    contextSystem: withRulekeeper(createDefaultContextSystem)({ sessionId, model }),
  });
  const [, messages, tools] = brainCalls[1];
  assert.ok(tools.some(({ name }) => name === "rules_ruling"));
  const answer = messages.find((message) => message.role === "tool" && message.call.name === "rules_ruling");
  assert.deepEqual(answer?.role === "tool" && (answer.result as { intent: unknown }).intent,
    { kind: "check", checkId: "inspeccionar_compuerta" });
  assert.deepEqual(plan.intents.map(({ kind, checkId }) => ({ kind, checkId })), [{ kind: "check", checkId: "inspeccionar_compuerta" }]);
});

test("a rules question the sheet cannot answer reaches the player only when it cites a public rule", async (t) => {
  const { store, context } = setupSceneGame(t);
  const query = (id: string, citations: string[]) => ({
    id, kind: "query", actor: "ana", span: "¿Qué pasa si saco un 1 natural?", question: "¿Qué pasa si saco un 1 natural?",
    ruleAnswer: { text: "Con un 1 natural fallás y además se complica algo; fuera de combate nadie muere por eso.", citations },
  }) as const;
  const answer = (citations: string[]) => {
    const plan: TurnPlan = { runId: sessionId, turn: 1, sequence: store.read().length, inputs: [], intents: [query(`q-${citations[0]}`, citations)] };
    return executeTurnPlan(plan, store, context).results[0];
  };
  const natural = searchRules(loadRulesManual(), "1 natural")[0];
  assert.match(natural.text, /^20 natural:.*1 natural: fail forward/);
  const cited = answer([natural.id]);
  assert.equal(cited.queryAnswer, "Con un 1 natural fallás y además se complica algo; fuera de combate nadie muere por eso.");
  assert.equal(cited.unansweredQuery, undefined);
  const potion = executeTurnPlan({ runId: sessionId, turn: 2, sequence: store.read().length, inputs: [], intents: [{
    id: "q-potion", kind: "query", actor: "ana", span: "¿Cuánto cura una poción de vida?", question: "¿Cuánto cura una poción de vida?",
    ruleAnswer: { text: "Una poción de vida cura 2d4 + 2 PV y beberla te cuesta la acción.", citations: ["item.pocion_vida"] },
  }] }, store, context).results[0];
  assert.equal(potion.queryAnswer, "Tenés 10 de 10 puntos de vida. Una poción de vida cura 2d4 + 2 PV y beberla te cuesta la acción.");
  const xp = executeTurnPlan({ runId: sessionId, turn: 2, sequence: store.read().length, inputs: [], intents: [{
    id: "q-xp", kind: "query", actor: "ana", span: "¿Cuánta experiencia da vencer a un monstruo?", question: "¿Cuánta experiencia da vencer a un monstruo?",
    ruleAnswer: { text: "Cada monstruo vencido da la XP de su rango a todos los presentes.", citations: ["rules.progression.1"] },
  }] }, store, context).results[0];
  assert.match(xp.queryAnswer ?? "", /Cada monstruo vencido da la XP de su rango a todos los presentes\.$/);
  assert.equal(xp.unansweredQuery, undefined);
  for (const citations of [["rules.made-up"], ["check.inspeccionar_compuerta"]]) {
    const refused = answer(citations);
    assert.equal(refused.queryAnswer, undefined);
    assert.equal(refused.unansweredQuery, true);
  }
});

const act = (ruling: object, store: SqliteCanonLog) => actTool(rulingModel(ruling), brainRequest(store));

test("act turns a free-form action into an engine-checked improvised Prueba the commit gate then adjudicates", async (t) => {
  const { store, context } = setupSceneGame(t);
  const before = store.read();
  const traces: TurnTrace[] = [];
  const tool = act({
    roll: "check", stat: "INT", skill: "saber_arcano", difficulty: "dificil", reason: "Descifrar runas antiguas es incierto.", citations: [],
  }, store);
  let result: unknown;
  await new DmTracer((trace) => { traces.push(trace); }).turn(sessionId, {}, async () => {
    result = await tool.execute({
      actor: "ana", action: "Descifro las runas de la compuerta.", name: "Descifrar las runas", targetId: "compuerta_lateral",
    });
    return "";
  });
  const { intent, verdict } = result as { intent: TurnPlan["intents"][number]; verdict: object };
  assert.deepEqual(intent, {
    id: "act_1", actor: "ana", span: "Descifro las runas de la compuerta.", kind: "improvise", targetId: "compuerta_lateral",
    improvisation: {
      id: "descifrar_las_runas", name: "Descifrar las runas", target: "any", roll: "check", stat: "INT", difficulty: "dificil", skill: "saber_arcano",
    },
  });
  assert.deepEqual(verdict, { intentId: "act_1", verdict: "needs_roll",
    roll: { playerId: "ana", label: "prueba de Saber arcano", roll: "1d20 + 3 (INT) + 1 (rango)" } });
  assert.deepEqual(store.read(), before, "act writes no canon");
  assert.ok(traces[0].observations.some((entry) => entry.kind === "tool" && entry.name === "rulekeeper.act"));

  const plan: TurnPlan = { runId: sessionId, turn: 1, sequence: before.length, inputs: [], intents: [intent] };
  assert.equal(commitTurnPlan(plan, store, context, { manualRolls: true }).results[0].status, "awaiting_roll");
  assert.equal(store.read().at(-1)!.type, "roll_requested");
});

test("act keeps authored checks and rollless moves canonical, and returns the engine's refusal instead of an intent", async (t) => {
  const { store } = setupSceneGame(t);
  const authored = await act({ roll: "authored_check", checkId: "inspeccionar_compuerta", reason: "Prueba autorizada.", citations: [] }, store)
    .execute({ actor: "ana", action: "Reviso la compuerta.", name: "Revisar la compuerta" }) as Record<string, any>;
  assert.deepEqual(authored.intent, { id: "act_1", actor: "ana", span: "Reviso la compuerta.", kind: "check", checkId: "inspeccionar_compuerta" });
  assert.equal(authored.verdict.verdict, "needs_roll");

  const narrative = await act({ roll: "none", reason: "Nada en juego.", citations: [] }, store)
    .execute({ actor: "ana", action: "Me siento junto al hito a descansar los pies.", name: "Sentarse junto al hito" }) as Record<string, any>;
  assert.deepEqual(narrative.intent.improvisation,
    { id: "sentarse_junto_al_hito", name: "Sentarse junto al hito", target: "any", roll: "none" });
  assert.equal(narrative.verdict.verdict, "legal");

  const spent = await act({ roll: "none", reason: "Beber no exige tirada.", citations: [] }, store).execute({
    actor: "ana", action: "Me tomo la poción de maná.", name: "Beber poción de maná", effect: { consumedItemIds: ["pocion_mana"] },
  }) as Record<string, any>;
  assert.equal(spent.intent, undefined, "a refused action yields no intent to submit");
  assert.equal(spent.verdict.verdict, "rejected");

  assert.deepEqual(await act({ roll: "attack", reason: "Un golpe.", citations: [] }, store)
    .execute({ actor: "ana", action: "Golpeo.", name: "Golpear" }),
  { ruling: { roll: "attack", reason: "Un golpe.", citations: [] }, error: "Un ataque necesita targetId." });
  assert.deepEqual(await act({}, store).execute({ actor: "zoe", action: "Salto.", name: "Saltar" }), { error: "Héroe desconocido: zoe" });
  assert.deepEqual(await act({ roll: "impossible", reason: "Nadie salta hasta la luna.", citations: [] }, store)
    .execute({ actor: "ana", action: "Salto hasta la luna.", name: "Saltar a la luna" }),
  { ruling: { roll: "impossible", reason: "Nadie salta hasta la luna.", citations: [] }, error: "El Rulekeeper lo juzga imposible." });
  assert.deepEqual(await act({ roll: "authored_check", checkId: "inspeccionar_compuerta", reason: "Prueba autorizada.", citations: [] }, store)
    .execute({ actor: "ana", action: "Reviso la compuerta con la poción en la mano.", name: "Revisar la compuerta",
      effect: { consumedItemIds: ["pocion_vida"] } }) as Record<string, unknown>,
  { ruling: { roll: "authored_check", reason: "Prueba autorizada.", citations: [], checkId: "inspeccionar_compuerta",
    stat: "INT", skill: "investigar", dc: 12, trained: true, bonus: 4 },
  error: "Una prueba o un recuerdo de la escena no lleva effect: declaralo en un intent propio." });
});

test("act aims a hostile maneuver at an NPC as an enemy, so the engine opens combat at commit", async (t) => {
  const { store } = setupSceneGame(t);
  const before = store.read();
  const trip = await act({ roll: "check", stat: "AGI", difficulty: "media", reason: "Ella se resiste.", citations: [] }, store).execute({
    actor: "ana", action: "Le barro las piernas a la vigía con el bastón.", name: "Barrer las piernas", targetId: "vigia", hostile: true,
    effect: { condition: "derribado" },
  }) as Record<string, any>;
  assert.equal(trip.intent.improvisation.target, "enemy");
  assert.deepEqual(await act({ roll: "check", stat: "AGI", difficulty: "media", reason: "Ella se resiste.", citations: [] }, store)
    .execute({ actor: "ana", action: "Barro las piernas.", name: "Barrer las piernas", hostile: true, effect: { condition: "derribado" } }),
  { ruling: { roll: "check", reason: "Ella se resiste.", citations: [], difficulty: "media", stat: "AGI", dc: 12, trained: false, bonus: 1 },
    error: "Una maniobra hostil necesita targetId." });
  assert.deepEqual(trip.verdict, { intentId: "act_1", verdict: "rolls_at_commit" });
  assert.deepEqual(store.read(), before);
});
