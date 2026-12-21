import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import pg from "pg";
import { PostgresGameStore } from "../src/postgres.js";

const admin = process.env.ASTARION_TEST_DATABASE_URL;
const skip = !admin && "set ASTARION_TEST_DATABASE_URL to a Postgres server this test may create databases on";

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

async function database() {
  const name = `astarion_test_${randomBytes(6).toString("hex")}`;
  await adminQuery(`CREATE DATABASE ${name}`);
  created.push(name);
  const url = new URL(admin!);
  url.pathname = `/${name}`;
  return url.href;
}

test("canon in Postgres only appends the next sequence and never changes", { skip }, async (t) => {
  const url = await database();
  const store = await PostgresGameStore.open(url);
  await store.close();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(() => client.end());
  const gameId = `game_${"a".repeat(32)}`;
  await client.query("INSERT INTO games (id, checkpoint_json) VALUES ($1, '{}')", [gameId]);
  await client.query(`INSERT INTO canon_events (game_id, seq, event_json) VALUES ($1, 1, '{"type":"a"}'), ($1, 2, '{"type":"b"}')`,
    [gameId]);
  await client.query(`INSERT INTO command_receipts (game_id, session_id, command_id, input_digest, event_seq)
    VALUES ($1, 's', 'c', 'd', 2)`, [gameId]);
  await assert.rejects(client.query(`INSERT INTO canon_events (game_id, seq, event_json) VALUES ($1, 4, '{}')`, [gameId]),
    /Canon only appends the next sequence/);
  await assert.rejects(client.query(`INSERT INTO canon_events (game_id, seq, event_json) VALUES ($1, 3, 'not json')`, [gameId]),
    /invalid input syntax for type json/);
  await assert.rejects(client.query("UPDATE canon_events SET event_json = '{}' WHERE seq = 1"), /canon_events is append-only/);
  await assert.rejects(client.query("DELETE FROM canon_events WHERE seq = 2"), /canon_events is append-only/);
  await assert.rejects(client.query("TRUNCATE canon_events CASCADE"), /append-only/);
  await assert.rejects(client.query("UPDATE command_receipts SET input_digest = 'x'"), /command_receipts is append-only/);
  await assert.rejects(client.query("DELETE FROM command_receipts"), /command_receipts is append-only/);
  const { rows } = await client.query("SELECT seq, event_json FROM canon_events ORDER BY seq");
  assert.deepEqual(rows, [{ seq: 1, event_json: '{"type":"a"}' }, { seq: 2, event_json: '{"type":"b"}' }]);
});

test("a second host cannot take a database another host holds, and can once it lets go", { skip }, async () => {
  const url = await database();
  const first = await PostgresGameStore.open(url, { lock: true });
  await assert.rejects(PostgresGameStore.open(url, { lock: true }), /Another Astarion host is already serving this database/);
  const reader = await PostgresGameStore.open(url);
  assert.deepEqual(await reader.gameIds(), []);
  await reader.close();
  await first.close();
  const second = await PostgresGameStore.open(url, { lock: true });
  await second.close();
});

test("a host waiting for the lock takes over once the previous host lets go", { skip }, async () => {
  const url = await database();
  const previous = await PostgresGameStore.open(url, { lock: true });
  const started = Date.now();
  const next = PostgresGameStore.open(url, { lock: true, lockWaitMs: 10_000 });
  setTimeout(() => void previous.close(), 700);
  await (await next).close();
  assert.ok(Date.now() - started >= 700);
  const holder = await PostgresGameStore.open(url, { lock: true });
  await assert.rejects(PostgresGameStore.open(url, { lock: true, lockWaitMs: 600 }), /Another Astarion host is already serving/);
  await holder.close();
});
