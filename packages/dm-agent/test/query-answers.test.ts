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

test("mi personaje and yo refer to the authenticated player's own projection", () => {
  assert.equal(answerQuery(sheet, "¿Cuánta vida le queda a mi personaje?"), "Tenés 7 de 12 puntos de vida.");
  assert.equal(answerQuery(sheet, "¿Y yo, cuántos PV?"), "Tenés 7 de 12 puntos de vida.");
});

test("a resource question and a named skill cost question each get an answer", () => {
  const answer = answerQuery(sheet, "¿Cuánto maná me queda y cuánto cuesta Curar?");
  assert.match(answer, /3 de 10 puntos de maná/);
  assert.match(answer, /Curar: 1 PM/);
  const other = answerQuery(sheet, "¿Cuánta vida tiene mi aliado y cuánto cuesta Curar?");
  assert.match(other, /No puedo dar los puntos de vida/);
  assert.doesNotMatch(other, /7 de 12/);
  assert.match(other, /Curar: 1 PM/);
});

test("a profession and training question returns both lists", () => {
  const answer = answerQuery(sheet, "¿Qué habilidades de profesión tengo y en qué estoy entrenado?");
  assert.match(answer, /Conocés estas habilidades de profesión: Curar/);
  assert.match(answer, /Tenés entrenamiento en Medicina, Persuadir y Percibir/);
});

test("coordinated resource questions share the asker's subject", () => {
  const answer = answerQuery(sheet, "¿Cuántos PV y cuántos PM me quedan?");
  assert.equal(answer, "Tenés 7 de 12 puntos de vida. Tenés 3 de 10 puntos de maná.");
});

test("a weapon range question keeps its topic across punctuation", () => {
  const armed: typeof sheet = { ...sheet, abilities: [...sheet.abilities, { id: "atacar", name: "Atacar con arco", range: "lejos" }] };
  assert.equal(answerQuery(armed, "Sobre mi arma: ¿qué alcance tiene?"), "Atacar con arco tiene alcance lejos.");
});

test("resource targets are independent when the question names another seat", () => {
  const answer = answerQuery(sheet, "¿Cuántos PV de Brúno y cuántos PM me quedan?", ["Bruno"]);
  assert.match(answer, /No puedo dar los puntos de vida/);
  assert.doesNotMatch(answer, /7 de 12/);
  assert.match(answer, /3 de 10/);
});
