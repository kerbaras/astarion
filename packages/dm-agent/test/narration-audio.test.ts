import assert from "node:assert/strict";
import { test } from "node:test";
import { castNarration, createNarrationAudio } from "../src/narration-audio.js";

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

test("synthesis uses Spanish, coalesces requests and falls back on provider failure and budget limits", async () => {
  let calls = 0;
  const audio = createNarrationAudio("test-key", async (url, options) => {
    calls++;
    assert.match(String(url), /\/voice\/stream\?/u);
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body, { text: calls === 1 ? "Pasá." : "Che", model_id: "eleven_multilingual_v2", language_code: "es" });
    return calls === 1 ? new Response("sample") : new Response(null, { status: 503 });
  }, 8);
  const first = audio("game:1:0", "voice", "Pasá.");
  assert.equal(first, audio("game:1:0", "voice", "Pasá."));
  assert.deepEqual(await first, Buffer.from("sample"));
  assert.equal(await audio("game:1:1", "voice", "Che"), null);
  assert.equal(await audio("game:1:1", "voice", "Che"), null);
  assert.equal(await audio("game:1:2", "voice", "Otro texto."), null);
  assert.equal(calls, 2);

  const offline = createNarrationAudio("test-key", async () => { throw new Error("provider timeout"); });
  assert.equal(await offline("game:1:0", "voice", "Pasá."), null);
});
