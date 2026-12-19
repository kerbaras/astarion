import assert from "node:assert/strict";
import { test } from "node:test";
import {
  castNarration,
  createNarrationAudio,
  DEFAULT_NARRATOR_VOICE_ID,
  normalizeVoiceId,
  splitSpokenSegments,
} from "@astarion/narrator/narration-audio";
import { renderSceneOutcomeSpeech } from "../src/scene-outcome.js";
import type { SceneOutcome } from "../src/scene-outcome.js";

test("each NPC keeps a distinct voice when the committed speech is restored or extended", () => {
  const speech = [{ text: "Se acerca un guardia." }, { npcId: "guard", text: "¿Quién sos?" }];
  const before = castNarration([{ speech }]);
  const after = castNarration(JSON.parse(JSON.stringify([
    { recipients: ["seat"], speech: [{ npcId: "private", text: "Un secreto." }] },
    { speech },
    { speech: [{ npcId: "guard", text: "Pasá." }, { npcId: "merchant", text: "¿Querés algo?" }] },
  ])));
  assert.ok(before("guard"));
  assert.ok(after("merchant"));
  assert.equal(after("guard"), before("guard"));
  assert.equal(after(), before());
  assert.equal(new Set([after(), after("guard"), after("merchant")]).size, 3);
  assert.equal(after("private"), undefined);
});

test("castNarration respects explicit narrator/NPC voice IDs, reserves them, ignores placeholders, and wraps past cast size", () => {
  const entries = [
    {
      speech: [
        { text: "La lluvia cae sobre la encrucijada." },
        { npcId: "vigia", text: "Quietos ahí." },
        { npcId: "herbalista", text: "No pisen las raíces." },
        { npcId: "forastero", text: "Vengo de paso." },
        { npcId: "posadero", text: "Pasen antes del toque." },
      ],
    },
  ];
  const voiceFor = castNarration(entries, {
    narratorVoiceId: "narrator_custom",
    npcVoices: {
      vigia: "voice_b",
      herbalista: "placeholder",
      forastero: "narrator_custom",
    },
    cast: ["voice_a", "voice_b", "voice_c"],
  });
  assert.equal(voiceFor(), "narrator_custom");
  assert.equal(voiceFor("vigia"), "voice_b");
  assert.equal(voiceFor("herbalista"), "voice_a");
  assert.equal(voiceFor("forastero"), "voice_c");
  assert.equal(voiceFor("posadero"), "voice_a");
  assert.equal(normalizeVoiceId("placeholder"), undefined);
  assert.equal(normalizeVoiceId("  bad voice id! "), undefined);
  assert.equal(castNarration(entries, { narratorVoiceId: "placeholder" })(), DEFAULT_NARRATOR_VOICE_ID);
});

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

test("plain synthesis uses v2, coalesces requests, evicts oldest clips on byte limit, and falls back on provider failure", async () => {
  let calls = 0;
  const audio = createNarrationAudio("test-key", async (url, options) => {
    calls++;
    assert.match(String(url), /\/voice\/stream\?/u);
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body, { text: calls === 1 ? "Pasá." : "Che", model_id: "eleven_multilingual_v2" });
    return calls === 1 ? new Response("sample") : new Response(null, { status: 503 });
  }, 8);
  const first = audio("voice", "Pasá.");
  assert.equal(first, audio("voice", "Pasá."));
  assert.deepEqual(await first, Buffer.from("sample"));
  assert.equal(await audio("voice", "Che"), null);
  assert.equal(await audio("voice", "Che"), null);
  assert.equal(await audio("voice", "Otro texto."), null);
  assert.equal(calls, 2);

  let evictCalls = 0;
  const bounded = createNarrationAudio("test-key", async () => {
    evictCalls++;
    return new Response("123456");
  }, 1_000, 10);
  assert.deepEqual(await bounded("voice", "Uno."), Buffer.from("123456"));
  assert.deepEqual(await bounded("voice", "Dos."), Buffer.from("123456"));
  assert.equal(evictCalls, 2);
  assert.deepEqual(await bounded("voice", "Uno."), Buffer.from("123456"));
  assert.equal(evictCalls, 3);

  const shared = createNarrationAudio("test-key", async () => { sharedCalls++; return new Response("clip"); });
  let sharedCalls = 0;
  const early = shared("voice", "La compuerta cede.", { expressive: false });
  assert.equal(shared("voice", "La compuerta cede."), early);
  assert.notEqual(shared("other", "La compuerta cede."), early);
  assert.notEqual(shared("voice", "La compuerta cede.", { expressive: true }), early);
  await early;
  assert.equal(sharedCalls, 3);

  const offline = createNarrationAudio("test-key", async () => { throw new Error("provider timeout"); });
  assert.equal(await offline("voice", "Pasá."), null);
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

test("expressive synthesis sends only allowlisted tags and keeps uncued clips in Spanish on the expressive model", async () => {
  const requests: unknown[] = [];
  const audio = createNarrationAudio("test-key", async (_url, options) => {
    requests.push(JSON.parse(String(options?.body)));
    return new Response("sample");
  }, 42);
  assert.ok(await audio("voice", "Pasá.", { expressive: true }));
  assert.ok(await audio("voice", "[otra marca] No hagas ruido.", { delivery: "whispers" }));
  assert.equal(await audio("voice", "Sí.", { delivery: "sighs" }), null);
  assert.deepEqual(requests, [
    { text: "Pasá.", model_id: "eleven_v4_turbo", language_code: "es" },
    { text: "[whispers] otra marca No hagas ruido.", model_id: "eleven_v4_turbo", language_code: "es" },
  ]);
});
