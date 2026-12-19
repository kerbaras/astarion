import assert from "node:assert/strict";
import { test } from "node:test";
import { validateCase } from "../src/plan-dataset.js";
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
