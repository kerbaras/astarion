import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { createDefaultContextSystem } from "@astarion/brain/context";
import type { DmContextSystemOption } from "@astarion/brain/context";
import type { DmModel, Reply } from "@astarion/brain/model";
import { createGameServer } from "../src/serve.js";

const canonDemo: CampaignPackageV2 = JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url), "utf8"));
type Intent = Record<string, unknown>;

/** Plays a hosted runtime-2 canon-demo game with scripted declarations and a matching plan. */
async function playToEnding(t: TestContext, seed: number, turns: { say: string; bea?: string; intents: Intent[] }[],
  contextSystem?: DmContextSystemOption) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-ending-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const brain: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "La oscuridad responde a cada paso del grupo.", calls: [] };
      const prompt = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)?.text ?? "";
      const turn = [...turns].reverse().find(({ say }) => prompt.includes(say));
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: turn?.intents ?? [] } }] };
    },
  };
  const hostToken = "host";
  const srv = createGameServer(brain, {
    audit: () => {}, dataDir: dir, seed, timeoutMs: 30_000, hostToken, kitCampaign: canonDemo, contextSystem,
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  let closing: Promise<void> | undefined;
  const close = () => closing ??= srv.close();
  t.after(close);
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const call = async (path: string, token?: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, unknown>;
  };
  const gameId = String((await call("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const [ana, bea] = await Promise.all([
    call(`/games/${gameId}/join`, undefined, { name: "Ana", job: "guerrero", gender: "femenino" }),
    call(`/games/${gameId}/join`, undefined, { name: "Bea", job: "sanador", gender: "femenino" }),
  ]).then((joined) => joined.map(({ token }) => String(token)));
  const scenes: string[] = [];
  let state: Record<string, unknown> = {};
  for (const [index, { say, bea: reply = "voy con Ana" }] of turns.entries()) {
    const turn = index + 1;
    await call(`/games/${gameId}/messages`, ana, { kind: "action", turn, inputId: `a${turn}`, text: say });
    await call(`/games/${gameId}/messages`, bea, { kind: "action", turn, inputId: `b${turn}`, text: reply });
    for (let i = 0; i < 200; i++) {
      state = await call(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, hostToken);
      if (state.phase === "finished" || (state.turn === turn + 1 && state.phase === "waiting")) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    scenes.push(String(state.sceneId));
  }
  return { scenes, state, narration: (state.narration as { kind: string; text: string }[]).map(({ text }) => text), close };
}

/** The objective's verdict, which the finished game's recap card closes with. */
const verdict = (state: Record<string, unknown>) => (state.ending as { recap: string[] }).recap.at(-1)!;

test("hosted runtime 2 reaches canon-demo's finale on the dry sluice through a stealth Feature and two NPC deals", async (t) => {
  const events: string[] = [];
  const { scenes, state, narration, close } = await playToEnding(t, 2, [
    { say: "aflojo el pasador y abrimos la compuerta lateral", bea: "abrimos la compuerta", intents: [
      { id: "i1", kind: "interact", actor: "hero_1", span: "aflojo el pasador", featureId: "compuerta_lateral", transitionId: "aflojar_pasador" },
      { id: "i2", kind: "interact", actor: "hero_2", span: "abrimos la compuerta", featureId: "compuerta_lateral", transitionId: "abrir_compuerta", dependsOn: ["i1"] },
    ] },
    { say: "nos deslizamos por la compuerta", intents: [
      { id: "t1", kind: "travel", actor: "hero_1", span: "nos deslizamos", routeId: "deslizarse_compuerta" },
      { id: "t2", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "deslizarse_compuerta", dependsOn: ["t1"] },
    ] },
    { say: "aceptamos el salvoconducto de la herbalista y la seguimos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "aceptamos", npcId: "herbalista", dialogueKind: "deal", offerId: "salvoconducto_raices" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "la seguimos", routeId: "trato_herbalista", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "trato_herbalista", dependsOn: ["d1"] },
    ] },
    { say: "pactamos la tregua con la Reina y cruzamos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "pactamos", npcId: "queen", dialogueKind: "deal", offerId: "tregua_del_sello" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "pacto_con_reina", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "pacto_con_reina", dependsOn: ["d1"] },
    ] },
  ], (init) => ({
    ...createDefaultContextSystem(init),
    async onTurnEnd({ saveState, transcript }) {
      await Promise.resolve();
      saveState?.({});
      if (transcript.narration.some(({ text }) => text.includes("El grupo llega a El Portal del Sur"))) events.push("final sync");
    },
    close() { events.push("closed"); },
  }));
  assert.deepEqual(scenes, ["crossroads", "boveda_de_raices", "camara_del_portal", "portal_del_sur"]);
  assert.equal(state.phase, "finished");
  assert.match(narration.at(-1)!, /Sellaron el trato con .+\./);
  assert.equal(narration.join(" ").match(/Sellaron el trato con/gu)?.length, 1, "the crossing and finale share one account");
  assert.doesNotMatch(narration.join(" "), /Objetivo (?:cumplido|sin cumplir)/u, "the verdict is the recap's, not the narration's");
  assert.match(narration.at(-1)!, /El grupo llega a El Portal del Sur/);
  assert.match(narration.join(" "), /soberana del calabozo del sur recibe el tributo/i);
  assert.equal(narration[2]!.match(/El grupo llega a Bóveda de Raíces\./gu)?.length, 1, "both heroes going is one journey, told once");
  assert.doesNotMatch(narration[2]!, /ya está en/u);
  const { outcome, recap } = state.ending as { outcome: string; recap: string[] };
  assert.equal(outcome, "completed");
  assert.match(recap[0]!, /^Recorrieron .+, Bóveda de Raíces, .+ y El Portal del Sur\.$/u);
  assert.match(recap[1]!, /^Sellaron el trato con .+\.$/u);
  assert.ok(narration.at(-1)!.includes(recap[1]!), "the recap names the NPC as the table heard it");
  assert.match(recap.at(-1)!, /^Objetivo cumplido: /u);
  assert.deepEqual(events, ["final sync", "closed"], "the finished game closes its context while the host is still running");
  await close();
  assert.deepEqual(events, ["final sync", "closed"], "host shutdown does not close the context twice");
});

test("hosted runtime 2 reaches canon-demo's finale on the flooded sluice, which has no travel exit", async (t) => {
  const { scenes, state, narration } = await playToEnding(t, 0, [
    { say: "cruzamos la crecida por la pasarela alta", intents: [
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "cruzar_pasarela" },
    ] },
    { say: "ato la cuerda a la pasarela y cruzamos", intents: [
      { id: "i1", kind: "interact", actor: "hero_1", span: "ato la cuerda", featureId: "pasarela_alta", transitionId: "atar_cuerda" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "cruzar_pasarela", dependsOn: ["i1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "cruzar_pasarela", dependsOn: ["i1"] },
    ] },
    { say: "forzamos la reja y la abrimos", bea: "la abrimos", intents: [
      { id: "i1", kind: "interact", actor: "hero_1", span: "forzamos la reja", featureId: "reja_boveda", transitionId: "forzar_reja" },
      { id: "i2", kind: "interact", actor: "hero_2", span: "la abrimos", featureId: "reja_boveda", transitionId: "abrir_reja", dependsOn: ["i1"] },
    ] },
    { say: "nos colamos por la reja", intents: [
      { id: "t1", kind: "travel", actor: "hero_1", span: "nos colamos", routeId: "colarse_por_reja" },
      { id: "t2", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "colarse_por_reja" },
    ] },
    { say: "sostenemos las runas con la Reina y salimos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "sostenemos las runas", npcId: "queen", dialogueKind: "deal", offerId: "alianza_de_contencion" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "salimos", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
    ] },
  ]);
  assert.deepEqual(scenes, ["crossroads", "boveda_de_raices", "boveda_de_raices", "camara_del_portal", "portal_del_sur"]);
  assert.equal(state.phase, "finished");
  assert.match(verdict(state), /^Objetivo cumplido: Verificar la contención de la soberana del calabozo del sur/);
  assert.doesNotMatch(narration.at(-1)!, /Objetivo cumplido/);
});

test("hosted runtime 2 withholds the messenger objective until the promised handoff is committed and told", async (t) => {
  const withoutHandoff = await playToEnding(t, 1, [
    { say: "escoltamos a Lucho hasta la Bóveda", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "escoltamos a Lucho", npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
      { id: "t0", kind: "travel", actor: "hero_1", span: "hasta la Bóveda", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
    ] },
    { say: "forzamos la reja y la abrimos", bea: "la abrimos", intents: [
      { id: "i1", kind: "interact", actor: "hero_1", span: "forzamos", featureId: "reja_boveda", transitionId: "forzar_reja" },
      { id: "i2", kind: "interact", actor: "hero_2", span: "abrimos", featureId: "reja_boveda", transitionId: "abrir_reja", dependsOn: ["i1"] },
    ] },
    { say: "pasamos por la reja", intents: [
      { id: "t0", kind: "travel", actor: "hero_1", span: "pasamos", routeId: "colarse_por_reja" },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "colarse_por_reja" },
    ] },
    { say: "sostenemos las runas con la Reina y cruzamos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "sostenemos", npcId: "queen", dialogueKind: "deal", offerId: "alianza_de_contencion" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
    ] },
  ]);
  assert.equal(withoutHandoff.state.phase, "finished");
  assert.ok(withoutHandoff.narration.slice(0, -1).some((line) => /entregarle el tubo sellado a Mireya/i.test(line)));
  assert.match(verdict(withoutHandoff.state), /^Objetivo sin cumplir: Llevar la prueba del mensajero/);
  assert.doesNotMatch(withoutHandoff.narration.at(-1)!, /Objetivo (?:cumplido|sin cumplir)/u);

  const withHandoff = await playToEnding(t, 1, [
    { say: "escoltamos a Lucho hasta la Bóveda", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "escoltamos a Lucho", npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
      { id: "t0", kind: "travel", actor: "hero_1", span: "hasta la Bóveda", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
    ] },
    { say: "ubico la baldosa; Lucho, abrí la carta, y forzamos la reja", bea: "forzamos la reja", intents: [
      { id: "check", kind: "check", actor: "hero_1", span: "ubico la baldosa", checkId: "examinar_baldosa_inundada" },
      { id: "c1", kind: "talk", actor: "hero_1", span: "abrí la carta", npcId: "mensajero", dialogueKind: "answer", clueId: "carta_de_contencion" },
      { id: "i1", kind: "interact", actor: "hero_2", span: "forzamos", featureId: "reja_boveda", transitionId: "forzar_reja" },
    ] },
    { say: "abrimos la reja y pasamos", intents: [
      { id: "i2", kind: "interact", actor: "hero_1", span: "abrimos", featureId: "reja_boveda", transitionId: "abrir_reja" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "pasamos", routeId: "colarse_por_reja", dependsOn: ["i2"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "colarse_por_reja", dependsOn: ["i2"] },
    ] },
    { say: "sostenemos las runas con la Reina y cruzamos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "sostenemos", npcId: "queen", dialogueKind: "deal", offerId: "alianza_de_contencion" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
    ] },
  ]);
  assert.equal(withHandoff.state.phase, "finished");
  assert.ok(withHandoff.narration.some((line) => /el mensajero:.*aguantando la brecha/i.test(line)));
  assert.ok(withHandoff.narration.some((line) => /si rompemos el sello, Mireya no va a reconocer la prueba/i.test(line)));
  assert.match(verdict(withHandoff.state), /^Objetivo cumplido: Llevar la prueba del mensajero/);
});

