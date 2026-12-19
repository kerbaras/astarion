import assert from "node:assert/strict";
import { test } from "node:test";
import type { RollRequest } from "@astarion/engine";
import { parseRollAnswer, reportedRollExample, rollInstructions } from "../src/roll-input.js";

const request: RollRequest = { roller: "hero", label: "daño", count: 1, sides: 6, terms: [{ value: 3, label: "INT" }] };
const problem = (request: RollRequest, input: string) => {
  const parsed = parseRollAnswer(request, input);
  assert.ok("problem" in parsed, `${input} → ${JSON.stringify(parsed)}`);
  return parsed.problem;
};

test("a single number in range is a modified total; an unambiguous face still works", () => {
  assert.deepEqual(parseRollAnswer(request, "4"), { answer: { faces: [1] } });
  assert.deepEqual(parseRollAnswer(request, "3"), { answer: { faces: [3] } });
  const penalty = { ...request, terms: [{ value: -2, label: "INT" }] };
  assert.deepEqual(parseRollAnswer(penalty, "-1"), { answer: { faces: [1] } });
  assert.deepEqual(parseRollAnswer(penalty, "0"), { answer: { faces: [2] } });
  for (const invalid of ["10", "3.0", "0x6", "6,", "6 + 2", "9007199254740992"]) problem(request, invalid);
});

test("a rejected roll says why", () => {
  const attack: RollRequest = { roller: "hero", label: "ataque", count: 1, sides: 20, terms: [{ value: 3, label: "INT" }, { value: 1, label: "rango" }] };
  assert.equal(problem(attack, "30"), "30 supera el máximo posible (24).");
  assert.equal(problem(attack, "-20"), "-20 está por debajo del mínimo posible (5).");
  assert.equal(problem(attack, "12.5"), "«12.5» no es una tirada: escribí solo números enteros.");
  assert.deepEqual(parseRollAnswer(attack, "12 + 3"),
    { problem: "Sumaste +3, pero el modificador es +4.", fix: "si el dado marcó 12, respondé /tirar 16" });
  assert.equal(problem(attack, "21 + 3"), "Sumaste +3, pero el modificador es +4.");
  assert.equal(problem(attack, "21 + 4"), "Cada dado va de 1 a 20.");
  assert.equal(problem({ ...attack, count: 2, keep: "highest" }, "12 + 3"),
    "No sumes: con dados que se comparan, escribí cada dado por separado.");
  assert.equal(problem({ ...attack, count: 2, keep: "highest" }, "12"), "Esa tirada lleva 2 dados: escribí cada uno por separado.");
  assert.equal(problem(attack, "12 3"), "Esa tirada lleva 1 dado y escribiste 2.");
});

test("a sum is accepted when it adds the roll's own modifier to the dice", () => {
  const attack: RollRequest = { roller: "hero", label: "ataque", count: 1, sides: 20, terms: [{ value: 3, label: "INT" }, { value: 1, label: "rango" }] };
  assert.deepEqual(parseRollAnswer(attack, "12 + 4"), { answer: { faces: [12] } });
  assert.deepEqual(parseRollAnswer(attack, "12+3+1"), { answer: { faces: [12] } });
  assert.deepEqual(parseRollAnswer({ ...request, terms: [{ value: -1, label: "FUE" }] }, "5 - 1"), { answer: { faces: [5] } });
  const multiple = { ...request, count: 2 };
  assert.deepEqual(parseRollAnswer(multiple, "4 + 6"), { answer: { faces: [4, 6] } });
  assert.deepEqual(parseRollAnswer(multiple, "4 + 6 + 3"), { answer: { faces: [4, 6] } });
  assert.deepEqual(parseRollAnswer(multiple, "8 + 3"), { answer: { total: 8 } });
  assert.deepEqual(parseRollAnswer({ ...request, count: 3 }, "10 + 3"), { answer: { total: 10 } });
  assert.equal(problem(multiple, "5 + 3"), "No queda claro si sumaste solo los dados o los dados y el modificador.");
  assert.equal(problem(multiple, "13 + 3"), "Cada dado va de 1 a 6.");
  assert.deepEqual(parseRollAnswer(multiple, "5 + 7"), {
    problem: "Si son los dados, cada uno va de 1 a 6; si 5 es la suma de los dados, sumaste +7, pero el modificador es +3.",
    fix: "si los dados suman 5, respondé /tirar 8",
  });
  assert.deepEqual(parseRollAnswer(multiple, "8 + 2"), {
    problem: "Si son los dados, cada uno va de 1 a 6; si 8 es la suma de los dados, sumaste +2, pero el modificador es +3.",
    fix: "si los dados suman 8, respondé /tirar 11",
  });
});

test("a number reported in words gets the /tirar for each reading that fits", () => {
  const attack: RollRequest = { roller: "hero", label: "ataque", count: 1, sides: 20, terms: [{ value: 4, label: "INT" }] };
  assert.equal(reportedRollExample(attack, 12), "si el dado marcó 12, respondé /tirar 16; si 12 ya incluye el modificador, respondé /tirar 12");
  assert.equal(reportedRollExample(attack, 24), "si 24 ya incluye el modificador, respondé /tirar 24");
  assert.equal(reportedRollExample(attack, 3), "si el dado marcó 3, respondé /tirar 7");
  assert.equal(reportedRollExample(attack, 30), undefined);
  assert.equal(reportedRollExample({ ...attack, terms: [] }, 12), "si el dado marcó 12, respondé /tirar 12");
});

test("multiple dice accept a sum or separate faces, but keeping one die requires faces", () => {
  const multiple = { ...request, count: 2 };
  assert.deepEqual(parseRollAnswer(multiple, "15"), { answer: { total: 12 } });
  assert.deepEqual(parseRollAnswer(multiple, "4"), { answer: { total: 4 } });
  assert.deepEqual(parseRollAnswer(multiple, "4, 6"), { answer: { faces: [4, 6] } });
  for (const keep of ["highest", "lowest"] as const) {
    const kept = { ...multiple, keep };
    assert.match(rollInstructions(kept), /2 dados por separado, sin modificadores/);
    problem(kept, "9");
    assert.deepEqual(parseRollAnswer(kept, "4 6"), { answer: { faces: [4, 6] } });
  }
});
