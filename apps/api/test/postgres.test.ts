import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import type { DmModel } from "@astarion/brain";
import { textSnapshot } from "@astarion/brain/text-session";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { PostgresGameStore } from "@astarion/store/postgres";
import { checkoutGames, exportGame, importGames } from "../src/postgres-storage.js";
import { createGameServer } from "../src/serve.js";

const admin = process.env.ASTARION_TEST_DATABASE_URL;
const skip = !admin && "set ASTARION_TEST_DATABASE_URL to a Postgres server this test may create databases on";
const hostToken = "test-host-token";

const created: string[] = [];
after(async () => {
  for (const name of created) await adminQuery(`DROP DATABASE ${name} WITH (FORCE)`);
});

async function adminQuery(query: string) {
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  try { await client.query(query); }
  finally { await client.end(); }
}

async function database(t: TestContext) {
  const name = `astarion_test_${randomBytes(6).toString("hex")}`;
  await adminQuery(`CREATE DATABASE ${name}`);
  created.push(name);
  const url = new URL(admin!);
  url.pathname = `/${name}`;
  const direct = new pg.Client({ connectionString: url.href });
  await direct.connect();
  t.after(() => direct.end());
  return { url: url.href, sql: async (query: string, values?: unknown[]) => (await direct.query(query, values)).rows };
}

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-postgres-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Moves the party once, then narrates; enough to commit canon, a journal and receipts every turn. */
function travelingModel(): DmModel {
  let moved = false;
  return { async generate() {
    if (!moved) {
      moved = true;
      return { calls: [{ id: "travel", name: "move_party", args: { locationId: "southern_dungeon" } }] };
    }
    return { text: "[[hero_1]] escucha." };
  } };
}

async function host(t: TestContext, dataDir: string, storage?: PostgresGameStore, model = travelingModel()) {
  const audit: Record<string, unknown>[] = [];
  const game = createGameServer(model, { dataDir, storage, timeoutMs: 15_000, hostToken, defaultRuntime: 1, seed: 42,
    audit: (event) => { audit.push(event); } });
  await new Promise<void>((resolve) => game.server.listen(0, "127.0.0.1", resolve));
  let closing: Promise<void> | undefined;
  const stop = () => closing ??= game.close();
  t.after(stop);
  const base = `http://127.0.0.1:${(game.server.address() as AddressInfo).port}`;
  const request = async (path: string, status: number, input?: object, token = hostToken) => {
    const response = await fetch(base + path, {
      method: input ? "POST" : "GET",
      body: input && JSON.stringify(input),
      headers: { ...(input && { "content-type": "application/json" }), authorization: `Bearer ${token}` },
    });
    const body = await response.json();
    assert.equal(response.status, status, `${path}: ${JSON.stringify(body)}`);
    return body;
  };
  return { request, stop, audit };
}

async function poll<T>(read: () => Promise<T>, ready: (state: T) => boolean) {
  const deadline = Date.now() + 5_000;
  do {
    const state = await read();
    if (ready(state)) return state;
    await delay(10);
  } while (Date.now() < deadline);
  throw new Error("Game state did not advance");
}

function unversioned<T extends { version?: string }>({ version: _version, ...view }: T) {
  return view;
}

/** Two seats play to turn 2 and declare once more; returns what the host saw last. */
async function playTwoTurns(request: Awaited<ReturnType<typeof host>>["request"]) {
  const { gameId } = await request("/games", 201, { size: 2 });
  const path = `/games/${gameId}`;
  const irma = await request(path + "/join", 201, { name: "Irma", job: "guerrero" });
  const amira = await request(path + "/join", 201, { name: "Amira", job: "mago" });
  await request(path + "/actions", 202, { turn: 1, text: "Voy al calabozo." }, irma.token);
  await request(path + "/actions", 202, { turn: 1, text: "Voy con Irma." }, amira.token);
  await poll(() => request(path, 200), ({ turn }) => turn === 2);
  await request(path + "/actions", 202, { turn: 2, text: "Escucho." }, irma.token);
  return { gameId, path, irma, amira, before: await request(path, 200) };
}

test("a hosted game on Postgres comes back whole after its working copy is lost", { skip }, async (t) => {
  const { url, sql } = await database(t);
  const firstDir = tempDir(t);
  const first = await PostgresGameStore.open(url, { lock: true });
  const firstHost = await host(t, firstDir, first);
  const { gameId, path, irma, amira, before } = await playTwoTurns(firstHost.request);
  assert.equal(before.locationId, "southern_dungeon");
  await firstHost.stop();
  await first.close();
  const local = new SqliteCanonLog(join(firstDir, `${gameId}.sqlite`), undefined, { readOnly: true });
  const localSnapshot = textSnapshot(local);
  const localEvents = local.read().length;
  local.close();
  rmSync(firstDir, { recursive: true, force: true });

  const [{ events }] = await sql("SELECT count(*)::int AS events FROM canon_events WHERE game_id = $1", [gameId]);
  assert.equal(events, localEvents);
  const second = await PostgresGameStore.open(url, { lock: true });
  t.after(() => second.close());
  const secondDir = tempDir(t);
  await checkoutGames(second, secondDir);
  const restored = new SqliteCanonLog(join(secondDir, `${gameId}.sqlite`), undefined, { readOnly: true });
  assert.equal(textSnapshot(restored), localSnapshot);
  restored.close();

  const { request, stop } = await host(t, secondDir, second);
  assert.deepEqual(unversioned(await request(path, 200)), unversioned({
    ...before,
    readiness: before.readiness.map((seat: object) => ({ ...seat, present: false })),
  }));
  await request(path + "/actions", 409, { turn: 2, text: "Repito." }, irma.token);
  await request(path + "/actions", 202, { turn: 2, text: "Espero." }, amira.token);
  const after = await poll(() => request(path, 200), ({ turn }) => turn === 3);
  assert.equal(after.phase, "waiting");
  await stop();
  const [{ seq }] = await sql("SELECT max(seq)::int AS seq FROM canon_events WHERE game_id = $1", [gameId]);
  assert.ok(seq > localEvents, "turn 3 canon reached Postgres");
});

