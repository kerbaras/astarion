import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { CURRENT_RUNTIME_VERSION, LEGACY_RUNTIME_VERSION, projectScene, replay } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel, Reply } from "@astarion/brain/model";
import { MultiplayerGame } from "@astarion/chatroom/multiplayer";
import { createGameServer } from "../src/serve.js";
import { textSnapshot } from "@astarion/brain/text-session";
import { combatTable, makeSheet, sluiceKit } from "@astarion/brain/test/sluice-fixtures";

test("a stalled hosted runtime 2 scene commits the kit's pressure move after pressureAfterTurns turns and narrates it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-director-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cue = "El agua negra trepa por la reja y alguien grita adentro.";
  const outcomes: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) {
        const outcome = messages[0];
        assert.equal(outcome.role, "user");
        outcomes.push(outcome.text);
        return { text: "El patio queda en silencio un instante.", calls: [] };
      }
      const { inputs } = JSON.parse(user.text) as { inputs: { seat: string; text: string }[] };
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan",
          args: { intents: inputs.map(({ seat, text }, i) => text === question
            ? { id: `c${i}`, kind: "scene_question", actor: seat, span: text }
            : { id: `c${i}`, kind: "check", actor: seat, span: text, checkId: "force_door" }) },
        }],
      };
    },
  };
  const kitCampaign = sluiceKit(30);
  kitCampaign.kit.topologies[0].scenes[0].pressureMoves = [{ id: "crecida", kind: "advance_clock", clockId: "alarm", cue }];
  const hostToken = "director-host";
  const srv = createGameServer(model, { audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, manualRolls: true, kitCampaign });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const until = async (token: string, done: (body: Record<string, any>) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const body = await req(`/games/${gameId}?after=0`, token);
      if (done(body)) return body;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail("hosted table did not reach the expected state");
  };

  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const [ana, bea] = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  const question = "¿Vieron algún mensajero?";
  const turn = async (n: number, text = "fuerzo la puerta") => {
    await until(ana, (body) => body.turn === n && body.phase === "waiting");
    await req(`/games/${gameId}/messages`, ana, { kind: "action", turn: n, inputId: `a${n}`, text });
    await req(`/games/${gameId}/messages`, bea, { kind: "ready", turn: n, inputId: `b${n}` });
  };

  await turn(1);
  const { pendingRolls: [roll] } = await until(ana, (body) => body.pendingRolls.length === 1);
  await req(`/games/${gameId}/messages`, ana, { kind: "roll", turn: 1, inputId: "roll1", rollId: roll.rollId, answer: "2" });
  await turn(2, question);
  const questionTurn = await until(ana, (body) => body.turn === 3 && body.phase === "waiting");
  assert.ok((questionTurn.narration as { text: string }[]).some(({ text }) => text.includes("no alcanza para saberlo")));
  await turn(3);
  const { narration } = await until(ana, (body) => body.turn === 4 && body.phase === "waiting");
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const turns = log.read().filter((event): event is Extract<CanonEvent, { type: "exploration_turn_completed" }> =>
    event.type === "exploration_turn_completed");
  assert.deepEqual(turns.map(({ payload }) => [payload.turn, payload.passedIds, payload.pressureMoveId]),
    [[1, ["hero_2"], undefined], [2, ["hero_2"], undefined], [3, ["hero_2"], "crecida"]]);
  assert.deepEqual(turns[1].payload.actedIds, []);
  assert.equal(turns[2].rng.length, 1);
  assert.equal(projectScene(replay(log.read(), d20Ruleset), gameId)?.clocks.get("alarm")?.progress, 2);
  assert.match(outcomes.at(-1)!, /El agua negra trepa por la reja/);
  assert.ok((narration as { text: string }[]).some(({ text }) => text.includes("silencio") || text.includes(cue)));
});

