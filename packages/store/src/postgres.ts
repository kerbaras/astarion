import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";
import { canonEvents, commandReceipts, games, hostedCommandReceipts, seatRevisions, turnJournals } from "./schema.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const hostLockKey = "hashtext('astarion-host')";
const retryMs = [250, 1_000, 5_000];

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Keys = Map<string, Map<string, SQLInputValue[]>>;

/** Ships every row a SQLite connection commits to Postgres; `flushed()` settles once what was written so far is durable. */
export type Mirror = { flushed(): Promise<void>; close(): Promise<void> };

type GameRows = {
  checkpoint?: string;
  events: (typeof canonEvents.$inferInsert)[];
  receipts: (typeof commandReceipts.$inferInsert)[];
  journals: (typeof turnJournals.$inferInsert)[];
  hostedReceipts: (typeof hostedCommandReceipts.$inferInsert)[];
};

const gameCapture = `
  CREATE TEMP TRIGGER astarion_mirror_checkpoint_insert AFTER INSERT ON main.hosted_game
    BEGIN SELECT astarion_mirror('hosted_game'); END;
  CREATE TEMP TRIGGER astarion_mirror_checkpoint_update AFTER UPDATE ON main.hosted_game
    BEGIN SELECT astarion_mirror('hosted_game'); END;
  CREATE TEMP TRIGGER astarion_mirror_canon AFTER INSERT ON main.canon_events
    BEGIN SELECT astarion_mirror('canon_events', NEW.seq); END;
  CREATE TEMP TRIGGER astarion_mirror_command_receipt AFTER INSERT ON main.command_receipts
    BEGIN SELECT astarion_mirror('command_receipts', NEW.event_seq); END;
  CREATE TEMP TRIGGER astarion_mirror_journal_insert AFTER INSERT ON main.turn_journal
    BEGIN SELECT astarion_mirror('turn_journal', NEW.turn); END;
  CREATE TEMP TRIGGER astarion_mirror_journal_update AFTER UPDATE ON main.turn_journal
    BEGIN SELECT astarion_mirror('turn_journal', NEW.turn); END;
  CREATE TEMP TRIGGER astarion_mirror_hosted_receipt_insert AFTER INSERT ON main.hosted_command_receipts
    BEGIN SELECT astarion_mirror('hosted_command_receipts', NEW.player_id, NEW.command_id); END;
  CREATE TEMP TRIGGER astarion_mirror_hosted_receipt_update AFTER UPDATE ON main.hosted_command_receipts
    BEGIN SELECT astarion_mirror('hosted_command_receipts', NEW.player_id, NEW.command_id); END;
  CREATE TEMP TRIGGER astarion_mirror_no_checkpoint_delete BEFORE DELETE ON main.hosted_game
    BEGIN SELECT RAISE(ABORT, 'Mirrored rows are never deleted'); END;
  CREATE TEMP TRIGGER astarion_mirror_no_journal_delete BEFORE DELETE ON main.turn_journal
    BEGIN SELECT RAISE(ABORT, 'Mirrored rows are never deleted'); END;
  CREATE TEMP TRIGGER astarion_mirror_no_hosted_receipt_delete BEFORE DELETE ON main.hosted_command_receipts
    BEGIN SELECT RAISE(ABORT, 'Mirrored rows are never deleted'); END;
`;

const seatCapture = `
  CREATE TEMP TRIGGER astarion_mirror_seat_insert AFTER INSERT ON main.seat_revisions
    BEGIN SELECT astarion_mirror('seat_revisions', NEW.game_id, NEW.player_id); END;
  CREATE TEMP TRIGGER astarion_mirror_seat_update AFTER UPDATE ON main.seat_revisions
    BEGIN SELECT astarion_mirror('seat_revisions', NEW.game_id, NEW.player_id); END;
  CREATE TEMP TRIGGER astarion_mirror_no_seat_delete BEFORE DELETE ON main.seat_revisions
    BEGIN SELECT RAISE(ABORT, 'Mirrored rows are never deleted'); END;
`;

