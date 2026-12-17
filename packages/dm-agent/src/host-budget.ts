import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EvalBudget } from "./request-budget.js";

export const spendCapNotice = "Se alcanzó el límite de gasto del director. La mesa está en pausa.";

const spendFile = ".model-spend.sqlite";

export function hasHostBudget(dataDir: string) {
  return existsSync(join(dataDir, spendFile));
}

export function openHostBudget(dataDir: string, capUsd?: number) {
  const path = join(dataDir, spendFile);
  if (capUsd === undefined && !hasHostBudget(dataDir)) return;
  if (capUsd !== undefined && (!Number.isFinite(capUsd) || capUsd <= 0)) throw new Error("--cap-usd debe ser positivo.");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS spend (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        cap_usd REAL NOT NULL CHECK (cap_usd > 0),
        committed_usd REAL NOT NULL DEFAULT 0,
        exhausted INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS spend_by_role (
        role TEXT PRIMARY KEY,
        committed_usd REAL NOT NULL
      ) STRICT;
    `);
    if (capUsd !== undefined) db.prepare("INSERT OR IGNORE INTO spend (id, cap_usd) VALUES (1, ?)").run(capUsd);
    const saved = db.prepare("SELECT cap_usd FROM spend WHERE id = 1").get()?.cap_usd;
    if (typeof saved !== "number" || (capUsd !== undefined && capUsd !== saved)) {
      throw new Error("--cap-usd no coincide con el límite registrado para este directorio de partidas.");
    }
    const reserve = db.prepare(`
      UPDATE spend SET committed_usd = committed_usd + ?
        WHERE id = 1 AND exhausted = 0 AND committed_usd + ? < cap_usd RETURNING id
    `);
    const markExhausted = db.prepare("UPDATE spend SET exhausted = 1 WHERE id = 1");
    const update = db.prepare("UPDATE spend SET committed_usd = committed_usd + ?, exhausted = exhausted OR committed_usd + ? >= cap_usd WHERE id = 1");
    const updateRole = db.prepare(`
      INSERT INTO spend_by_role (role, committed_usd) VALUES (?, ?)
        ON CONFLICT (role) DO UPDATE SET committed_usd = committed_usd + excluded.committed_usd
    `);
    const atomic = <T>(work: () => T): T => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    const status = db.prepare("SELECT exhausted FROM spend WHERE id = 1");
    const exhausted = () => status.get()?.exhausted !== 0;
    const budget = new EvalBudget(saved, {
      exhausted,
      reserve: (amount, role, inFlight) => atomic(() => {
        const reserved = Boolean(reserve.get(amount, amount));
        if (reserved) updateRole.run(role, amount);
        else if (!inFlight) markExhausted.run();
        return reserved;
      }),
      settle: (delta, role) => atomic(() => {
        update.run(delta, delta);
        updateRole.run(role, delta);
      }),
    });
    return { budget, exhausted, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
