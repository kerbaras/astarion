import assert from "node:assert/strict";
import { test } from "node:test";
import { guardNarration } from "../src/guard.js";

const entities = new Map([["hero_1", { id: "hero_1", name: "Mira", allowLiteral: true }]]);
const guard = (draft: string) => guardNarration(draft, entities, new Set(), new Set(["hero_1"]));

test("shared narration permits an NPC speaking in first person", () => {
  for (const dialogue of [
    "la reina grita: «¡mi bosque!»",
    "la reina grita: “¡mi bosque!”",
    'la reina grita: "¡mi bosque!"',
    "la reina grita: —¡mi bosque!",
    "—¡mi bosque! —grita la reina.",
    "la reina grita —¡mi bosque!— desde el umbral.",
  ]) {
    assert.ok("text" in guard(dialogue + "\n[[hero_1]] retrocede."), dialogue);
  }
});

test("shared narration rejects first-person prose even when it also contains NPC dialogue", () => {
  for (const draft of [
    "yo abro el cofre mientras [[hero_1]] espera.",
    "[[hero_1]] señala mi cofre.",
    "la reina grita: «¡mi bosque!» y yo abro el cofre mientras [[hero_1]] espera.",
    "—¡mi bosque! —grita la reina y yo abro el cofre mientras [[hero_1]] espera.",
    "la reina grita:\n—¡mi bosque!\n[[hero_1]] señala mi cofre.",
  ]) {
    assert.match(guard(draft).error ?? "", /tercera persona/, draft);
  }
});

test("quoted NPC dialogue still has to pass the other narration checks", () => {
  const checked = guard("la reina grita: «¡Mi bosque de [[lugar_inventado]]!» mientras [[hero_1]] retrocede.");
  assert.match(checked.error ?? "", /Mayúscula fuera de una referencia: Mi/);
  assert.match(checked.error ?? "", /Referencia desconocida o muerta: lugar_inventado/);
});
