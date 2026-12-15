import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { DmModel } from "../src/index.js";
import { createGameServer } from "../src/serve.js";

const hostToken = "test-host-token";

async function setup(t: TestContext, model: DmModel, timeoutMs = 2_000, auditWrite?: () => void) {
  const audit: Record<string, unknown>[] = [];
  const { server, close } = createGameServer(model, { seed: 42, timeoutMs, hostToken, audit: (event) => {
    audit.push(event);
    auditWrite?.();
  } });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(close);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = async (path: string, status: number, input?: object, token?: string) => {
    const response = await fetch(base + path, input && {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    });
    assert.equal(response.status, status, path);
    return path === "/" ? response.text() : response.json();
  };
  const create = async (size?: number) => {
    const { gameId } = await request("/games", 201, { size }, hostToken);
    const path = `/games/${gameId}`;
    return {
      join: (name: string, job: string, status = 201, gender?: string) =>
        request(path + "/join", status, { name, job, ...(gender && { gender }) }),
      state: (after = 0) => request(path + `?after=${after}`, 200),
      act: (turn: number, text: string, token?: string, status = 202) =>
        request(path + "/actions", status, { turn, text }, token),
    };
  };
  return { request, create, audit };
}

async function poll<T>(read: () => Promise<T>, ready: (state: T) => boolean) {
  const deadline = Date.now() + 3_000;
  do {
    const state = await read();
    if (ready(state)) return state;
    await delay(10);
  } while (Date.now() < deadline);
  throw new Error("Game state did not advance");
}

test("three seats share actions and incremental narration without sharing player credentials", async (t) => {
  const rounds: unknown[] = [];
  const { request, create, audit } = await setup(t, {
    async generate(_system, messages) {
      const { actions } = JSON.parse((messages[0] as { text: string }).text);
      rounds.push(actions);
      return { text: "[[hero_1]] busca huellas, [[hero_2]] mira al sur y [[hero_3]] escucha." };
    },
  });
  assert.match(await request("/", 200), /Authorization: Bearer/);
  await request("/games", 401, { size: 3 });
  const game = await create();
  const first = await game.join("Irma", "guerrero");
  await request("/games", 401, { size: 3 }, first.token);
  assert.equal((await game.state()).phase, "lobby");
  await game.join("irma", "mago", 409);
  await game.join("Amira", "invalid", 400);
  const second = await game.join("Amira", "mago");
  const third = await game.join("Beto", "sanador");
  await game.join("Cuarto", "asesino", 409);
  const initial = await game.state();
  assert.equal(initial.phase, "waiting");
  assert.deepEqual(initial.eligible, [first.playerId, second.playerId, third.playerId]);
  assert.equal(initial.narration[0].cursor, 1);
  assert.equal(
    initial.narration[0].text,
    "El grupo se reúne en Encrucijada. Hacia el sur, entre los árboles, se esconde un calabozo. ¿Qué hacen?",
  );
  assert.doesNotMatch(initial.narration[0].text, /\[\[|\]\]/);
  assert.deepEqual(initial.party.map(({ job }: { job: string }) => job), ["guerrero", "mago", "sanador"]);

  await game.act(1, "Escucho.", third.token);
  await game.act(1, "Repito.", third.token, 409);
  await game.act(1, "Sin credencial.", undefined, 401);
  await game.act(1, "Busco huellas.", first.token);
  assert.deepEqual(rounds, []);
  await game.act(1, "Miro hacia el sur.", second.token);
  const resolved = await poll(() => game.state(initial.cursor), ({ turn }) => turn === 2);
  assert.deepEqual(rounds, [[
    { playerId: third.playerId, text: "Escucho." },
    { playerId: first.playerId, text: "Busco huellas." },
    { playerId: second.playerId, text: "Miro hacia el sur." },
  ]]);
  assert.deepEqual(resolved.narration, [{
    cursor: 2, turn: 1, kind: "dm", text: "Irma busca huellas, Amira mira al sur y Beto escucha.",
  }]);
  assert.deepEqual(resolved.submitted, []);
  assert.deepEqual((await game.state(resolved.cursor)).narration, []);
  await game.act(1, "Turno anterior.", second.token, 409);
  assert.equal(audit.filter(({ event }) => event === "action").length, 3);
  assert.equal(audit.filter(({ event }) => event === "narration").length, 2);
  assert.ok(audit.some(({ event, status }) => event === "request" && status === 401));
  const publicData = JSON.stringify({ initial, resolved, audit });
  for (const token of [hostToken, first.token, second.token, third.token]) assert.ok(!publicData.includes(token));
});

