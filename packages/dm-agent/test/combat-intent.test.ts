import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitRetreat } from "../src/combat-intent.js";

test("standalone Rioplatense retreat phrases are distinct from compound or attack actions", () => {
  const adversaries = [{ name: "Reina Druida" }];
  for (const text of [
    "Me echo para atrás.", "¡Retrocedo!", "Me alejo de la Reina Druida.",
    "Me retiro un poco.", "Me pongo a distancia de la reina.", "Tomo distancia.",
    "Quiero dar un paso para atrás.", "Me corro para atrás.",
  ]) {
    assert.equal(explicitRetreat(text, adversaries), true, text);
  }
  for (const text of [
    "Ataco a la Reina Druida.", "Ataco y me alejo.", "Me alejo de la reina y la ataco.",
    "Retrocedo. Después ataco.", "Retrocedo; me cubro.", "Me pongo a distancia y esquivo.",
    "No me retiro.", "¿Me echo para atrás?", "Me quedo a distancia.",
  ]) {
    assert.equal(explicitRetreat(text, adversaries), false, text);
  }
});
