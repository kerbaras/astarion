import assert from "node:assert/strict";
import { test } from "node:test";
import { answerQuery } from "../src/query-answers.js";

const sheet: Parameters<typeof answerQuery>[0] = {
  hp: 7, maxHp: 12, mp: 3, maxMp: 10,
  jobSkills: ["curar"],
  trainedSkills: ["medicina", "persuadir", "percibir"],
  abilities: [{ id: "curar", name: "Curar", range: "cerca" }],
};

test("a named skill's mana cost is not a request for another sheet", () => {
  assert.match(answerQuery(sheet, "¿Cuánto maná cuesta Curar?"), /Curar: 1 PM/);
});

test("an ally's life question does not return the asker's life total", () => {
  const answer = answerQuery(sheet, "¿Cuánta vida tiene mi aliado?");
  assert.match(answer, /No puedo dar los puntos de vida/);
  assert.doesNotMatch(answer, /7 de 12/);
  assert.match(answerQuery(sheet, "¿Cuántos PV tengo?"), /7 de 12/);
});

test("a question about the cost of known skills includes their mana costs without a range request", () => {
  const multiple = { ...sheet, jobSkills: [...sheet.jobSkills, "llama_sagrada"] };
  const answer = answerQuery(multiple, "¿Cuánto cuestan mis habilidades?");
  assert.match(answer, /Curar: 1 PM/);
  assert.match(answer, /Llama sagrada: 2 PM/);
});

test("training questions list the trained skills without requiring a profession skill question", () => {
  assert.equal(answerQuery(sheet, "¿En qué estoy entrenado?"), "Tenés entrenamiento en Medicina, Persuadir y Percibir.");
  assert.match(answerQuery({ ...sheet, trainedSkills: [] }, "¿En qué estoy entrenada?"), /No tenés habilidades entrenadas/);
});
