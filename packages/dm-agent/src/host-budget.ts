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
    `);
    if (capUsd !== undefined) db.prepare("INSERT OR IGNORE INTO spend (id, cap_usd) VALUES (1, ?)").run(capUsd);
    const saved = db.prepare("SELECT cap_usd FROM spend WHERE id = 1").get()?.cap_usd;
    if (typeof saved !== "number" || (capUsd !== undefined && capUsd !== saved)) {
      throw new Error("--cap-usd no coincide con el límite registrado para este directorio de partidas.");
    }
    const reserve = db.prepare(`
      UPDATE spend SET committed_usd = CASE WHEN committed_usd + ? < cap_usd THEN committed_usd + ? ELSE committed_usd END,
        exhausted = committed_usd + ? >= cap_usd WHERE id = 1 AND exhausted = 0 RETURNING exhausted
    `);
    const update = db.prepare("UPDATE spend SET committed_usd = committed_usd + ? WHERE id = 1");
    const status = db.prepare("SELECT exhausted FROM spend WHERE id = 1");
    const exhausted = () => status.get()?.exhausted !== 0;
    const budget = new EvalBudget(saved, {
      exhausted,
      reserve: (amount) => reserve.get(amount, amount, amount)?.exhausted === 0,
      settle: (delta) => { update.run(delta); },
    });
    return { budget, exhausted, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