test("an idle player cannot block an exploration round", async (t) => {
  const { create } = await setup(t, { async generate() { return { text: "[[hero_2]] sigue explorando." }; } }, 100);
  const game = await create(2);
  const idle = await game.join("Irma", "guerrero");
  const active = await game.join("Beto", "asesino");
  await game.act(1, "Busco huellas.", active.token);
  const resolved = await poll(() => game.state(1), ({ turn }) => turn === 2);
  assert.equal(resolved.deadline, null);
  assert.deepEqual(resolved.eligible, [idle.playerId, active.playerId]);
  assert.deepEqual(resolved.narration, [{ cursor: 2, turn: 1, kind: "dm", text: "Beto sigue explorando." }]);
});

test("a shared round resolves every submitted action before committing initiative", async (t) => {
  const roundInputs: unknown[] = [];
  const { create, audit } = await setup(t, {
    async generate(system, messages, tools) {
      const prompt = messages[0];
      assert.equal(prompt.role, "user");
      if (prompt.role !== "user") throw new Error("Expected the round input");
      const { actions, player } = JSON.parse(prompt.text);
      if (player?.mode === "combate") return { text: "el combate continúa." };
      const toolMessages = messages.filter(({ role }) => role === "tool");
      if (toolMessages.length) {
        if (messages.at(-1)?.role === "user") {
          assert.deepEqual(tools, []);
          assert.match(JSON.stringify(messages.at(-1)), /tercera persona/);
          return { text: "[[hero_1]] avanza; [[hero_2]] examina las runas y [[hero_3]] sigue las huellas." };
        }
        return { text: "[[hero_1]] avanza y [[hero_2]] examina las runas. yo, [[hero_3]], busco huellas." };
      }
      roundInputs.push(actions);
      assert.match(system, /tercera persona/);
      return { calls: [
        { id: "move", name: "move_party", args: { locationId: "southern_dungeon" } },
        { id: "combat", name: "start_combat", args: { participants: ["hero_1", "hero_2", "hero_3", "queen"] } },
        { id: "skip", name: "next_turn", args: {} },
        { id: "runes", name: "request_check", args: { playerId: "hero_2", skill: "saber_arcano", dc: 12, reason: "runas" } },
        { id: "tracks", name: "request_check", args: { playerId: "hero_3", stat: "PER", dc: 12, reason: "huellas" } },
      ] };
    },
  });
  const game = await create(3);
  const first = await game.join("Tomás", "guerrero");
  const second = await game.join("Lena", "mago");
  const third = await game.join("Mira", "sanador");
  const actions = [
    { playerId: first.playerId, text: "Viajo al sur y desafío a la reina." },
    { playerId: second.playerId, text: "Examino las runas del calabozo." },
    { playerId: third.playerId, text: "Busco huellas en el calabozo." },
  ];
  for (const [index, seat] of [first, second, third].entries()) await game.act(1, actions[index].text, seat.token);
  const resolved = await poll(() => game.state(1), ({ turn, phase }) => turn === 2 || phase === "finished");
  assert.deepEqual(roundInputs, [actions]);
  const shared = resolved.narration.filter(({ kind, playerId }: { kind: string; playerId?: string }) => kind === "dm" && !playerId);
  assert.equal(shared.length, 1);
  assert.match(shared[0].text, /Tomás.*Lena.*Mira/s);
  assert.doesNotMatch(shared[0].text, /\byo\b/i);
  assert.ok(resolved.narration.every(({ kind }: { kind: string }) => kind !== "table"));
  assert.deepEqual(audit.filter(({ event, name, ok }) =>
    event === "tool" && ok && ["request_check", "start_combat"].includes(String(name))).map(({ name }) => name),
  ["request_check", "request_check", "start_combat"]);
  assert.ok(audit.some(({ event, name, ok }) => event === "tool" && name === "next_turn" && !ok));
  const { initiative, currentActor } = resolved.combat;
  assert.equal(initiative.length, 4);
  assert.match(shared[0].text, /Empieza el combate\. Iniciativa:/);
  assert.equal(currentActor, initiative.find((id: string) => id !== "queen"));
  assert.deepEqual(resolved.eligible, [currentActor]);
  assert.deepEqual(resolved.submitted, []);
});

