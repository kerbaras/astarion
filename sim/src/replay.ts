import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fingerprint, verifyReplay } from "./verification.js";
import type { SessionResult } from "./session.js";

try {
  const { values: { dir } } = parseArgs({ options: { dir: { type: "string" } } });
  if (!dir) throw new Error("Uso: pnpm sim:replay --dir <directorio>");
  const files = readdirSync(dir, { withFileTypes: true }).filter((file) => file.isFile() && file.name.endsWith(".sqlite"))
    .map((file) => file.name).sort();
  if (!files.length) throw new Error("No hay logs .sqlite para verificar");
  const reportPath = join(dir, "report.json");
  const sessions: SessionResult[] = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")).sessions : [];
  const recorded = new Map(sessions.map((session) => [session.file, session.replaySha256]));
  let mismatches = 0;
  for (const file of files) {
    try {
      const state = verifyReplay(join(dir, file));
      if (recorded.has(file) && fingerprint(state) !== recorded.get(file)) throw new Error("No coincide con la proyección original");
      console.log(`${file}: replay OK (${state.seq} eventos; ${state.ruleResults.length} resultados d20)`);
    } catch (error) {
      mismatches++;
      console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`Replay: ${files.length - mismatches}/${files.length} logs OK; ${mismatches} logs con reglas o canon no coincidentes.`);
  if (mismatches) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
