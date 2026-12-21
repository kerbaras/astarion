import assert from "node:assert/strict";
import { test } from "node:test";
import { openaiTranscriber } from "../src/speech.js";

const clip = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" });

function transcribing(t: test.TestContext, text: string) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ text }));
  return openaiTranscriber("key")(clip, ["Mati", "Ema"]);
}

for (const [scenario, text] of [
  ["the prompt read back verbatim (Icespire T57)", "Un jugador le habla al director en una partida de rol en español rioplatense"],
  ["the prompt with its character list", "Un jugador le habla al director en una partida de rol en español rioplatense. Personajes: Mati, Ema."],
  ["the prompt behind OpenAI's context marker", "context: ###\nUn jugador le habla al director en una partida de rol en español rioplatense. Personajes: Mati, Ema."],
  ["a clipped echo of the prompt", "un jugador le habla al director en una partida"],
  ["a clipped echo without its accents", "en espanol rioplatense."],
  ["a lone prompt word", "Director:"],
  ["the character list alone", "Mati, Ema,"],
  ["OpenAI's context marker alone", "context:"],
  ["punctuation with no words", "###"],
] as const) {
  test(`a transcript that echoes the speech-to-text prompt comes back empty: ${scenario}`, async (t) => {
    assert.equal(await transcribing(t, text), "");
  });
}

for (const text of [
  "Le hablo al director de la mina.",
  "Mati, Ema, vengan.",
  "Ema le habla al guardia en voz baja.",
  "¿Puedo hacer una tirada de rol para convencerlo?",
  "Director, ¿puedo atacar al orco?",
  "Mati, hablá.",
  "Hablá con el director.",
]) {
  test(`a player's own words that share prompt words still come through: ${text}`, async (t) => {
    assert.equal(await transcribing(t, text), text);
  });
}

test("through the gateway, transcription uses its OpenAI route with the gateway key", async (t) => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASTARION_GATEWAY_URL: "https://gateway.example.com", ASTARION_GATEWAY_KEY: "sk-virtual" });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ text: "Abro la puerta." }));
  assert.equal(await openaiTranscriber("sk-provider")(clip, []), "Abro la puerta.");
  const [url, init] = fetch.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, "https://gateway.example.com/openai_passthrough/v1/audio/transcriptions");
  assert.deepEqual(init.headers, { authorization: "Bearer sk-virtual" });
});
