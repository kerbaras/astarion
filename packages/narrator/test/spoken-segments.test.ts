import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSceneOutcomeSpeech } from "../src/scene-outcome.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { splitSpokenSegments } from "../src/spoken-segments.js";

test("splitSpokenSegments splits long narrator and NPC text while preserving npcId", () => {
  const longNarration = `${"La antorcha ilumina la bóveda húmeda. ".repeat(45)}`.trim();
  const longQuote = `${"No pises la losa floja junto a la reja. ".repeat(45)}`.trim();
  const segments = splitSpokenSegments([
    { text: longNarration },
    { npcId: "vigia", text: longQuote },
  ], 400);
  assert.ok(segments.length >= 6);
  for (const segment of segments) {
    assert.ok(segment.text.length > 0 && segment.text.length <= 400);
  }
  const narratorParts = segments.filter((segment) => !segment.npcId);
  const npcParts = segments.filter((segment) => segment.npcId === "vigia");
  assert.ok(narratorParts.length >= 3);
  assert.ok(npcParts.length >= 3);
});

test("renderSceneOutcomeSpeech keeps narrator and NPC voices distinct in fallback narration", () => {
  const outcome: SceneOutcome = {
    scene: { name: "Encrucijada", question: "¿Cómo siguen?" },
    party: ["Ana"],
    motifs: [{ id: "m1", text: "El agua corre fría bajo la compuerta" }],
    recentImagery: [],
    callbacks: [],
    beats: [
      { ref: "b1", kind: "event", fact: "Ana se acerca a la reja.", numbers: [] },
      {
        ref: "b2",
        kind: "utterance",
        fact: "Mireya, la Vigía le dice a Ana: «Lo llamaban «El Paso» antes de la brecha.»",
        numbers: [],
        npcId: "vigia",
        npc: { name: "Mireya, la Vigía", archetype: "Centinela", voice: "Seca" },
        quote: "Lo llamaban «El Paso» antes de la brecha.",
      },
    ],
    invitation: { question: "¿Qué hacen ahora?", choices: ["Hablar con Mireya"] },
  };
  const speech = renderSceneOutcomeSpeech(outcome);
  assert.equal(speech.length, 3);
  assert.equal(speech[0].npcId, undefined);
  assert.match(speech[0].text, /Mireya, la Vigía le dice a Ana:/u);
  assert.deepEqual(speech[1], { text: "Lo llamaban «El Paso» antes de la brecha.", npcId: "vigia" });
  assert.equal(speech[2].npcId, undefined);
  assert.doesNotMatch(speech[2].text, /antes de la brecha/u);
  assert.match(speech[2].text, /¿Qué hacen ahora\?/u);
});