test("the DM can correct an invalid deferred combat roster", async (t) => {
  const { create, audit } = await setup(t, {
    async generate(_system, messages) {
      const last = messages.at(-1);
      if (last?.role === "tool" && last.call.id === "invalid") {
        assert.deepEqual(last.result, { ok: false, error: "No hay adversario canónico con ID desconocido" });
        return { calls: [{ id: "corrected", name: "start_combat", args: { participants: ["hero_1", "hero_2", "queen"] } }] };
      }
      if (messages.length === 1 && JSON.parse((messages[0] as { text: string }).text).actions) {
        return { calls: [
          { id: "move", name: "move_party", args: { locationId: "southern_dungeon" } },
          { id: "invalid", name: "start_combat", args: { participants: ["hero_1", "hero_2", "desconocido"] } },
        ] };
      }
      return { text: last?.role === "tool" ? "[[hero_1]] desafía a la reina mientras [[hero_2]] observa." : "el combate continúa." };
    },
  });
  const game = await create(2);
  const first = await game.join("Irma", "guerrero");
  const second = await game.join("Beto", "asesino");
  await game.act(1, "Viajo al sur y desafío a la reina.", first.token);
  await game.act(1, "Observo.", second.token);
  const resolved = await poll(() => game.state(1), ({ turn, phase }) => turn === 2 || phase === "finished");
  assert.equal(resolved.combat.active, true);
  assert.ok(resolved.combat.initiative.includes("queen"));
  assert.deepEqual(audit.filter(({ event, name }) => event === "tool" && name === "start_combat")
    .map(({ ok }) => ok), [false, true]);
});

test("a valid deferred fight starts even when shared narration cannot be repaired", async (t) => {
  const { create, audit } = await setup(t, {
    async generate(_system, messages, tools) {
      const { actions, player } = JSON.parse(messages[0].role === "user" && messages[0].text.startsWith("{")
        ? messages[0].text : "{}");
      if (player?.mode === "combate") return { text: "el combate continúa." };
      if (actions && messages.length === 1 && tools.length) {
        return { calls: [
          { id: "move", name: "move_party", args: { locationId: "southern_dungeon" } },
          { id: "combat", name: "start_combat", args: { participants: ["hero_1", "hero_2", "queen"] } },
          { id: "check", name: "request_check", args: { playerId: "hero_2", stat: "PER", dc: 12, reason: "huellas" } },
        ] };
      }
      return { text: "yo abro el cofre." };
    },
  });
  const game = await create(2);
  const first = await game.join("Irma", "guerrero");
  const second = await game.join("Beto", "asesino");
  await game.act(1, "Viajo al sur y desafío a la reina.", first.token);
  await game.act(1, "Busco huellas.", second.token);
  const resolved = await poll(() => game.state(1), ({ turn }) => turn === 2);
  assert.equal(resolved.locationId, "southern_dungeon");
  assert.equal(resolved.combat.active, true);
  assert.deepEqual(resolved.eligible, [resolved.combat.currentActor]);
  assert.match(resolved.narration[0].text, /No se pudieron narrar las acciones de Irma, Beto.*Empieza el combate\. Iniciativa:/);
  assert.deepEqual(audit.filter(({ event, name, ok }) =>
    event === "tool" && ok && (name === "request_check" || name === "start_combat")).map(({ name }) => name),
  ["request_check", "start_combat"]);
});

test("audit write failures do not break requests or game resolution", async (t) => {
  const { create } = await setup(t, { async generate() { return { text: "[[hero_1]] explora mientras [[hero_2]] escucha." }; } },
    2_000, () => { throw new Error("ENOSPC"); });
  const game = await create(2);
  const first = await game.join("Irma", "guerrero");
  const second = await game.join("Beto", "asesino");
  await game.act(1, "Busco huellas.", first.token);
  await game.act(1, "Escucho.", second.token);
  const resolved = await poll(() => game.state(1), ({ turn }) => turn === 2);
  assert.equal(resolved.narration.length, 1);
});

test("a shared terminal scene frees capacity while remaining readable", async (t) => {
  const { create, request, audit } = await setup(t, {
    async generate(_system, messages) {
      if (!messages.some(({ role }) => role === "tool")) {
        return { calls: [
          { id: "move", name: "move_party", args: { locationId: "southern_dungeon" } },
          { id: "combat", name: "start_combat", args: { participants: ["hero_1", "hero_2", "queen"] } },
          { id: "gate", name: "advance_beat", args: { beatId: "gate" } },
        ] };
      }
      return { text: "[[hero_1]] y [[hero_2]] llegan al final de la aventura." };
    },
  });
  const game = await create(2);
  const first = await game.join("Irma", "guerrero");
  const second = await game.join("Beto", "asesino");
  await game.act(1, "Avanzo al hito final.", first.token);
  await game.act(1, "Te sigo.", second.token);
  const finished = await poll(() => game.state(), ({ phase }) => phase === "finished");
  assert.equal(finished.sceneId, "gate");
  assert.equal(finished.combat.active, false);
  assert.ok(!audit.some(({ event, name, ok }) => event === "tool" && name === "start_combat" && ok));
  assert.deepEqual(finished.narration.slice(1).filter(({ kind }: { kind: string }) => kind === "dm"), [{
    cursor: 2, turn: 1, kind: "dm", text: "Irma y Beto llegan al final de la aventura.",
  }]);
  for (let i = 0; i < 8; i++) await create();
  await request("/games", 503, { size: 2 }, hostToken);
  assert.equal((await game.state()).phase, "finished");
});

