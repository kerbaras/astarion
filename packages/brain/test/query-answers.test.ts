import assert from "node:assert/strict";
import { test } from "node:test";
import { answerQuery, answerSystemQuery } from "../src/query-answers.js";

const sheet: Parameters<typeof answerQuery>[0] = {
  hp: 7, maxHp: 12, mp: 3, maxMp: 10,
  jobSkills: ["curar"],
  trainedSkills: ["medicina", "persuadir", "percibir"],
  abilities: [{ id: "curar", name: "Curar", range: "cerca" }],
};

test("the actions answer names weapons and spells the way the table does", () => {
  const ada: Parameters<typeof answerSystemQuery>[0] = {
    id: "ada", name: "Ada", kind: "character", job: "Mago", level: 1, hp: 8, maxHp: 8, defense: 12, defenseLabel: "CA",
    inspiration: 0, dead: false, facts: [], resources: [], conditions: [], attributes: [], actions: ["quarterstaff", "fire-bolt"],
  };
  const names: Record<string, string> = { quarterstaff: "Bastón", "fire-bolt": "Rayo de fuego" };
  assert.equal(answerSystemQuery(ada, "¿Qué acciones tengo?", [], [], (id) => names[id]), "Ada: Acciones: Bastón y Rayo de fuego.");
});

test("a named skill's mana cost is not a request for another sheet", () => {
  assert.match(answerQuery(sheet, "¿Cuánto maná cuesta Curar?"), /Curar: 1 PM/);
});

test("private difficulty questions include the standard check thresholds", () => {
  assert.match(answerQuery(sheet, "¿Cuál es la CD de una prueba de dificultad media?"), /media 12/);
});

test("a qualified roll noun still asks about procedure", () => {
  assert.match(answerQuery(sheet, "¿Cómo funciona una tirada de ataque?"), /tirás un d20/);
});

