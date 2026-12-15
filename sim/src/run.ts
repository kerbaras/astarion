import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultGeminiModel, gemini } from "@astarion/dm-agent/providers";
import { createSessionUsage, pricing, runSession, sessionUsd } from "./session.js";
import type { SessionResult } from "./session.js";

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: "string", default: "1" }, "out-dir": { type: "string", default: "/tmp/astarion-sim" },
      seed: { type: "string", default: "42" },
    },
  });
  const runs = Number(values.runs);
  const seed = Number(values.seed);
  const jobs = Number(process.env.ASTARION_SIM_JOBS ?? "1");
  if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed) || !Number.isSafeInteger(seed + runs - 1)) {
    throw new Error("Uso: pnpm sim --runs <entero positivo> --out-dir <directorio> [--seed <entero>]");
  }
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 4) throw new Error("ASTARION_SIM_JOBS debe estar entre 1 y 4");
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Falta GEMINI_API_KEY");
  const outDir = values["out-dir"];
  if (existsSync(outDir) && readdirSync(outDir).some((name) => name === "report.json" || name.endsWith(".sqlite"))) {
    throw new Error(`El directorio ya contiene sesiones: ${outDir}. Elegí otro --out-dir para conservar los logs.`);
  }
  mkdirSync(outDir, { recursive: true });
  const model = gemini(key, defaultGeminiModel);
  const sessions: SessionResult[] = [];
  const errors: { file: string; seed: number; error: string; usage: SessionResult["usage"]; usd: SessionResult["usd"] }[] = [];
  console.log(`${runs} sesión(es) con ${defaultGeminiModel}; salida: ${outDir}`);
  console.log(`USD/1M: entrada $${pricing.input}, lectura de caché $${pricing.cached}, salida $${pricing.output}.`);
  let next = 0;
  let total = 0;
  async function runOne(i: number) {
    const name = `session-${String(i + 1).padStart(3, "0")}`;
    const file = `${name}.sqlite`;
    const usage = createSessionUsage();
    console.log(`${file}: iniciando (seed=${seed + i})`);
    try {
      const { transcript, ...session } = await runSession(join(outDir, file), seed + i, model, model, undefined, usage);
      writeFileSync(join(outDir, `${name}.transcript.json`), JSON.stringify(transcript, null, 2) + "\n");
      sessions.push(session);
      console.log(`${file}: ${session.outcome}; ${session.combatTurns} turnos de combate; HP reina=${session.queenHp}; `
        + `caídos=${session.heroesDowned.join(",") || "ninguno"}; ${session.events} eventos; `
        + `canon=${session.verification.contradictions.length} contradicciones, ${session.verification.incomplete.length} incompletos; `
        + `replay=${session.replayError ? "ERROR" : "OK"}; estimado DM $${session.usd.dm.toFixed(6)} + jugadores $${session.usd.players.toFixed(6)}`);
      if (session.replayError) console.error(session.replayError);
      for (const message of [...session.verification.contradictions, ...session.verification.incomplete]) console.error(message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ file, seed: seed + i, error: message, usage, usd: sessionUsd(usage) });
      console.error(`${file}: ${message}`);
    }
    sessions.sort((a, b) => a.seed - b.seed);
    errors.sort((a, b) => a.seed - b.seed);
    const usd = sessionUsd(usage);
    total += usd.dm + usd.players;
    writeFileSync(join(outDir, "report.json"), JSON.stringify({
      model: defaultGeminiModel, pricing, estimatedUsd: total, sessions, errors,
      combatExcerpt: sessions.find((session) => session.combatExcerpt)?.combatExcerpt ?? null,
    }, null, 2) + "\n");
  }
  await Promise.all(Array.from({ length: Math.min(jobs, runs) }, async () => {
    while (next < runs && total < 100) await runOne(next++);
  }));
  if (next < runs) throw new Error("Se alcanzó el tope de USD 100 para las sesiones simuladas");
  if (errors.length || sessions.some(({ verification, replayError }) =>
    replayError || verification.contradictions.length || verification.incomplete.length)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