function allGameKeys(db: DatabaseSync): Keys {
  // Saves from before turn journals and hosted receipts existed lack those tables.
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name));
  const keyed = (query: string, key: (row: Record<string, unknown>) => SQLInputValue[]) =>
    new Map(db.prepare(query).all().map((row) => {
      const values = key(row);
      return [values.join("\0"), values] as const;
    }));
  const queries: [string, string, (row: Record<string, unknown>) => SQLInputValue[]][] = [
    ["hosted_game", "SELECT 1 AS id FROM hosted_game", () => []],
    ["canon_events", "SELECT seq FROM canon_events", ({ seq }) => [Number(seq)]],
    ["command_receipts", "SELECT event_seq FROM command_receipts", ({ event_seq }) => [Number(event_seq)]],
    ["turn_journal", "SELECT turn FROM turn_journal", ({ turn }) => [Number(turn)]],
    ["hosted_command_receipts", "SELECT player_id, command_id FROM hosted_command_receipts",
      ({ player_id, command_id }) => [String(player_id), String(command_id)]],
  ];
  return new Map(queries.filter(([table]) => tables.has(table)).map(([table, query, key]) => [table, keyed(query, key)]));
}

function readGameRows(gameId: string, db: DatabaseSync, keys: Keys): GameRows {
  const rows = <T>(table: string, query: string, map: (row: Record<string, unknown>) => T, order: (key: SQLInputValue[]) => number = () => 0) => {
    const wanted = [...keys.get(table)?.values() ?? []];
    if (!wanted.length) return [];
    const statement = db.prepare(query);
    return wanted.sort((a, b) => order(a) - order(b))
      .flatMap((key) => {
        const row = statement.get(...key);
        return row ? [map(row)] : [];
      });
  };
  const bySeq = ([seq]: SQLInputValue[]) => Number(seq);
  return {
    checkpoint: keys.has("hosted_game") && keys.get("hosted_game")!.size
      ? db.prepare("SELECT checkpoint FROM hosted_game WHERE id = 1").get()?.checkpoint as string | undefined
      : undefined,
    events: rows("canon_events", "SELECT seq, event_json FROM canon_events WHERE seq = ?",
      ({ seq, event_json }) => ({ gameId, seq: Number(seq), event: String(event_json) }), bySeq),
    receipts: rows("command_receipts",
      "SELECT session_id, command_id, input_digest, event_seq, turn, step_id FROM command_receipts WHERE event_seq = ?",
      (row) => ({
        gameId, sessionId: String(row.session_id), commandId: String(row.command_id), inputDigest: String(row.input_digest),
        eventSeq: Number(row.event_seq), turn: row.turn === null ? null : Number(row.turn),
        stepId: row.step_id === null ? null : String(row.step_id),
      }), bySeq),
    journals: rows("turn_journal", "SELECT turn, stage, journal FROM turn_journal WHERE turn = ?",
      ({ turn, stage, journal }) => ({ gameId, turn: Number(turn), stage: stage as GameRows["journals"][number]["stage"], journal: String(journal) }),
      bySeq),
    hostedReceipts: rows("hosted_command_receipts",
      "SELECT player_id, command_id, turn, input_digest FROM hosted_command_receipts WHERE player_id = ? AND command_id = ?",
      (row) => ({
        gameId, playerId: String(row.player_id), commandId: String(row.command_id), turn: Number(row.turn),
        inputDigest: String(row.input_digest),
      })),
  };
}

async function writeGameRows(tx: Transaction, gameId: string, rows: GameRows) {
  if (rows.checkpoint !== undefined) {
    await tx.insert(games).values({ id: gameId, checkpoint: rows.checkpoint })
      .onConflictDoUpdate({ target: games.id, set: { checkpoint: rows.checkpoint, updatedAt: sql`now()` } });
  }
  if (rows.events.length) {
    // A retry after a commit whose acknowledgement was lost skips what that commit already appended.
    const [{ stored }] = await tx.select({ stored: sql<number>`coalesce(max(${canonEvents.seq}), 0)` })
      .from(canonEvents).where(eq(canonEvents.gameId, gameId));
    // One statement per event: the append-only trigger checks each sequence against the rows before it.
    for (const event of rows.events) if (event.seq > stored) await tx.insert(canonEvents).values(event);
  }
  if (rows.receipts.length) await tx.insert(commandReceipts).values(rows.receipts).onConflictDoNothing();
  if (rows.journals.length) {
    await tx.insert(turnJournals).values(rows.journals).onConflictDoUpdate({
      target: [turnJournals.gameId, turnJournals.turn],
      set: { stage: sql`excluded.stage`, journal: sql`excluded.journal_json` },
    });
  }
  if (rows.hostedReceipts.length) {
    await tx.insert(hostedCommandReceipts).values(rows.hostedReceipts).onConflictDoUpdate({
      target: [hostedCommandReceipts.gameId, hostedCommandReceipts.playerId, hostedCommandReceipts.commandId],
      set: { turn: sql`excluded.turn`, inputDigest: sql`excluded.input_digest` },
    });
  }
}

