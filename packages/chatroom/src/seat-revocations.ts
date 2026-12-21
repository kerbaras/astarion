import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** `mirror` keeps a durable copy of every revision; `close()` settles once the last one is copied. */
export function openSeatRevocations(dataDir: string, mirror?: (db: DatabaseSync) => { close(): Promise<void> }) {
  const path = join(dataDir, ".seat-revocations.sqlite");
  closeSync(openSync(path, "a", 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS seat_revisions (
        game_id TEXT NOT NULL,
        player_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0),
        PRIMARY KEY (game_id, player_id)
      ) STRICT;
    `);
    const read = db.prepare("SELECT revision FROM seat_revisions WHERE game_id = ? AND player_id = ?");
    const rotate = db.prepare(`
      INSERT INTO seat_revisions (game_id, player_id, revision) VALUES (?, ?, ?)
      ON CONFLICT (game_id, player_id) DO UPDATE SET revision = max(seat_revisions.revision + 1, excluded.revision)
    `);
    const copy = mirror?.(db);
    return {
      revision: (gameId: string, playerId: string) => Number(read.get(gameId, playerId)?.revision ?? 0),
      rotate: (gameId: string, playerId: string, revision: number) => { rotate.run(gameId, playerId, revision); },
      close: async () => {
        try { await copy?.close(); }
        finally { db.close(); }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export type SeatRevocations = Pick<ReturnType<typeof openSeatRevocations>, "revision" | "rotate">;