test("initiative accepts only the current hero and the DM takes monster turns", async (t) => {
  const { create, audit } = await setup(t, {
    async generate(_system, messages, tools) {
      const { canon, actions } = JSON.parse((messages[0] as { text: string }).text);
      if (actions) {
        const toolCount = messages.filter(({ role }) => role === "tool").length;
        if (toolCount === 0) {
          return { calls: [{ id: "move", name: "move_party", args: { locationId: "southern_dungeon" } }] };
        }
        if (toolCount === 1) {
          return { calls: [
            { id: "combat", name: "start_combat", args: { participants: [...canon.party.map(({ id }: { id: string }) => id), "queen"] } },
            { id: "skip", name: "next_turn", args: {} },
          ] };
        }
        assert.ok(!tools.some(({ name }) => name === "next_turn"));
        assert.match(JSON.stringify(messages.at(-2)), /aún no hay iniciativa/);
        return { text: "[[hero_1]] desafía a la reina mientras [[hero_2]] espera." };
      }
      return { text: "el combate continúa." };
    },
  }, 1_000);
  const game = await create(2);
  const first = await game.join("Irma", "guerrero");
  const second = await game.join("Beto", "asesino");
  await game.act(1, "Viajo al sur y desafío a la reina.", first.token);
  await game.act(1, "Espero.", second.token);
  const combat = await poll(() => game.state(1), ({ turn }) => turn === 2);
  assert.equal(combat.locationId, "southern_dungeon");
  assert.equal(combat.combat.active, true);
  assert.deepEqual(combat.eligible, [combat.combat.currentActor]);
  assert.ok(!combat.narration.some(({ kind }: { kind: string }) => kind === "table"));
  assert.ok(audit.some(({ event, playerId, name, ok }) =>
    event === "tool" && playerId === undefined && name === "next_turn" && !ok));
  const [current, other] = first.playerId === combat.combat.currentActor ? [first, second] : [second, first];
  await game.act(2, "Ataco.", other.token, 409);
  await game.act(2, "Cedo el turno.", current.token);
  const afterAction = await poll(() => game.state(), ({ turn }) => turn === 3);
  assert.deepEqual(afterAction.eligible, [other.playerId]);
  const afterTimeout = await poll(() => game.state(afterAction.cursor), ({ turn }) => turn === 4);
  assert.deepEqual(afterTimeout.eligible, [current.playerId]);
  assert.ok([...afterAction.narration, ...afterTimeout.narration]
    .some(({ playerId }: { playerId: string }) => playerId === "queen"));
  assert.ok(afterTimeout.narration.some(({ kind, playerId }: { kind: string; playerId: string }) =>
    kind === "table" && playerId === other.playerId));
  const finished = await poll(() => game.state(afterTimeout.cursor), ({ phase }) => phase === "finished");
  assert.equal(finished.combat.currentActor, current.playerId);
  assert.ok(finished.narration.every(({ kind }: { kind: string }) => kind === "table"));
  assert.match(finished.narration.at(-1).text, /inactividad/);
});

test("join capitalizes lowercase character names, stores optional gender, and resolves opening markup in Spanish", async (t) => {
  const { create } = await setup(t, { async generate() { return { text: "[[hero_1]] y [[hero_2]] observan [[crossroads]]." }; } });
  const game = await create(2);
  await game.join("mira", "sanador", 201, "femenino");
  await game.join("tomás", "guerrero", 201, "masculino");
  const initial = await game.state();
  assert.deepEqual(
    initial.party.map(({ name, gender }: { name: string; gender?: string }) => ({ name, gender })),
    [{ name: "Mira", gender: "femenino" }, { name: "Tomás", gender: "masculino" }],
  );
  assert.equal(
    initial.narration[0].text,
    "El grupo se reúne en Encrucijada. Hacia el sur, entre los árboles, se esconde un calabozo. ¿Qué hacen?",
  );
  assert.equal(initial.locations.find(({ id }: { id: string }) => id === "crossroads")?.name, "Encrucijada");
  assert.equal(initial.npcs.find(({ id }: { id: string }) => id === "queen")?.name, "Reina Druida");
});

test("final join succeeds when a hero name matches a common word in the opening line", async (t) => {
  const { create } = await setup(t, { async generate() { return { text: "observan el camino." }; } });
  const game = await create(2);
  await game.join("Mira", "sanador", 201, "femenino");
  const last = await game.join("Sur", "guerrero", 201, "masculino");
  assert.ok(last.token);
  const initial = await game.state();
  assert.equal(initial.phase, "waiting");
  assert.equal(
    initial.narration[0].text,
    "El grupo se reúne en Encrucijada. Hacia el sur, entre los árboles, se esconde un calabozo. ¿Qué hacen?",
  );
});
