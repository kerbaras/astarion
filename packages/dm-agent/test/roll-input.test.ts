import assert from "node:assert/strict";
import { test } from "node:test";
import type { RollRequest } from "@astarion/engine";
import { parseRollAnswer, rollInstructions } from "../src/roll-input.js";

const request: RollRequest = { roller: "hero", label: "daño", count: 1, sides: 6, terms: [{ value: 3, label: "INT" }] };

test("a single number in range is a modified total; an unambiguous face still works", () => {
  assert.deepEqual(parseRollAnswer(request, "4"), { faces: [1] });
  assert.deepEqual(parseRollAnswer(request, "3"), { faces: [3] });
  const penalty = { ...request, terms: [{ value: -2, label: "INT" }] };
  assert.deepEqual(parseRollAnswer(penalty, "-1"), { faces: [1] });
  assert.deepEqual(parseRollAnswer(penalty, "0"), { faces: [2] });
  for (const invalid of ["10", "3.0", "0x6", "6,", "6 + 3", "9007199254740992"]) {
    assert.equal(parseRollAnswer(request, invalid), null, invalid);
  }
});

test("multiple dice accept a sum or separate faces, but keeping one die requires faces", () => {
  const multiple = { ...request, count: 2 };
  assert.deepEqual(parseRollAnswer(multiple, "15"), { total: 12 });
  assert.deepEqual(parseRollAnswer(multiple, "4"), { total: 4 });
  assert.deepEqual(parseRollAnswer(multiple, "4, 6"), { faces: [4, 6] });
  for (const keep of ["highest", "lowest"] as const) {
    const kept = { ...multiple, keep };
    assert.match(rollInstructions(kept), /2 dados por separado, sin modificadores/);
    assert.equal(parseRollAnswer(kept, "9"), null);
    assert.deepEqual(parseRollAnswer(kept, "4 6"), { faces: [4, 6] });
  }
});