class SqliteMirror implements Mirror {
  #dirty: Keys = new Map();
  #written = 0;
  #durable = 0;
  #scheduled = false;
  #flushing = false;
  #failures = 0;
  #retry?: NodeJS.Timeout;
  #lastError?: unknown;
  #closed = false;
  #waiters: { target: number; resolve: () => void; reject: (error: unknown) => void }[] = [];

  constructor(
    db: DatabaseSync,
    capture: string,
    private readonly read: (keys: Keys) => (tx: Transaction) => Promise<void>,
    private readonly write: (rows: (tx: Transaction) => Promise<void>) => Promise<void>,
    private readonly detach: (mirror: SqliteMirror) => void,
    private readonly onError: (error: unknown) => void,
    initial?: Keys,
  ) {
    db.function("astarion_mirror", { varargs: true, deterministic: false }, (table, ...key) => {
      if (this.#closed) throw new Error("This game is no longer saved to Postgres.");
      this.#mark(String(table), key as SQLInputValue[]);
      return null;
    });
    db.exec(capture);
    for (const [table, keys] of initial ?? []) for (const key of keys.values()) this.#mark(table, key);
  }

  #mark(table: string, key: SQLInputValue[]) {
    let keys = this.#dirty.get(table);
    if (!keys) this.#dirty.set(table, keys = new Map());
    keys.set(key.join("\0"), key);
    this.#written++;
    this.#kick();
  }

  #kick() {
    if (this.#scheduled || this.#flushing || this.#retry) return;
    this.#scheduled = true;
    // Never read mid-transaction: the trigger fires inside it, the flush runs after it commits.
    setImmediate(() => {
      this.#scheduled = false;
      void this.#flush();
    });
  }

