import assert from "node:assert/strict";
import { test } from "node:test";
import { readGroupSpeech } from "../src/prose-gate.js";
import { contracted } from "../src/scene-outcome.js";

test("the table hears «al» and «del», never «a el» or «de el»", () => {
  assert.equal(contracted("Llegan a la Bóveda de Raíces junto a el mensajero, con la carta de el vigía."),
    "Llegan a la Bóveda de Raíces junto al mensajero, con la carta del vigía.");
  assert.equal(contracted("Ya el día llega a El Paso."), "Ya el día llega a El Paso.");
  assert.equal(contracted("Lucho dice: «Voy a el puente», y vuelve a el agua."), "Lucho dice: «Voy a el puente», y vuelve al agua.");
});

test("an NPC speaks to the table with vos and ustedes, never vosotros", () => {
  const reply = (text: string) => readGroupSpeech({ speeches: [[{ text, questionIds: ["q1"] }]] }, ["q1"], () => true);
  assert.throws(() => reply("Dejad las runas como están, que el sello ya aguanta."), /voice/u);
  assert.throws(() => reply("Os lo agradezco, de verdad."), /voice/u);
  assert.equal(reply("Dejen las runas como están, que el sello ya aguanta.")[0][0].text,
    "Dejen las runas como están, que el sello ya aguanta.");
});