test("a hosted runtime 2 'voy con Ana' on the next turn follows the way Ana chose, even with several exits open", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-follow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "La lluvia no afloja.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs, heldDepartures } = JSON.parse(user.text) as {
        inputs: { seat: string; text: string }[];
        heldDepartures?: { leaderId: string; routeId: string }[];
      };
      const intents = inputs.flatMap(({ seat, text }, i): Record<string, string>[] => {
        if (text === "Voy por la compuerta") return [{ id: `t${i}`, kind: "travel", actor: seat, span: text, routeId: "sluice_gate" }];
        if (text === "Me quedo acá") {
          return [{ id: `a${i}`, kind: "stay", actor: seat, span: text }];
        }
        const routeId = heldDepartures?.find(({ leaderId }) => leaderId === "hero_1")?.routeId;
        return routeId ? [{ id: `t${i}`, kind: "travel", actor: seat, span: text, routeId }] : [];
      });
      const clarification = intents.length ? undefined
        : {
          seat: inputs[0].seat, question: "¿Por dónde vas?",
          options: [
            { label: "Por la entrada", intent: { id: "o1", kind: "travel", actor: inputs[0].seat, span: "Por la entrada", routeId: "front_door" } },
            { label: "Por la compuerta", intent: { id: "o2", kind: "travel", actor: inputs[0].seat, span: "Por la compuerta", routeId: "sluice_gate" } },
          ],
        };
      const declarations = intents.filter(({ kind }) => kind === "stay").map(({ actor, span, kind }) => ({ actor, span, kind }));
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents, declarations, ...(clarification && { clarification }) } }] };
    },
  };
  const kitCampaign = sluiceKit();
  kitCampaign.kit.topologies[0].routes.push({ id: "sluice_gate", from: "yard", to: "inside", method: "travel", requires: [] });
  const hostToken = "follow-host";
  const srv = createGameServer(model, { audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, kitCampaign });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const until = async (token: string, done: (body: Record<string, any>) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const body = await req(`/games/${gameId}?after=0`, token);
      if (done(body)) return body;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail("hosted table did not reach the expected state");
  };

  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const [ana, bea] = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  await until(ana, (body) => body.turn === 1 && body.phase === "waiting");
  await req(`/games/${gameId}/messages`, ana, { kind: "action", turn: 1, inputId: "a1", text: "Voy por la compuerta" });
  await req(`/games/${gameId}/messages`, bea, { kind: "action", turn: 1, inputId: "b1", text: "Me quedo acá" });
  await until(ana, (body) => body.turn === 2 && body.phase === "waiting");
  await req(`/games/${gameId}/messages`, bea, { kind: "action", turn: 2, inputId: "b2", text: "Voy con Ana" });
  await req(`/games/${gameId}/messages`, ana, { kind: "ready", turn: 2, inputId: "a2" });
  await until(ana, (body) => body.turn === 3 && body.phase === "waiting");
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const travels = log.read().filter((event): event is Extract<CanonEvent, { type: "scene_traveled" }> => event.type === "scene_traveled");
  assert.deepEqual(travels.map(({ payload }) => [payload.routeId, payload.actorIds]), [["sluice_gate", ["hero_1", "hero_2"]]]);
  assert.equal(projectScene(replay(log.read(), d20Ruleset), gameId)?.id, "inside");
});

