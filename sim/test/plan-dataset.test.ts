import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNarrationContext } from "@astarion/brain/context";
import { caseContext, runCase, validateCase } from "../src/plan-dataset.js";
import type { PlanCase } from "../src/plan-dataset.js";

const party: PlanCase["situation"]["party"] = [
  { id: "lu", name: "Lu", job: "guerrero", coins: 8 },
  { id: "tomi", name: "Tomi", job: "asesino" },
];

const buyRope: PlanCase = {
  id: "buy-rope",
  source: { dataset: "test" },
  situation: { kit: "datasets/brain-plans/kits/puerto-gris.json", sceneId: "mercado_redes", party },
  inputs: [{ id: "m1", seat: "lu", text: "Le compro una soga a Olga." }],
  plan: { intents: [{ id: "soga", kind: "buy", actor: "lu", span: "Le compro una soga a Olga.", npcId: "herrera", wareId: "soga" }] },
};

test("an accepted plan runs through the engine and renders its outcome", async () => {
  const result = await validateCase(buyRope);
  assert.equal(result.accepted, true, result.problem);
  assert.deepEqual(result.intents?.map(({ kind, status }) => [kind, status]), [["buy", "applied"]]);
  assert.match(result.call?.messages[0].role === "user" ? result.call.messages[0].text : "", /mercado_redes/);
});

test("a replayed case hands the Narrator its earlier beats as current-scene dialogue", async () => {
  const { run } = await runCase({
    ...buyRope,
    history: [{ ...buyRope, narration: "Olga le da la soga a Lu." }],
    inputs: [{ id: "m2", seat: "tomi", text: "Le compro otra soga a Olga." }],
    plan: { intents: [{ id: "soga2", kind: "buy", actor: "tomi", span: "Le compro otra soga a Olga.", npcId: "herrera", wareId: "soga" }] },
  });
  assert.ok(run);
  const context = buildNarrationContext(run.transcript, () => true);
  assert.deepEqual(context.previousScenesSummary, []);
  assert.deepEqual(context.currentSceneMessages.map(({ text }) => text), [
    "Le compro una soga a Olga.", "Olga le da la soga a Lu.", "Le compro otra soga a Olga.",
  ]);
});

test("a replayed case files the dialogue that left a scene under previous scenes", async () => {
  const say = "Vamos al mercado.";
  const { run } = await runCase({
    ...buyRope,
    situation: { ...buyRope.situation, sceneId: "taberna_ancla" },
    inputs: [{ id: "m1", seat: "lu", text: say }, { id: "m2", seat: "tomi", text: "Voy con vos." }],
    plan: { intents: [
      { id: "i1", kind: "travel", actor: "lu", span: say, routeId: "ir_mercado" },
      { id: "i2", kind: "travel", actor: "tomi", span: "Voy con vos.", routeId: "ir_mercado" },
    ] },
  });
  assert.ok(run);
  const context = buildNarrationContext(run.transcript, () => true);
  assert.deepEqual(context.currentSceneMessages, []);
  assert.deepEqual(context.previousScenesSummary, [{ speaker: "Lu", text: say }, { speaker: "Tomi", text: "Voy con vos." }]);
});

test("a plan the validator sends back for another attempt is rejected", async () => {
  const result = await validateCase({ ...buyRope, plan: { intents: [] } });
  assert.equal(result.accepted, false);
  assert.match(result.problem ?? "", /Le compro una soga a Olga/);
});

test("combat situations open the encounter before the plan", async () => {
  const text = "Le clavo la daga al lobo gris.";
  const result = await validateCase({
    id: "wolf",
    source: { dataset: "test" },
    situation: { kit: "datasets/brain-plans/kits/paso-del-lobo.json", sceneId: "sendero_pinos", party, combat: ["lobo_gris"] },
    inputs: [{ id: "m1", seat: "tomi", text }],
    plan: {
      intents: [{ id: "daga", kind: "attack", actor: "tomi", span: text, targetId: "lobo_gris" }],
      declarations: [{ actor: "tomi", span: text, kind: "attack" }],
    },
  });
  assert.equal(result.accepted, true, result.problem);
  assert.equal(result.intents?.[0].kind, "attack");
});

test("climbing the rope ladder opens the rooftop stealth route", async () => {
  const climb = "Trepo por la escalera de soga";
  const cross = "y cruzo por los techos hasta el muelle.";
  const result = await validateCase({
    id: "rooftops",
    source: { dataset: "test" },
    situation: { kit: "datasets/brain-plans/kits/puerto-gris.json", sceneId: "callejon_brea", party: [party[0]] },
    inputs: [{ id: "m1", seat: "lu", text: `${climb} ${cross}` }],
    plan: {
      intents: [
        { id: "subir", kind: "interact", actor: "lu", span: climb, featureId: "escalera_soga", transitionId: "trepar_escalera" },
        { id: "cruzar", kind: "travel", actor: "lu", span: cross, routeId: "por_los_techos", dependsOn: ["subir"] },
      ],
    },
  });
  assert.equal(result.accepted, true, result.problem);
  assert.deepEqual(result.intents?.map(({ kind, status }) => [kind, status]), [["interact", "applied"], ["travel", "applied"]]);
});