test("an API answer is sent only once what it shows is in Postgres", { skip }, async (t) => {
  const { url, sql } = await database(t);
  const store = await PostgresGameStore.open(url, { lock: true });
  t.after(() => store.close());
  const { request } = await host(t, tempDir(t), store);
  const { gameId } = await request("/games", 201, { size: 2 });
  const [{ events }] = await sql("SELECT count(*)::int AS events FROM canon_events WHERE game_id = $1", [gameId]);
  assert.ok(events > 0);
  const irma = await request(`/games/${gameId}/join`, 201, { name: "Irma", job: "guerrero" });
  assert.ok((await sql("SELECT 1 FROM canon_events WHERE game_id = $1 AND event_json LIKE '%Irma%'", [gameId])).length > 0);
  await request(`/games/${gameId}/join`, 201, { name: "Amira", job: "mago" });
  await request(`/games/${gameId}/actions`, 202, { turn: 1, text: "Voy al calabozo.", commandId: "first" }, irma.token);
  assert.equal((await sql("SELECT 1 FROM hosted_command_receipts WHERE game_id = $1 AND command_id = 'first'", [gameId])).length, 1);
});

test("while Postgres refuses writes the API answers 503, and the game catches up once it accepts them", { skip }, async (t) => {
  const { url, sql } = await database(t);
  const store = await PostgresGameStore.open(url, { lock: true });
  t.after(() => store.close());
  const { request, audit } = await host(t, tempDir(t), store);
  const { gameId } = await request("/games", 201, { size: 2 });
  await sql("ALTER TABLE canon_events RENAME TO canon_offline");
  const refused = await request(`/games/${gameId}/join`, 503, { name: "Irma", job: "guerrero" });
  assert.equal(refused.code, "storage_unavailable");
  assert.ok(audit.some(({ event }) => event === "storage_unavailable"));
  await sql("ALTER TABLE canon_offline RENAME TO canon_events");
  const lobby = await poll(() => request(`/games/${gameId}`, 200).catch(() => undefined), (state) => state !== undefined);
  assert.deepEqual(lobby.party.map(({ name }: { name: string }) => name), ["Irma"]);
  assert.ok((await sql("SELECT 1 FROM canon_events WHERE game_id = $1 AND event_json LIKE '%Irma%'", [gameId])).length > 0);
});

test("SQLite saves move into Postgres and back out for the replay tools unchanged", { skip }, async (t) => {
  const { url } = await database(t);
  const sqliteDir = tempDir(t);
  const sqliteHost = await host(t, sqliteDir);
  const { gameId, path, before } = await playTwoTurns(sqliteHost.request);
  await sqliteHost.stop();
  const original = new SqliteCanonLog(join(sqliteDir, `${gameId}.sqlite`), undefined, { readOnly: true });
  const snapshot = textSnapshot(original);
  const events = original.read();
  original.close();

  const store = await PostgresGameStore.open(url, { lock: true });
  t.after(() => store.close());
  assert.deepEqual(await importGames(store, sqliteDir), { imported: [gameId], skipped: [] });
  assert.deepEqual(await importGames(store, sqliteDir), { imported: [], skipped: [gameId] });
  const exported = join(tempDir(t), "export.sqlite");
  await exportGame(store, gameId, exported);
  const copy = new SqliteCanonLog(exported, undefined, { readOnly: true });
  assert.deepEqual(copy.read(), events);
  assert.equal(textSnapshot(copy), snapshot);
  copy.close();

  const workDir = tempDir(t);
  await checkoutGames(store, workDir);
  assert.deepEqual(readdirSync(workDir).sort(), [".seat-revocations.sqlite", `${gameId}.sqlite`]);
  const { request } = await host(t, workDir, store);
  assert.deepEqual(unversioned(await request(path, 200)), unversioned({
    ...before,
    readiness: before.readiness.map((seat: object) => ({ ...seat, present: false })),
  }));
});

test("a save from before turn journals and hosted receipts still imports", { skip }, async (t) => {
  const { url } = await database(t);
  const sqliteDir = tempDir(t);
  const sqliteHost = await host(t, sqliteDir);
  const { gameId, path } = await playTwoTurns(sqliteHost.request);
  await sqliteHost.stop();
  const save = new DatabaseSync(join(sqliteDir, `${gameId}.sqlite`));
  save.exec("DROP TABLE hosted_command_receipts; DROP TABLE turn_journal;");
  save.close();

  const store = await PostgresGameStore.open(url, { lock: true });
  t.after(() => store.close());
  assert.deepEqual(await importGames(store, sqliteDir), { imported: [gameId], skipped: [] });
  const workDir = tempDir(t);
  await checkoutGames(store, workDir);
  const { request } = await host(t, workDir, store);
  assert.equal((await request(path, 200)).turn, 2);
});
