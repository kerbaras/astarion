import { sql } from "drizzle-orm";
import { check, foreignKey, integer, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";

// JSON columns keep the exact text the game wrote, so a game read back from Postgres replays byte for byte.
const json = (name: string) => text(name).notNull();
const validJson = (column: string) => sql.raw(`(${column}::json IS NOT NULL)`);

export const games = pgTable("games", {
  id: text("id").primaryKey(),
  checkpoint: json("checkpoint_json"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, () => [
  check("games_id_format", sql`id ~ '^game_[a-f0-9]{32}$'`),
  check("games_checkpoint_json", validJson("checkpoint_json")),
]);

/** The append-only canon log; triggers in the migrations reject updates, deletes and gaps in `seq`. */
export const canonEvents = pgTable("canon_events", {
  gameId: text("game_id").notNull().references(() => games.id),
  seq: integer("seq").notNull(),
  event: json("event_json"),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.seq] }),
  check("canon_events_seq_positive", sql`seq > 0`),
  check("canon_events_event_json", validJson("event_json")),
]);

export const commandReceipts = pgTable("command_receipts", {
  gameId: text("game_id").notNull(),
  sessionId: text("session_id").notNull(),
  commandId: text("command_id").notNull(),
  inputDigest: text("input_digest").notNull(),
  eventSeq: integer("event_seq").notNull(),
  turn: integer("turn"),
  stepId: text("step_id"),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.sessionId, table.commandId] }),
  unique("command_receipts_event_seq").on(table.gameId, table.eventSeq),
  foreignKey({ columns: [table.gameId, table.eventSeq], foreignColumns: [canonEvents.gameId, canonEvents.seq] }),
  check("command_receipts_command_id", sql`length(command_id) > 0`),
  check("command_receipts_turn_positive", sql`turn > 0`),
  check("command_receipts_step", sql`(turn IS NULL) = (step_id IS NULL)`),
]);

export const turnJournals = pgTable("turn_journals", {
  gameId: text("game_id").notNull().references(() => games.id),
  turn: integer("turn").notNull(),
  stage: text("stage", { enum: ["collected", "planned", "committed", "narrated"] }).notNull(),
  journal: json("journal_json"),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.turn] }),
  check("turn_journals_turn_positive", sql`turn > 0`),
  check("turn_journals_stage", sql`stage IN ('collected', 'planned', 'committed', 'narrated')`),
  check("turn_journals_journal_json", validJson("journal_json")),
]);

export const hostedCommandReceipts = pgTable("hosted_command_receipts", {
  gameId: text("game_id").notNull(),
  playerId: text("player_id").notNull(),
  commandId: text("command_id").notNull(),
  turn: integer("turn").notNull(),
  inputDigest: text("input_digest").notNull(),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.playerId, table.commandId] }),
  foreignKey({ columns: [table.gameId, table.turn], foreignColumns: [turnJournals.gameId, turnJournals.turn] }),
]);

export const seatRevisions = pgTable("seat_revisions", {
  gameId: text("game_id").notNull().references(() => games.id),
  playerId: text("player_id").notNull(),
  revision: integer("revision").notNull(),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.playerId] }),
  check("seat_revisions_revision_positive", sql`revision > 0`),
]);