test("hosted runtime 2 server selector, queries, manual roll continuation across restart, and runtime-1 isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let planCalls = 0;
  const fakeModel: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (tools.some((tool) => tool.name === "submit_turn_plan")) {
        planCalls++;
        const userMessages = messages.filter((m): m is { role: "user"; text: string } => m.role === "user");
        const lastUser = JSON.stringify((JSON.parse(userMessages[0]?.text ?? "{}") as { inputs?: unknown }).inputs ?? []);
        if (lastUser.includes("fuerzo")) {
          return {
            text: "",
            calls: [{
              id: `plan_${planCalls}`,
              name: "submit_turn_plan",
              args: {
                intents: [
                  { id: "h1", kind: "help", actor: "hero_2", span: "ayudo a Ana", checkId: "force_door", helpedPlayerId: "hero_1", participation: "Sostengo la hoja" },
                  { id: "c1", kind: "check", actor: "hero_1", span: "fuerzo la puerta", checkId: "force_door", dependsOn: ["h1"] },
                ],
              },
            }],
          };
        }
        if (lastUser.includes("pregunto")) {
          return {
            text: "",
            calls: [{
              id: `plan_${planCalls}`,
              name: "submit_turn_plan",
              args: {
                intents: [
                  { id: "d1", kind: "talk", actor: "hero_1", span: "le pregunto al Sereno por el pestillo", npcId: "guard", dialogueKind: "answer", clueId: "latch" },
                  { id: "t0", kind: "travel", actor: "hero_1", span: "y entramos", routeId: "enter_travel", dependsOn: ["d1"] },
                  { id: "t1", kind: "travel", actor: "hero_2", span: "entramos usando el pestillo", routeId: "enter_travel", dependsOn: ["d1"] },
                ],
              },
            }],
          };
        }
        return {
          text: "",
          calls: [{
            id: `plan_${planCalls}`,
            name: "submit_turn_plan",
            args: {
              intents: [
                { id: "t2", kind: "travel", actor: "hero_1", span: "caminamos hacia la salida del dique", routeId: "walk" },
              ],
            },
          }],
        };
      }
      return { text: "El patio resuena mientras el grupo actúa.", calls: [] };
    },
  };

  const hostToken = "test-host-token";
  const auditEvents: Record<string, unknown>[] = [];
  const startServer = () => createGameServer(fakeModel, {
    audit: (event) => auditEvents.push(event),
    dataDir: dir,
    seed: 11,
    timeoutMs: 30_000,
    hostToken,
    manualRolls: true,
    kitCampaign: sluiceKit(12),
  });

  let srv = startServer();
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  let base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  t.after(async () => { await srv.close(); });

  const req = async (path: string, options: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, options);
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  // POST /games with runtime: 1 still selects the legacy runtime.
  const r1 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2, runtime: 1 }),
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.runtime, 1);

  // Default POST /games creates a hosted runtime-2 game.
  const r2 = await req("/games", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
    body: JSON.stringify({ size: 2 }),
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.runtime, 2);
  const gameId = String(r2.body.gameId);

  const j1 = await req(`/games/${gameId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ana", job: "guerrero", gender: "femenino" }),
  });
  const j2 = await req(`/games/${gameId}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Bea", job: "sanador", gender: "femenino" }),
  });
  const t1 = String(j1.body.token);
  const t2 = String(j2.body.token);

  // Read-only query returns HTTP 200 immediately with zero mutations.
  const queryRes = await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "query", turn: 1, text: "¿Cuántos PV tengo?" }),
  });
  assert.equal(queryRes.status, 200);
  assert.equal(queryRes.body.kind, "query");
  assert.match(String(queryRes.body.answer), /puntos de vida/);

  // Turn 1: both players submit; Brain plans help + check -> suspends for manual roll!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 1, inputId: "t1_a1", text: "fuerzo la puerta" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "action", turn: 1, inputId: "t1_a2", text: "ayudo a Ana" }),
  });

  // Poll until turn 1 suspends awaiting roll.
  let pendingRollId = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    const rolls = st.body.pendingRolls as { rollId: string }[];
    if (st.body.phase === "waiting" && rolls.length === 1) {
      pendingRollId = rolls[0].rollId;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!pendingRollId) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    assert.fail(`expected suspended manual roll; state=${JSON.stringify({ phase: st.body.phase, turn: st.body.turn, pendingRolls: st.body.pendingRolls, narration: st.body.narration })} audit=${JSON.stringify(auditEvents)}`);
  }

  // Restart server from SQLite while roll is pending!
  await srv.close();
  srv = startServer();
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;

  // Submit roll continuation after restart (2d20 because of Help).
  const rollRes = await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "roll", turn: 1, inputId: "t1_roll", rollId: pendingRollId, answer: "9 15" }),
  });
  assert.equal(rollRes.status, 202);

  // Wait for turn 2!
  let turnAfterRoll = 1;
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    if (st.body.turn === 2 && st.body.phase === "waiting") {
      turnAfterRoll = 2;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(turnAfterRoll, 2);
  // Turn 1 was planned only ONCE (never replanned on roll resume!).
  assert.equal(planCalls, 1);

  // Turn 2: canonical dialogue reveals latch and unlocks search route into Sala de cadenas!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 2, inputId: "t2_a1", text: "le pregunto al Sereno por el pestillo y entramos" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "action", turn: 2, inputId: "t2_a2", text: "entramos usando el pestillo" }),
  });

  let sceneAfterTurn2 = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    if (st.body.turn === 3 && st.body.phase === "waiting") {
      sceneAfterTurn2 = String(st.body.sceneId);
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(sceneAfterTurn2, "inside");

  // Turn 3: travel to terminal scene finishes the hosted runtime-2 game!
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1}` },
    body: JSON.stringify({ kind: "action", turn: 3, inputId: "t3_a1", text: "caminamos hacia la salida del dique" }),
  });
  await req(`/games/${gameId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t2}` },
    body: JSON.stringify({ kind: "ready", turn: 3, inputId: "t3_r2" }),
  });

  let finalPhase = "";
  for (let i = 0; i < 40; i++) {
    const st = await req(`/games/${gameId}?after=0&afterRoll=0&afterAction=0`, {
      headers: { Authorization: `Bearer ${t1}` },
    });
    if (st.body.phase === "finished") {
      finalPhase = "finished";
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(finalPhase, "finished");
});

test("a retreat split across exits does not move anyone", (t) => {
  {
    const kit = sluiceKit();
    kit.kit.topologies[0].routes.push({ id: "dash", from: "yard", to: "end", method: "travel", requires: [] });
    const { store, ctx, state, play, combat } = combatTable(t, 12, kit);
    for (const [id, name] of [["ana", "Ana"], ["bea", "Bea"]]) {
      store.record({ type: "set_sheet", playerId: id, sheet: { ...makeSheet(id, name), zone: "lejos" } }, ctx);
    }
    play("bea", { kind: "attack", targetId: "guard" });
    const exits: Record<string, string> = { ana: "enter_travel", bea: "dash" };
    for (let i = 0; combat() && i < 10; i++) play(combat()!.actor!, { kind: "flee", exitId: exits[combat()!.actor!] });
    assert.ok(store.read().some(({ type }) => type === "combat_fled"));
    assert.equal(store.read().some(({ type }) => type === "scene_traveled"), false, "the party split across two exits");
    assert.equal(projectScene(state(), ctx.sessionId)?.id, "yard");
  }
});

for (const split of [false, true]) test(split ? "a split retreat publishes the resume recap to both seats"
  : "a hosted runtime 2 table drops talk queued before a fight and leaves the room after a full retreat", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-retreat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planned: { text: string; inCombat: boolean }[][] = [];
  let fought = false;
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "El agua golpea la reja.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs } = JSON.parse(user.text) as { inputs: { id?: string; seat: string; text: string }[] };
      planned.push(inputs.map(({ text }) => ({ text, inCombat: fought })));
      const intents = inputs.flatMap(({ seat, text }, i): Record<string, string>[] => {
        if (text === "Ataco al Sereno") return [{ id: `a${i}`, kind: "attack", actor: seat, span: text, targetId: "guard" }];
        if (text === "Huyo a la sala" || text === "Huyo por el otro lado") return [{ id: `f${i}`, kind: "flee", actor: seat,
          span: text, exitId: text === "Huyo a la sala" ? "enter_travel" : "dash" }];
        return [];
      });
      const attack = inputs.find(({ text }) => text === "Ataco al Sereno");
      if (attack) fought = true;
      const consumedInputIds = attack?.id ? [attack.id] : undefined;
      return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents, ...(consumedInputIds && { decision: "advance", consumedInputIds }),
      } }] };
    },
  };
  const hostToken = "retreat-host";
  const kit = sluiceKit(12);
  if (split) kit.kit.topologies[0].routes.push({ id: "dash", from: "yard", to: "end", method: "travel", requires: [] });
  const srv = createGameServer(model, {
    audit: () => {}, dataDir: dir, seed: 7, timeoutMs: 30_000, hostToken, manualRolls: false, kitCampaign: kit,
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return await res.json() as Record<string, any>;
  };
  const gameId = String((await req("/games", hostToken, { size: 2, runtime: 2 })).gameId);
  const tokens = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).token)));
  for (let i = 0; i < 200; i++) {
    const body = await req(`/games/${gameId}?after=0`, tokens[0]);
    if (body.turn === 1 && body.phase === "waiting") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await req(`/games/${gameId}/messages`, tokens[0], { kind: "action", turn: 1, inputId: "a1", text: "Ataco al Sereno" });
  await req(`/games/${gameId}/messages`, tokens[1], { kind: "action", turn: 1, inputId: "b1", text: "Me guardo la llave del dique" });

  let state: Record<string, any> = {};
  for (let poll = 0; poll < 400; poll++) {
    const states = await Promise.all(tokens.map((token) => req(`/games/${gameId}?after=0`, token)));
    state = states[0];
    if (fought && state.turn > 1 && !state.combat.monsters.length && state.phase === "waiting") break;
    for (const [i, { body }] of states.map((body) => ({ body })).entries()) {
      const seat = body.party[i].id;
      if (body.combat.monsters.length && body.phase === "waiting" && body.eligible.includes(seat) && !body.submitted.includes(seat)) {
        await req(`/games/${gameId}/messages`, tokens[i], { kind: "action", turn: body.turn, inputId: `t${body.turn}`,
          text: split && i === 1 ? "Huyo por el otro lado" : "Huyo a la sala" });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (split) {
    await srv.close();
    const path = join(dir, `${gameId}.sqlite`);
    const log = new SqliteCanonLog(path, undefined, { readOnly: true });
    try {
      assert.ok(log.read().some(({ type }) => type === "combat_fled"), "the party retreats");
      assert.ok(!log.read().some(({ type }) => type === "scene_traveled"), "the party split across exits");
    } finally { log.close(); }
    const resumed = new MultiplayerGame(model, gameId, path, () => {});
    t.after(() => resumed.close());
    resumed.resume();
    for (const token of tokens) assert.match(
      resumed.playerState(Number(state.cursor), 0, 0, token).narration.map(({ text }) => text).join(" "), /Hasta acá:/u);
    return;
  }
  const regrouped = Number(state.turn);
  await req(`/games/${gameId}/messages`, tokens[0], { kind: "action", turn: regrouped, inputId: "a-after", text: "Miro a Bea" });
  await req(`/games/${gameId}/messages`, tokens[1], { kind: "action", turn: regrouped, inputId: "b-after", text: "Respiro hondo" });
  for (let i = 0; i < 200 && !planned.some((inputs) => inputs.some(({ text }) => text === "Miro a Bea")); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await srv.close();

  const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
  t.after(() => log.close());
  const events = log.read();
  assert.ok(events.some(({ type }) => type === "combat_fled"), "the party retreats");
  assert.equal(projectScene(replay(events, d20Ruleset), gameId)?.id, "inside", "the hosted scene follows the retreat");
  assert.equal(events.filter(({ type }) => type === "combat_started").length, 1);
  const afterFight = planned.slice(1).flat().map(({ text }) => text);
  assert.ok(afterFight.includes("Miro a Bea"), "the table plays on after the retreat");
  assert.ok(!afterFight.includes("Me guardo la llave del dique"), `stale talk replayed: ${JSON.stringify(planned)}`);
});

async function hostedFight(t: TestContext, { timeoutMs, idle }: { timeoutMs: number; idle?: number }) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-r2-combat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some((tool) => tool.name === "submit_turn_plan")) return { text: "El acero choca en el patio.", calls: [] };
      const user = messages.filter((m): m is { role: "user"; text: string } => m.role === "user").at(-1)!;
      const { inputs } = JSON.parse(user.text) as { inputs: { seat: string }[] };
      return {
        text: "",
        calls: [{
          id: "plan", name: "submit_turn_plan",
          args: {
            intents: inputs.map(({ seat }, i) => ({ id: `a${i}`, kind: "attack", actor: seat, span: "ataco al Sereno", targetId: "guard" })),
            declarations: inputs.map(({ seat }) => ({ actor: seat, kind: "attack", span: "ataco al Sereno" })),
          },
        }],
      };
    },
  };
  const hostToken = "combat-host";
  const srv = createGameServer(model, {
    audit: () => {}, dataDir: dir, seed: 7, timeoutMs, hostToken, manualRolls: false, kitCampaign: sluiceKit(12),
  });
  await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await srv.close(); });
  const base = `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}`;
  const req = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };

  const game = await req("/games", hostToken, { size: 2, runtime: 2 });
  const gameId = String(game.body.gameId);
  const tokens = await Promise.all([["Ana", "guerrero"], ["Bea", "asesino"]].map(async ([name, job]) =>
    String((await req(`/games/${gameId}/join`, "", { name, job, gender: "femenino" })).body.token)));

  let fought = false;
  let sheets: { xp: number }[] = [];
  for (let poll = 0; poll < 400; poll++) {
    const states = await Promise.all(tokens.map((token) => req(`/games/${gameId}?after=0`, token)));
    fought ||= states[0].body.combat.monsters.length > 0;
    sheets = states.map(({ body }) => body.panels.sheet);
    if (fought && states[0].body.combat.monsters.length === 0 && states[0].body.phase === "waiting") break;
    for (const [i, { body }] of states.entries()) {
      const seat = body.party[i].id;
      if (i !== idle && body.phase === "waiting" && body.eligible.includes(seat) && !body.submitted.includes(seat)) {
        await req(`/games/${gameId}/messages`, tokens[i], { kind: "action", turn: body.turn, inputId: `t${body.turn}`, text: "ataco al Sereno" });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(fought, "the declared attack starts combat");
  const narration = ((await req(`/games/${gameId}?after=0`, tokens[0])).body.narration as { text: string }[]).map(({ text }) => text);
  return { sheets, narration };
}

test("a hosted runtime 2 table fights a declared attack to victory through the endpoint", async (t) => {
  const { sheets, narration } = await hostedFight(t, { timeoutMs: 30_000 });
  assert.deepEqual(sheets.map(({ xp }) => xp), [25, 25]);
  assert.ok(narration.some((text) => /Comienza el combate/.test(text) || /acero/.test(text)));
});

test("a hosted runtime 2 combat turn that times out hands the turn on and narrates the enemy's turn", async (t) => {
  const { narration } = await hostedFight(t, { timeoutMs: 300, idle: 1 });
  const timedOut = narration.indexOf("Se agotó el tiempo de este turno.");
  assert.ok(timedOut > 0);
  assert.match(narration[timedOut + 1], /(?:recibe|evita) el ataque de la centinela/iu);
});

test("new hosted games default to runtime 2 on the canon-demo kit with a fresh seed; legacy checkpoints still restore", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-default-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model: DmModel = { async generate() { throw new Error("Unexpected model call"); } };
  const hostToken = "test-host-token";
  const start = async () => {
    const srv = createGameServer(model, { audit() {}, dataDir: dir, timeoutMs: 30_000, hostToken });
    await new Promise<void>((resolve) => srv.server.listen(0, "127.0.0.1", resolve));
    return { ...srv, base: `http://127.0.0.1:${(srv.server.address() as AddressInfo).port}` };
  };
  const create = async (base: string, input: object) => {
    const response = await fetch(`${base}/games`, {
      method: "POST", body: JSON.stringify(input),
      headers: { "content-type": "application/json", authorization: `Bearer ${hostToken}` },
    });
    assert.equal(response.status, 201);
    return await response.json() as { gameId: string; runtime: number };
  };
  const header = (gameId: string) => {
    const log = new SqliteCanonLog(join(dir, `${gameId}.sqlite`), undefined, { readOnly: true });
    try {
      const [first] = log.read();
      assert.equal(first.type, "run_started");
      return { ...first.payload, snapshot: textSnapshot(log) };
    } finally {
      log.close();
    }
  };

  let srv = await start();
  const first = await create(srv.base, { size: 2 });
  const second = await create(srv.base, { size: 3 });
  const legacy = await create(srv.base, { size: 2, runtime: 1 });
  assert.deepEqual([first.runtime, second.runtime, legacy.runtime], [2, 2, 1]);
  await srv.close();

  const [a, b, old] = [first, second, legacy].map(({ gameId }) => header(gameId));
  for (const run of [a, b]) {
    assert.equal(run.runtimeVersion, CURRENT_RUNTIME_VERSION);
    assert.equal(run.campaignId, "canon_demo");
    assert.ok(run.snapshot.includes('"sceneWorld"'));
  }
  assert.notEqual(a.seed, b.seed);
  assert.equal(old.runtimeVersion ?? LEGACY_RUNTIME_VERSION, LEGACY_RUNTIME_VERSION);

  srv = await start();
  t.after(() => srv.close());
  for (const { gameId, runtime } of [first, legacy]) {
    const response = await fetch(`${srv.base}/games/${gameId}/join`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ana", job: "guerrero" }),
    });
    assert.equal(response.status, 201, `rejoin runtime ${runtime}`);
    const { token } = await response.json() as { token: string };
    const state = await fetch(`${srv.base}/games/${gameId}?after=0`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(state.status, 200);
    assert.equal(((await state.json()) as { phase: string }).phase, "lobby");
  }
});