test("private kits are refused", async () => {
  await assert.rejects(validateCase({ ...buyRope, situation: { ...buyRope.situation, kit: "icespire" } }));
});

const camp: PlanCase["situation"] = {
  kit: "datasets/brain-plans/kits/paso-del-lobo.json", sceneId: "campamento", seed: 3,
  party: [{ id: "lu", name: "Lu", job: "guerrero" }, { id: "tomi", name: "Tomi", job: "asesino" }],
};
const wolves = "Nahuel, ¿por dónde andan cazando esos lobos?";
const askWolves: PlanCase["history"] = [{
  inputs: [{ id: "h1", seat: "lu", text: wolves }],
  plan: { intents: [{ id: "i1", kind: "talk", actor: "lu", span: wolves, npcId: "guia", dialogueKind: "known", answerId: "los_lobos",
    questionOutcome: { status: "partially_answered", confirmed: "Es la manada del lobo gris.",
      unresolved: "Nahuel no dice por qué parte del camino caza la manada." } }] },
}, {
  inputs: [{ id: "h2", seat: "tomi", text: "Leo las huellas del claro." }],
  plan: { intents: [{ id: "i2", kind: "check", actor: "tomi", span: "Leo las huellas del claro.", checkId: "leer_huellas" }] },
}];
const payWolves = (answer: string): PlanCase => ({
  id: "owed", source: { dataset: "test" }, situation: camp, history: askWolves,
  inputs: [{ id: "m3", seat: "lu", text: "¿Salimos ya?" }],
  plan: { intents: [], replyAnswers: [{ id: "h1:0:44", span: wolves, answer }],
    dispositions: [{ input: 0, span: "¿Salimos ya?", status: "table_talk", reason: "Lu propone salir." }] },
});
const owedIds = async (planCase: PlanCase) =>
  ((await caseContext(planCase)) as { openItems?: { id: string }[] }).openItems?.map(({ id }) => id) ?? [];

test("a question an NPC leaves partly answered stays owed to later beats until a plan pays it", async () => {
  assert.deepEqual(await owedIds(payWolves("")), ["h1:0:44"]);
  const paid = payWolves("Las huellas que leyó Tomi lo dicen: la manada caza entre los pinos y un atajo por el pedregal la esquiva.");
  assert.equal((await validateCase(paid)).accepted, true);
  assert.deepEqual(await owedIds({ ...paid, history: [...askWolves!, paid], inputs: [{ id: "m4", seat: "tomi", text: "Vamos." }] }), []);
});

test("an owed answer that names a place the table has not reached never reaches it, so the case is rejected", async () => {
  const result = await validateCase(payWolves("La manada caza en el Sendero de los Pinos."));
  assert.equal(result.accepted, false);
  assert.match(result.problem ?? "", /never reaches the table/);
});

test("an owed answer that only retells what the table heard is dropped by the planner, so the case is rejected", async () => {
  const result = await validateCase(payWolves("Es la manada del lobo gris."));
  assert.equal(result.accepted, false);
  assert.match(result.problem ?? "", /never reaches the table/);
});

const askSmoke = "Y decime, ¿anda alguien más por la ladera o estamos solos en la sierra?";
const smokeRefusal = (id: string, span: string) => ({ id, kind: "talk", actor: "lu", span, npcId: "guia",
  dialogueKind: "refusal_gated", clueId: "humo_del_refugio", questionOutcome: { status: "unknown", reason: "Con el humo de la fogata no ve la ladera." } });

test("a re-ask while the gate is still closed gets the gated refusal again and stays owed", async () => {
  const reask = "¿Hay alguien más en la ladera, sí o no?";
  const planCase: PlanCase = {
    id: "reask-still-gated",
    source: { dataset: "test" },
    situation: { kit: "datasets/brain-plans/kits/paso-del-lobo.json", sceneId: "campamento", seed: 3, party },
    history: [{ inputs: [{ id: "m1", seat: "lu", text: askSmoke }], plan: { intents: [smokeRefusal("i1", askSmoke)] },
      narration: "Nahuel mira la fogata, que larga humo blanco hacia la ladera: —Apaguen el fuego y les digo." }],
    inputs: [{ id: "m2", seat: "lu", text: reask }],
    plan: { intents: [smokeRefusal("i2", reask)] },
  };
  const result = await validateCase(planCase);
  assert.equal(result.accepted, true, result.problem);
  assert.deepEqual(await owedIds({ ...planCase, history: [...planCase.history!, { ...planCase, narration: "Nahuel niega con la cabeza." }],
    inputs: [{ id: "m3", seat: "lu", text: "Bueno." }] }), ["m1:0:71", "m2:0:39"]);
});