test("hosted runtime 2 credits Lucho's sealed handoff to Mireya without a separate reading", async (t) => {
  const { state, narration } = await playToEnding(t, 1, [
    { say: "escoltamos a Lucho hasta la Bóveda", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "escoltamos a Lucho", npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
      { id: "t0", kind: "travel", actor: "hero_1", span: "hasta la Bóveda", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "escoltar_mensajero", dependsOn: ["d1"] },
    ] },
    { say: "Lucho, entregale el tubo a Mireya; aceptamos su escolta", intents: [
      { id: "h1", kind: "handoff", actor: "hero_1", span: "entregale el tubo a Mireya", clueId: "carta_de_contencion", fromId: "mensajero", targetId: "vigia" },
      { id: "d2", kind: "talk", actor: "hero_1", span: "aceptamos su escolta", npcId: "vigia", dialogueKind: "deal", offerId: "salvoconducto_contencion", escort: true, dependsOn: ["h1"] },
    ] },
    { say: "seguimos a Mireya a la Cámara", intents: [
      { id: "t0", kind: "travel", actor: "hero_1", span: "seguimos", routeId: "entregar_sello_mensajero" },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "entregar_sello_mensajero" },
    ] },
    { say: "sostenemos las runas con la Reina y cruzamos", intents: [
      { id: "d1", kind: "talk", actor: "hero_1", span: "sostenemos", npcId: "queen", dialogueKind: "deal", offerId: "alianza_de_contencion" },
      { id: "t0", kind: "travel", actor: "hero_1", span: "cruzamos", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
      { id: "t1", kind: "travel", actor: "hero_2", span: "voy con Ana", routeId: "aliarse_con_reina", dependsOn: ["d1"] },
    ] },
  ]);
  assert.equal(state.phase, "finished");
  assert.ok(narration.some((line) => /el mensajero le entrega el tubo de corteza con la carta a Mireya/iu.test(line)), narration.join("\n"));
  assert.doesNotMatch(narration.join("\n"), /aguantando la brecha/i);
  assert.match(verdict(state), /^Objetivo cumplido: Llevar la prueba del mensajero/);
  assert.doesNotMatch(narration.join("\n"), /Objetivo cumplido/);
});