  async #flush() {
    if (this.#flushing) return;
    const target = this.#written;
    const dirty = this.#dirty;
    this.#dirty = new Map();
    this.#flushing = true;
    try {
      await this.write(this.read(dirty));
      this.#durable = target;
      this.#failures = 0;
      this.#lastError = undefined;
      this.#waiters = this.#waiters.filter((waiter) => waiter.target > target || (waiter.resolve(), false));
    } catch (error) {
      for (const [table, keys] of dirty) for (const [id, key] of keys) {
        if (!this.#dirty.get(table)?.has(id)) {
          if (!this.#dirty.has(table)) this.#dirty.set(table, new Map());
          this.#dirty.get(table)!.set(id, key);
        }
      }
      this.#lastError = error;
      const waiters = this.#waiters;
      this.#waiters = [];
      for (const waiter of waiters) waiter.reject(error);
      if (!this.#closed) {
        this.#retry = setTimeout(() => {
          this.#retry = undefined;
          void this.#flush();
        }, retryMs[Math.min(this.#failures++, retryMs.length - 1)]);
      }
      try { this.onError(error); }
      catch { /* A failing report must not stop the retry. */ }
    } finally {
      this.#flushing = false;
      if (this.#dirty.size && !this.#retry) this.#kick();
    }
  }

  flushed() {
    if (this.#durable >= this.#written) return Promise.resolve();
    if (this.#retry) return Promise.reject(this.#lastError);
    return new Promise<void>((resolve, reject) => {
      this.#waiters.push({ target: this.#written, resolve, reject });
      this.#kick();
    });
  }

  /** Settles once every write is durable, retrying on the flush schedule before giving up. */
  async close() {
    try {
      for (let attempt = 0; ; attempt++) {
        clearTimeout(this.#retry);
        this.#retry = undefined;
        try {
          await this.flushed();
          return;
        } catch (error) {
          if (attempt === retryMs.length) throw error;
          await delay(retryMs[attempt]);
        }
      }
    } finally {
      this.#closed = true;
      clearTimeout(this.#retry);
      this.detach(this);
    }
  }
}

export type StoreOptions = {
  /** Take the single-host lock; a second host on the same database fails to start. */
  lock?: boolean;
  /** How long to keep retrying a held lock, so a rolling deploy's new host waits for the old one to let go. */
  lockWaitMs?: number;
  /** A flush failed; the mirror retries on its own and requests answer 503 until it succeeds. */
  onFlushError?: (error: unknown) => void;
  /** The connection holding the host lock dropped; another host may now take over, so stop serving. */
  onLockLost?: (error: unknown) => void;
};

/** Hosted games in Postgres: the system of record behind the SQLite working copies the game runtime reads and writes. */
export class PostgresGameStore {
  readonly #pool: pg.Pool;
  readonly #db: Database;
  readonly #lock?: pg.PoolClient;
  readonly #mirrors = new Set<SqliteMirror>();
  readonly #onFlushError: (error: unknown) => void;

  private constructor(pool: pg.Pool, lock: pg.PoolClient | undefined, options: StoreOptions) {
    this.#pool = pool;
    this.#db = drizzle(pool, { schema });
    this.#lock = lock;
    this.#onFlushError = options.onFlushError ?? (() => {});
  }

  static async open(connectionString: string, options: StoreOptions = {}) {
    const pool = new pg.Pool({ connectionString, max: 4 });
    pool.on("error", () => {});
    let lock: pg.PoolClient | undefined;
    try {
      await migrate(drizzle(pool), { migrationsFolder });
      if (options.lock) {
        lock = await pool.connect();
        const deadline = Date.now() + (options.lockWaitMs ?? 0);
        for (;;) {
          const { rows: [{ locked }] } = await lock.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(${hostLockKey}) AS locked`);
          if (locked) break;
          if (Date.now() >= deadline) throw new Error("Another Astarion host is already serving this database.");
          await delay(Math.min(500, Math.max(0, deadline - Date.now())));
        }
        lock.on("error", (error) => options.onLockLost?.(error));
      }
      return new PostgresGameStore(pool, lock, options);
    } catch (error) {
      lock?.release(true);
      await pool.end();
      throw error;
    }
  }

  async gameIds() {
    const rows = await this.#db.select({ id: games.id }).from(games).orderBy(asc(games.createdAt), asc(games.id));
    return rows.map(({ id }) => id);
  }

  async hasGame(gameId: string) {
    return (await this.#db.select({ id: games.id }).from(games).where(eq(games.id, gameId))).length > 0;
  }

  /** Writes a game's rows into an empty SQLite file whose hosted and canon tables already exist. */
  async restoreGame(gameId: string, db: DatabaseSync) {
    const rows = await this.#db.transaction(async (tx) => ({
      game: (await tx.select().from(games).where(eq(games.id, gameId)))[0],
      events: await tx.select().from(canonEvents).where(eq(canonEvents.gameId, gameId)).orderBy(asc(canonEvents.seq)),
      receipts: await tx.select().from(commandReceipts).where(eq(commandReceipts.gameId, gameId))
        .orderBy(asc(commandReceipts.eventSeq)),
      journals: await tx.select().from(turnJournals).where(eq(turnJournals.gameId, gameId)).orderBy(asc(turnJournals.turn)),
      hostedReceipts: await tx.select().from(hostedCommandReceipts).where(eq(hostedCommandReceipts.gameId, gameId)),
    }), { isolationLevel: "repeatable read", accessMode: "read only" });
    if (!rows.game) throw new Error(`No game ${gameId} in Postgres.`);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO hosted_game (id, checkpoint) VALUES (1, ?)").run(rows.game.checkpoint);
      const event = db.prepare("INSERT INTO canon_events (seq, event_json) VALUES (?, ?)");
      for (const { seq, event: json } of rows.events) event.run(seq, json);
      const receipt = db.prepare(`INSERT INTO command_receipts (session_id, command_id, input_digest, event_seq, turn, step_id)
        VALUES (?, ?, ?, ?, ?, ?)`);
      for (const row of rows.receipts) receipt.run(row.sessionId, row.commandId, row.inputDigest, row.eventSeq, row.turn, row.stepId);
      const journal = db.prepare("INSERT INTO turn_journal (turn, stage, journal) VALUES (?, ?, ?)");
      for (const row of rows.journals) journal.run(row.turn, row.stage, row.journal);
      const hosted = db.prepare("INSERT INTO hosted_command_receipts (player_id, command_id, turn, input_digest) VALUES (?, ?, ?, ?)");
      for (const row of rows.hostedReceipts) hosted.run(row.playerId, row.commandId, row.turn, row.inputDigest);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Copies a whole SQLite game into Postgres in one transaction; the game must not exist there yet. */
  async importGame(gameId: string, db: DatabaseSync) {
    // One read transaction, so a host still writing the file cannot split what is copied.
    db.exec("BEGIN");
    let rows: GameRows;
    try { rows = readGameRows(gameId, db, allGameKeys(db)); }
    finally { db.exec("COMMIT"); }
    if (rows.checkpoint === undefined) throw new Error(`${gameId} has no hosted checkpoint.`);
    await this.#db.transaction(async (tx) => {
      await tx.insert(games).values({ id: gameId, checkpoint: rows.checkpoint! });
      await writeGameRows(tx, gameId, { ...rows, checkpoint: undefined });
    });
  }

  async seatRevisions(): Promise<{ gameId: string; playerId: string; revision: number }[]> {
    return this.#db.select().from(seatRevisions);
  }

  async importSeatRevisions(db: DatabaseSync) {
    const rows = db.prepare("SELECT game_id, player_id, revision FROM seat_revisions").all()
      .map((row) => ({ gameId: String(row.game_id), playerId: String(row.player_id), revision: Number(row.revision) }));
    if (!rows.length) return;
    await this.#db.insert(seatRevisions).values(rows).onConflictDoUpdate({
      target: [seatRevisions.gameId, seatRevisions.playerId],
      set: { revision: sql`greatest(${seatRevisions.revision}, excluded.revision)` },
    });
  }

  /** Starts shipping a hosted game's writes; a game created on this connection ships everything it already wrote. */
  mirrorGame(gameId: string, db: DatabaseSync, { created = false } = {}): Mirror {
    return this.#mirror(db, gameCapture, (keys) => {
      const rows = readGameRows(gameId, db, keys);
      return (tx) => writeGameRows(tx, gameId, rows);
    }, created ? allGameKeys(db) : undefined);
  }

  mirrorSeatRevisions(db: DatabaseSync): Mirror {
    return this.#mirror(db, seatCapture, (keys) => {
      const read = db.prepare("SELECT revision FROM seat_revisions WHERE game_id = ? AND player_id = ?");
      const rows = [...keys.get("seat_revisions")?.values() ?? []].flatMap(([gameId, playerId]) => {
        const row = read.get(gameId, playerId);
        return row ? [{ gameId: String(gameId), playerId: String(playerId), revision: Number(row.revision) }] : [];
      });
      return async (tx) => {
        if (rows.length) {
          await tx.insert(seatRevisions).values(rows).onConflictDoUpdate({
            target: [seatRevisions.gameId, seatRevisions.playerId], set: { revision: sql`excluded.revision` },
          });
        }
      };
    });
  }

  #mirror(db: DatabaseSync, capture: string, read: (keys: Keys) => (tx: Transaction) => Promise<void>, initial?: Keys) {
    const mirror = new SqliteMirror(db, capture, read, (rows) => this.#db.transaction(rows),
      (done) => this.#mirrors.delete(done), this.#onFlushError, initial);
    this.#mirrors.add(mirror);
    return mirror;
  }

  /** Settles once every write committed so far, in every game, is in Postgres. */
  async flushed() {
    await Promise.all([...this.#mirrors].map((mirror) => mirror.flushed()));
  }

  async close() {
    const results = await Promise.allSettled([...this.#mirrors].map((mirror) => mirror.close()));
    try {
      if (this.#lock) {
        await this.#lock.query(`SELECT pg_advisory_unlock(${hostLockKey})`).catch(() => {});
        this.#lock.release();
      }
    } finally {
      await this.#pool.end();
    }
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}
