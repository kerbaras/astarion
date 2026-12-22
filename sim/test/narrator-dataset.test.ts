import assert from "node:assert/strict";
import { test } from "node:test";
import type { DmModel, Message } from "@astarion/brain";
import { narrateCase, voiceCase } from "../src/narrator-dataset.js";
import type { PlanCase } from "../src/plan-dataset.js";

const text = "Le compro una soga a Olga.";
const buyRope: PlanCase = {
  id: "buy-rope",
  source: { dataset: "test" },
  situation: {
    kit: "datasets/brain-plans/kits/puerto-gris.json", sceneId: "mercado_redes",
    party: [{ id: "lu", name: "Lu", job: "guerrero", coins: 8 }],
  },
  inputs: [{ id: "m1", seat: "lu", text }],
  plan: { intents: [{ id: "soga", kind: "buy", actor: "lu", span: text, npcId: "herrera", wareId: "soga" }] },
};

const draft = JSON.stringify({
  ambience: null,
  segments: [{ kind: "narration", text: "Lu le compra Soga de cáñamo a la herrera de anzuelos y cerraduras y paga 1 po." }],
  callback: null, invitation: "¿Qué hacés, Lu?",
});
const approve = JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2, failForward: 2, grounding: 2, droppedAction: 2, flat: 2 } });

function models(reply = draft) {
  const asked: Message[][] = [];
  const brain: DmModel = { generate: async () => ({ text: "" }) };
  return {
    asked,
    models: {
      brain,
      narrator: { generate: async (_system: string, messages: Message[]) => (asked.push(messages), { text: reply }) },
      proseGate: { generate: async () => ({ text: approve }) },
    },
  };
}

test("a case narrated on the first attempt becomes a record of the Narrator's own request and draft", async () => {
  const { models: stub } = models();
  const record = await narrateCase(buyRope, stub);
  assert.ok(typeof record !== "string", record as string);
  assert.equal(record.output, draft);
  assert.match(record.heard, /soga de cáñamo/iu);
  assert.ok(record.messages.length > 0);
  assert.equal(typeof record.narratorMs, "number");
});

test("the style reference reaches the teacher but never the stored record", async () => {
  const { models: stub, asked } = models();
  const record = await narrateCase(buyRope, stub, "MATT: The door creaks open.");
  assert.ok(typeof record !== "string", record as string);
  assert.match(JSON.stringify(asked.at(-1)), /The door creaks open/);
  assert.doesNotMatch(JSON.stringify(record), /The door creaks open/);
});

test("a draft that names what the table has not discovered never becomes a record", async () => {
  const { models: stub } = models(draft.replace("herrera de anzuelos y cerraduras", "Olga"));
  assert.match(String(await narrateCase(buyRope, stub)), /^fallback: .*todavía no descubrió/u);
});

test("a cue handed to voiceCase reaches the narrator the way the Game Master passes it", async () => {
  const { models: stub, asked } = models();
  const voiced = await voiceCase(buyRope, stub, { cue: { focus: "Lu cierra el trato con una sonrisa", pacing: "brisk" } });
  assert.ok(typeof voiced !== "string", voiced as string);
  assert.match(JSON.stringify(asked[0]), /cierra el trato con una sonrisa/u);
  await voiceCase(buyRope, stub);
  assert.doesNotMatch(JSON.stringify(asked.at(-1)), /cierra el trato/u);
});
