import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitRetreat, requestedCombatZone } from "../src/combat-intent.js";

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

test("explicit combat range requests name the intended final zone", () => {
  for (const [text, zone] of [
    ["Me separo un paso de la Reina Druida para que quede cerca y le digo: «¿Ni tus zarzas mágicas me alcanzan acá?»", "cerca"],
    ["Quedar cerca.", "cerca"],
    ["Me quedo cerca de la Reina Druida.", "cerca"],
    ["Quiero mantenerme lejos.", "lejos"],
    ["Retrocedo para quedar lejos.", "lejos"],
    ["Me mantengo cuerpo a cuerpo.", "cuerpo_a_cuerpo"],
    ["¡Prefiero quedarme en CUERPO_A_CUERPO!", "cuerpo_a_cuerpo"],
  ] as const) {
    assert.equal(requestedCombatZone(text), zone, text);
  }
});

test("mentions of a range are not requests to end there", () => {
  for (const text of [
    "", "Me alejo de la Reina Druida.", "Me quedo a distancia.",
    "Ataco a la reina que está cerca.", "Golpeo a la reina para que quede lejos.",
    "No quiero quedarme lejos.", "Estuve cerca de ganar.",
    "Le digo: «Me quedo lejos».", "¿Me quedo cerca?",
  ]) {
    assert.equal(requestedCombatZone(text), null, text);
  }
});
