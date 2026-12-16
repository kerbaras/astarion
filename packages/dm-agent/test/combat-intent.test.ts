import assert from "node:assert/strict";
import { test } from "node:test";
import { explicitFlight, explicitRetreat, requestedCombatZone } from "../src/combat-intent.js";

test("explicit flight is distinct from a tactical step or a question", () => {
  const destinations = [{ name: "Encrucijada" }, { name: "Bosque del Sur" }];
  for (const text of ["¡Huir!", "Quiero escapar de acá.", "Corro hacia Bosque del Sur."]) {
    assert.equal(explicitFlight(text, destinations), "bare", text);
  }
  for (const text of ["Retrocedo.", "Corro hacia la reina.", "Corro hacia lejos.", "¿Huyo?", "Huyo?", "No quiero huir.", "Ataco y le grito: ‘¡Huir!’"]) {
    assert.equal(explicitFlight(text, destinations), false, text);
  }
});

test("moving toward an exit for an in-room purpose is not flight", () => {
  const destinations = [{ name: "Encrucijada" }];
  assert.equal(explicitFlight("Corro hacia la salida para bloquearla sin salir.", destinations), false);
  assert.equal(explicitFlight("Corro hacia Encrucijada para bloquear el paso sin salir.", destinations), false);
});

test("a question about possible combat actions is not a flight declaration", () => {
  assert.equal(explicitFlight("Huyo, me escondo o ataco?", []), false);
});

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

test("the last explicit range wins over an earlier request", () => {
  assert.equal(requestedCombatZone("Me quedo cerca. Mejor quedar lejos."), "lejos");
  assert.equal(requestedCombatZone("Me quedo cerca, mejor quedar lejos."), "lejos");
  assert.equal(requestedCombatZone("Retrocedo a lejos, pero mejor me quedo cerca."), "cerca");
  assert.equal(requestedCombatZone("Me quedo cerca. La Reina está lejos."), "cerca");
});

test("direct movement and coordinated combat actions can name a destination", () => {
  for (const [text, zone] of [
    ["Retrocedo a cerca", "cerca"],
    ["Retrocedo a cerca para esquivar.", "cerca"],
    ["Me alejo a lejos", "lejos"],
    ["Me acerco a cuerpo a cuerpo", "cuerpo_a_cuerpo"],
    ["Esquivo y me quedo cerca.", "cerca"],
  ] as const) {
    assert.equal(requestedCombatZone(text), zone, text);
  }
  assert.equal(requestedCombatZone("¿Esquivo y me quedo cerca y espero?"), null);
});

test("single-quoted dialogue does not become a range request", () => {
  assert.equal(requestedCombatZone("Le digo: 'Me quedo lejos. No te acerques.' Me quedo cerca."), "cerca");
  assert.equal(requestedCombatZone("Le digo: ‘No te acerques. Me quedo lejos.’"), null);
});