test("how-to questions about a check get rules, not permission to act in the scene", () => {
  assert.match(answerQuery(sheet, "¿Cómo se resuelve una prueba?"), /tirás un d20/);
  assert.equal(answerQuery(sheet, "¿Cómo puedo tirar una prueba para ver mejor?"), "");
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

test("table phrasing keeps each resource with its speaker or target", async (t) => {
  const cases = [
    ["¿PV?", ["pv"]],
    ["¿PM?", ["pm"]],
    ["¿Cuántos PV tengo?", ["pv"]],
    ["Che, ¿cuántos puntos de vida me quedan?", ["pv"]],
    ["¿Cuánto maná me queda?", ["pm"]],
    ["¿Cuánto me queda de maná?", ["pm"]],
    ["¿Mis puntos de vida?", ["pv"]],
    ["¿Mis PM y mis PV?", ["pv", "pm"]],
    ["¿Y yo, cuántos PV?", ["pv"]],
    ["¿Cuánta vida le queda a mi personaje?", ["pv"]],
    ["¿Cuántos PV tiene ahora mi personaje?", ["pv"]],
    ["¿Cuánto maná tiene todavía mi personaje?", ["pm"]],
    ["¿PV de mi personaje?", ["pv"]],
    ["¿Cuántos PV y cuántos PM me quedan?", ["pv", "pm"]],
    ["¿Cuánta vida y cuánto maná tiene ahora mi personaje?", ["pv", "pm"]],
    ["¿Cómo estoy?", ["pv", "pm"]],
    ["¿Cuál es el estado de mi salud?", ["pv", "pm"]],
    ["¿Me decís el estado de mis heridas?", ["pv", "pm"]],
    ["¿Cuál es el estado de tu salud?", ["pv", "pm"]],
    ["¿Cómo va el estado de salud?", ["pv", "pm"]],
    ["¿Cuánta vida tiene mi aliada?", ["refusal"]],
    ["¿Cuántos PM le quedan a mi compañero?", ["refusal"]],
    ["¿Sus PV y PM?", ["refusal"]],
    ["¿PV de Bruno?", ["refusal"]],
    ["¿Cuánta vida y cuánto maná le quedan a Brúno?", ["refusal"]],
    ["¿PV de la Reina Druida?", ["refusal"]],
    ["¿PV de Reina Druida?", ["refusal"]],
    ["¿PM del vigía?", ["refusal"]],
    ["¿Cuántos PM tiene la Reina Druida?", ["refusal"]],
    ["¿PV y PM de la Reina Druida?", ["refusal"]],
    ["¿Cuántos PV de Bruno y cuántos PM me quedan?", ["pm", "refusal"]],
    ["¿Cuántos PV tengo yo y cuántos PM tiene la Reina Druida?", ["pv", "refusal"]],
    ["¿Cuántos PV tiene mi aliado y cuánto maná me queda?", ["pm", "refusal"]],
    ["¿Cuánto maná cuesta Curar y cuántos PV tengo?", ["pv", "curar"]],
    ["¿Cuánto maná me queda y cuánto cuesta Curar?", ["pm", "curar"]],
    ["¿Cuánta vida tiene la Reina Druida y cuánto cuesta Curar?", ["refusal", "curar"]],
    ["¿PV? ¿Cuántos PM tiene la Reina Druida?", ["pv", "refusal"]],
    ["¿PV de la Reina Druida? ¿PM?", ["pm", "refusal"]],
    ["PV. ¿Cuántos PM tiene la Reina Druida?", ["pv", "refusal"]],
    ["¿PV de Bruno? ¿Mis PV? ¿Cuánto maná cuesta Curar?", ["pv", "refusal", "curar"]],
    ["¿Cuántos PV tiene mi aliada? ¿Y yo? ¿Cuánto maná me queda?", ["pm", "refusal"]],
  ] as const;
  const sections = {
    pv: /Tenés 7 de 12 puntos de vida/,
    pm: /Tenés 3 de 10 puntos de maná/,
    refusal: /No puedo dar los puntos de vida/,
    curar: /Curar: 1 PM/,
  };
  for (const [question, expected] of cases) {
    await t.test(question, () => {
      const answer = answerQuery(sheet, question, ["Bruno"]);
      assert.deepEqual(Object.entries(sections).filter(([, pattern]) => pattern.test(answer)).map(([name]) => name),
        [...expected], answer);
    });
  }
});

test("beginner rules questions get a direct out-of-character answer", () => {
  for (const question of ["¿Qué dado tiro?", "¿Cómo funciona una prueba?", "¿Qué tengo que tirar para esto?"]) {
    assert.match(answerQuery(sheet, question), /tirás un d20, sumás el modificador del atributo/, question);
  }
  const zero = answerQuery(sheet, "¿Qué pasa si llego a 0 PV?");
  assert.match(zero, /quedás Caído/);
  assert.doesNotMatch(zero, /Tenés 7 de 12/);
  assert.match(answerQuery(sheet, "¿Y si me quedo sin vida, me muero?"), /quedás Caído/);
  assert.match(answerQuery(sheet, "¿Cómo gano experiencia?"), /200 XP/);
  assert.match(answerQuery(sheet, "¿Cuándo subo de nivel?"), /200 XP/);
});

test("a question with no rules answer gets no canned help menu", () => {
  for (const question of ["¿Alguien tiene una soga?", "¿Qué hay en el desagüe?", "¿El guardia parece nervioso?"]) {
    assert.equal(answerQuery(sheet, question), "", question);
  }
});

test("permission to roll for a scene action is not a rules reference request", () => {
  assert.doesNotMatch(answerQuery(sheet, "¿Puedo tirar algo para ver mejor? Tengo Percibir"), /tirás un d20/u);
});

test("a Blades sheet names its actions in Spanish, never by engine id", () => {
  const blades: Parameters<typeof answerSystemQuery>[0] = {
    id: "ada", name: "Ada", kind: "character", job: "Acechador", level: 0, hp: 1, maxHp: 1, defense: 0, defenseLabel: "",
    inspiration: 0, dead: false, showVitals: false, facts: [], resources: [], conditions: [],
    attributes: [{ id: "prowl", label: "Merodear", value: 2, detail: "Destreza" }, { id: "finesse", label: "Maniobrar", value: 1, detail: "Destreza" }],
    actions: ["prowl", "finesse"],
  };
  const answer = answerSystemQuery(blades, "¿Qué acciones tengo?", [], []);
  assert.match(answer, /Acciones: Merodear y Maniobrar\./);
  assert.doesNotMatch(answer, /prowl|finesse/);
  assert.equal(answerSystemQuery(blades, "¿Cuánto tengo en Prowl?", [], []), "Ada: Merodear: 2 (Destreza).");
});

test("a question about how to roll a check answers with the rule, not the sheet score", () => {
  const sheet: Parameters<typeof answerSystemQuery>[0] = {
    id: "ada", name: "Ada", kind: "character", job: "Mago", level: 1, hp: 8, maxHp: 8, defense: 12, defenseLabel: "CA",
    inspiration: 0, dead: false, facts: [], resources: [], conditions: [], actions: [],
    attributes: [{ id: "str", label: "Fuerza", value: 10, detail: "+0" }],
  };
  const rules = [{ id: "5e-check", kind: "rule" as const, title: "Ability checks and saving throws (pruebas de característica y tiradas de salvación)",
    source: "SRD 5.1", text: "Roll d20 plus the ability modifier and applicable proficiency bonus; meet or exceed the DC." }];
  assert.match(answerSystemQuery(sheet, "¿Cómo se tira una prueba de Fuerza?", [], rules), /^Ability checks and saving throws/);
  assert.equal(answerSystemQuery(sheet, "¿Cuánto tengo de Fuerza?", [], rules), "Ada: Fuerza: 10 (+0).");
  assert.match(answerSystemQuery(sheet, "¿Cuántos PV tengo? ¿Cómo se tira una prueba de Fuerza?", [], rules),
    /^Ada: Tenés 8 de 8 puntos de vida\. Ability checks and saving throws/);
  assert.equal(answerSystemQuery(sheet, "¿Cómo se tira una prueba de Fuerza?", [], []), "Ada: Fuerza: 10 (+0).");
  for (const question of ["¿Cómo se tira una prueba de característica?", "¿Cómo se hace una tirada de habilidades?"]) {
    assert.match(answerSystemQuery({ ...sheet, actions: ["longsword"] }, question, [], rules), /^Ability checks and saving throws/, question);
  }
  assert.match(answerSystemQuery(sheet, "¿Cuáles son mis atributos? ¿Cómo se tira una prueba de Fuerza?", [], rules),
    /^Ada: Fuerza: 10 \(\+0\)\. Ability checks and saving throws/);
  assert.match(answerSystemQuery({ ...sheet, attributes: [...sheet.attributes, { id: "dex", label: "Destreza", value: 14, detail: "+2" }] },
    "¿Cómo se tira una prueba de Fuerza? ¿Cómo se tira una prueba de Destreza?", [], rules), /^Ability checks and saving throws/);
});
