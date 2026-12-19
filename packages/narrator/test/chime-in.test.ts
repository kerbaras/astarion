import assert from "node:assert/strict";
import { test } from "node:test";
import { chimeInInstructions, narrateChimeIn } from "../src/chime-in.js";
import type { DmModel, Message } from "@astarion/sdk/model";

const cues = { freeCues: ["Martillazos de obreros llegan desde la calle."] };
const talk = [{ speaker: "Ana", text: "¿Alguien trajo vino?" }, { speaker: "Bea", text: "Jaja, solo agua del pozo." }];
const isPublicText = (text: string) => !/conejo/iu.test(text);

function narrator(text: string, gate?: { flag: boolean; calls: number }) {
  const seen: { system: string; messages: readonly Message[] }[] = [];
  const model: DmModel = {
    async generate(system, messages) {
      seen.push({ system, messages });
      return { text: JSON.stringify({ text }) };
    },
    ...(gate && { proseGate: { async generate() {
      gate.calls++;
      const scores = { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2, failForward: 2, grounding: gate.flag ? 0 : 2, droppedAction: 2, flat: 2 };
      return { text: JSON.stringify({ scores, ...(gate.flag && { reasons: { grounding: "Inventa un hallazgo." } }) }) };
    } } }),
  };
  return { model, seen };
}

test("a chime-in reads only public cues and table talk and returns the narrator's aside", async () => {
  const { model, seen } = narrator("Desde la calle, los martillazos marcan el compás de las risas.");
  const result = await narrateChimeIn(model, { cues, talk, lastNarration: "La posada huele a pan.", isPublicText });
  assert.deepEqual(result, { text: "Desde la calle, los martillazos marcan el compás de las risas." });
  assert.equal(seen[0].system, chimeInInstructions);
  const payload = JSON.parse((seen[0].messages[0] as { text: string }).text);
  assert.deepEqual(Object.keys(payload).sort(), ["freeCues", "lastNarration", "tableTalk"]);
  assert.deepEqual(payload.tableTalk, talk);
});

test("a chime-in that names hidden canon, or that the prose gate rejects, is dropped rather than published", async () => {
  assert.deepEqual(await narrateChimeIn(narrator("Un conejo se mueve tras los arbustos.").model, { cues, talk, isPublicText }),
    { dropped: "private" });
  const gate = { flag: true, calls: 0 };
  assert.deepEqual(await narrateChimeIn(narrator("Encuentran una llave bajo la mesa.", gate).model, { cues, talk, isPublicText }),
    { dropped: "gate" });
  assert.equal(gate.calls, 1);
  assert.deepEqual(await narrateChimeIn(narrator("").model, { cues, talk, isPublicText }), { dropped: "empty" });
  const quiet = { flag: false, calls: 0 };
  assert.deepEqual(await narrateChimeIn(narrator("Afuera, un perro ladra dos veces.", quiet).model, { cues, talk, isPublicText }),
    { text: "Afuera, un perro ladra dos veces." });
});

test("a narrator outage drops the chime-in silently", async () => {
  const model: DmModel = { async generate() { throw new Error("down"); } };
  assert.deepEqual(await narrateChimeIn(model, { cues, talk, isPublicText }), { dropped: "provider" });
});
