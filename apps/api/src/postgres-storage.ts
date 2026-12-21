import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHostedGameTables } from "@astarion/chatroom/multiplayer";
import { openSeatRevocations } from "@astarion/chatroom/seat-revocations";
import type { PostgresGameStore } from "@astarion/store/postgres";

export const gameFile = /^(game_[a-f0-9]{32})\.sqlite$/;

/** Writes one game from Postgres into a new SQLite file, the format replay tools and the game runtime read. */
export async function exportGame(store: PostgresGameStore, gameId: string, path: string) {
  writeFileSync(path, "", { flag: "wx", mode: 0o600 });
  const db = new DatabaseSync(path);
  try {
    createHostedGameTables(db);
    await store.restoreGame(gameId, db);
  } finally {
    db.close();
  }
}

/** Rebuilds the host's SQLite working copies from Postgres; whatever was in `dir` before is discarded. */
export async function checkoutGames(store: PostgresGameStore, dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const gameId of await store.gameIds()) await exportGame(store, gameId, join(dir, `${gameId}.sqlite`));
  const seats = openSeatRevocations(dir);
  try {
    for (const { gameId, playerId, revision } of await store.seatRevisions()) seats.rotate(gameId, playerId, revision);
  } finally {
    await seats.close();
  }
}

/** Copies a SQLite data directory's games and seat revocations into Postgres, skipping games it already holds. */
export async function importGames(store: PostgresGameStore, dataDir: string) {
  const imported: string[] = [];
  const skipped: string[] = [];
  for (const file of readdirSync(dataDir, { withFileTypes: true })) {
    const gameId = file.isFile() ? gameFile.exec(file.name)?.[1] : undefined;
    if (!gameId) continue;
    if (await store.hasGame(gameId)) {
      skipped.push(gameId);
      continue;
    }
    const db = new DatabaseSync(join(dataDir, file.name), { readOnly: true });
    try {
      await store.importGame(gameId, db);
    } finally {
      db.close();
    }
    imported.push(gameId);
  }
  const seats = join(dataDir, ".seat-revocations.sqlite");
  if (readdirSync(dataDir).includes(".seat-revocations.sqlite")) {
    const db = new DatabaseSync(seats, { readOnly: true });
    try {
      await store.importSeatRevisions(db);
    } finally {
      db.close();
    }
  }
  return { imported, skipped };
}
