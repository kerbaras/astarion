import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { propose, replay, startRun } from "./index.js";
import type { RunSelection } from "./index.js";
import { commandSchema } from "./events.js";
import type { CanonEvent, Command, EventContext } from "./events.js";
import { reducerFor } from "./replay.js";
import type { Ruleset } from "./ruleset.js";

export type CommandIdentity = {
  id: string;
  expectedSeq?: number;
  step?: { turn: number; id: string };
  /**
   * Unfinished earlier attempts of this step in the same turn, and the last of their events this one has repeated:
   * a command matching one they committed later, in order, returns that event instead of applying again.
   */
  resumes?: { steps: readonly string[]; after: number };
};

function orderedJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : item);
}

export class SqliteCanonLog {
  readonly #db: DatabaseSync;
  readonly #ownsDb: boolean;
  readonly #ruleset?: Ruleset;

  /** Pass an open connection to commit canon writes in the same transactions as the caller's own tables. */
  constructor(path: string | DatabaseSync, ruleset?: Ruleset, { readOnly = false } = {}) {
    this.#ruleset = ruleset;
    this.#ownsDb = typeof path === "string";
    this.#db = typeof path === "string" ? new DatabaseSync(path, { readOnly }) : path;
    if (readOnly) return;
    try {
      this.#db.exec(`
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS canon_events (
          seq INTEGER PRIMARY KEY CHECK (seq > 0),
          event_json TEXT NOT NULL CHECK (json_valid(event_json))
        ) STRICT;
        CREATE TRIGGER IF NOT EXISTS canon_only_next
          BEFORE INSERT ON canon_events
          WHEN NEW.seq != (SELECT COALESCE(MAX(seq), 0) + 1 FROM canon_events)
          BEGIN SELECT RAISE(ABORT, 'Canon only appends the next sequence'); END;
        CREATE TRIGGER IF NOT EXISTS canon_no_update
          BEFORE UPDATE ON canon_events BEGIN SELECT RAISE(ABORT, 'Canon is append-only'); END;
        CREATE TRIGGER IF NOT EXISTS canon_no_delete
          BEFORE DELETE ON canon_events BEGIN SELECT RAISE(ABORT, 'Canon is append-only'); END;
        CREATE TABLE IF NOT EXISTS command_receipts (
          session_id TEXT NOT NULL,
          command_id TEXT NOT NULL CHECK (length(command_id) > 0),
          input_digest TEXT NOT NULL,
          event_seq INTEGER NOT NULL UNIQUE REFERENCES canon_events(seq),
          turn INTEGER CHECK (turn > 0),
          step_id TEXT,
          CHECK ((turn IS NULL) = (step_id IS NULL)),
          PRIMARY KEY (session_id, command_id)
        ) STRICT;
      `);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  read(): CanonEvent[] {
    const rows = this.#db.prepare("SELECT seq, event_json FROM canon_events ORDER BY seq").all();
    if (!rows.length) return [];
    const header: unknown = JSON.parse(String(rows[0].event_json));
    const reducer = reducerFor(header);
    return rows.map(({ seq, event_json }, index) => {
      const event = reducer.parse(index === 0 ? header : JSON.parse(String(event_json)));
      if (event.seq !== seq) throw new Error(`Canon event sequence does not match storage: ${seq}`);
      return event;
    });
  }

  project(ruleset: Ruleset | undefined = this.#ruleset) {
    return replay(this.read(), ruleset);
  }

  initialize(campaign: unknown, seed: number, context: EventContext, selection?: RunSelection): CanonEvent[] {
    return this.#transaction(() => this.#append((log) => {
      if (log.length) throw new Error("Canon log is already initialized");
      return startRun(campaign, seed, context, selection);
    }));
  }

  record(command: Command, context: EventContext, ruleset?: Ruleset, identity?: CommandIdentity): CanonEvent {
    return this.transaction((record) => record(command, context, ruleset, identity));
  }

  committedCommand(sessionId: string, id: string): CanonEvent | undefined {
    const receipt = this.#db.prepare("SELECT event_seq FROM command_receipts WHERE session_id = ? AND command_id = ?")
      .get(sessionId, id);
    return receipt && this.read().find(({ seq }) => seq === receipt.event_seq);
  }

  /** Use the provided recorder for synchronous writes that must commit together. */
  transaction<T>(operation: (record: SqliteCanonLog["record"]) => T): T {
    return this.#transaction(() => operation((command, context, ruleset = this.#ruleset, identity) =>
      this.#record(command, context, ruleset, identity)));
  }

  #record(command: Command, context: EventContext, ruleset?: Ruleset, identity?: CommandIdentity): CanonEvent {
    if (!identity) return this.#append((log) => [propose(log, command, context, ruleset)])[0];
    const input = commandSchema.parse(command);
    const digest = (step = identity.step) => createHash("sha256").update(orderedJson({
      command: input, actor: context.actor, step,
    })).digest("hex");
    const committed = (seq: unknown) => {
      const event = this.read().find((event) => event.seq === seq);
      if (!event) throw new Error(`Missing canon event for command ${identity.id}`);
      return event;
    };
    const prior = this.#db.prepare(`
      SELECT input_digest, event_seq FROM command_receipts
      WHERE session_id = ? AND command_id = ?
    `).get(context.sessionId, identity.id);
    if (prior) {
      if (prior.input_digest !== digest()) throw new Error(`Command ID collision: ${identity.id}`);
      return committed(prior.event_seq);
    }
    if (identity.step && identity.resumes?.steps.length) {
      const { turn } = identity.step;
      const { steps, after } = identity.resumes;
      const repeated = this.#db.prepare(`
        SELECT step_id, input_digest, event_seq FROM command_receipts
        WHERE session_id = ? AND turn = ? AND event_seq > ? AND step_id IN (${steps.map(() => "?").join(", ")})
        ORDER BY event_seq
      `).all(context.sessionId, turn, after, ...steps)
        .find((receipt) => receipt.input_digest === digest({ turn, id: String(receipt.step_id) }));
      if (repeated) return committed(repeated.event_seq);
    }
    const [event] = this.#append((log) => {
      if (identity.expectedSeq !== undefined && (log.at(-1)?.seq ?? 0) !== identity.expectedSeq) {
        throw new Error(`Canon head changed before command ${identity.id}`);
      }
      return [propose(log, input, context, ruleset)];
    });
    this.#db.prepare(`
      INSERT INTO command_receipts (session_id, command_id, input_digest, event_seq, turn, step_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(context.sessionId, identity.id, digest(), event.seq, identity.step?.turn ?? null, identity.step?.id ?? null);
    return event;
  }

  #transaction<T>(operation: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #append(plan: (log: readonly CanonEvent[]) => CanonEvent[]): CanonEvent[] {
    const events = plan(this.read());
    const insert = this.#db.prepare("INSERT INTO canon_events (seq, event_json) VALUES (?, ?)");
    for (const event of events) insert.run(event.seq, JSON.stringify(event));
    return events;
  }

  close(): void {
    if (this.#ownsDb) this.#db.close();
  }
}
