import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { replay } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { d20Canon, isSoloDefeated } from "./d20.js";
import { defaultGeminiModel, defaultOpenAiModel, gemini, openai } from "./providers.js";
import { serve } from "./serve.js";
import { startTextSession, textSnapshot } from "./text-session.js";

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      log: { type: "string" }, seed: { type: "string" }, provider: { type: "string" },
      model: { type: "string" }, trace: { type: "boolean" },
      port: { type: "string" }, "turn-timeout": { type: "string" }, dados: { type: "string" },
      "data-dir": { type: "string" },
    },
  });
  const [action = "play"] = positionals;
  if (!values.log || positionals.length > 1 || !["play", "replay", "serve"].includes(action)
    || (values["data-dir"] !== undefined && (action !== "serve" || !values["data-dir"]))
    || !["manual", "auto", undefined].includes(values.dados)) {
    throw new Error("Uso: pnpm dm [play|replay] --log <archivo.sqlite> [--provider gemini|openai] [--model nombre] [--seed n] [--dados manual|auto] [--trace]\n"
      + "     pnpm dm serve --log <archivo.jsonl> [--data-dir <directorio>] [--port 8787] [--turn-timeout 90] [--provider gemini|openai] [--model nombre] [--seed n] [--dados manual|auto]");
  }
  if (action === "replay") {
    const log = new SqliteCanonLog(values.log);
    try {
      console.log(`[estado] ${textSnapshot(log)}`);
    } finally {
      log.close();
    }
    return;
  }
  const manualRolls = values.dados !== "auto";
  const provider = values.provider ?? "gemini";
  if (provider !== "gemini" && provider !== "openai") throw new Error(`Proveedor desconocido: ${provider}`);
  const keyEnv = provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
  const key = process.env[keyEnv];
  if (!key) throw new Error(`Falta la variable ${keyEnv}`);
  const modelName = values.model ?? (provider === "gemini" ? defaultGeminiModel : defaultOpenAiModel);
  const model = provider === "gemini" ? gemini(key, modelName) : openai(key, modelName);
  if (action === "serve") {
    const port = Number(values.port ?? "8787");
    const timeout = Number(values["turn-timeout"] ?? "90");
    const seed = Number(values.seed ?? "42");
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Puerto inválido");
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) throw new Error("Tiempo de turno inválido (1 a 3600 s)");
    if (!Number.isSafeInteger(seed) || seed < 0) throw new Error("Semilla inválida");
    await serve(model, values.log, values["data-dir"] ?? `${values.log}.games`, port, seed, timeout * 1000, manualRolls);
    return;
  }
  const log = new SqliteCanonLog(values.log);
  try {
    const { agent, playerId, playerName } = startTextSession(log, model, Number(values.seed ?? "42"));
    const view = () => {
      const events = log.read();
      const state = replay(events);
      return {
        ...d20Canon(state, events, agent.context.sessionId, agent.campaign),
        defeated: isSoloDefeated(state, agent.context.sessionId),
      };
    };
    const showDefeat = ({ defeated }: ReturnType<typeof view>) => {
      if (!defeated) return false;
      console.log(`[derrota] ${playerName} quedó fuera de combate. La partida terminó. Usá un archivo nuevo para volver a jugar.`);
      return true;
    };
    const showCombat = ({ combat, party }: ReturnType<typeof view>) => {
      if (!combat.active) return;
      const actors = [...party, ...combat.monsters].filter(({ id }) => combat.initiative.includes(id));
      const current = actors.find(({ id }) => id === combat.currentActor);
      console.log(`[combate] Turno: ${current?.name ?? "—"}. ${actors.map(({ name, hp, maxHp, zone }) =>
        `${name}: ${hp}/${maxHp} PV (${zone.replaceAll("_", " ")})`).join(" · ")}`);
    };
    const initial = view();
    if (showDefeat(initial)) {
      console.log(`[estado] ${textSnapshot(log)}`);
      return;
    }
    console.log(`La aventura d20 está lista (${provider}/${modelName}). Jugás como ${playerName}. Contá qué hacés o escribí /salir.`);
    if (manualRolls) console.log("Tirás tus propios dados: cuando el DM pida roll(…), respondé /tirar con lo que salió, o /tirar para que tire la mesa.");
    showCombat(initial);
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    try {
      for await (const line of input) {
        const text = line.trim();
        if (!text) continue;
        if (text === "/salir") break;
        const confirmedDeath = /^\/confirmar-muerte ([a-z][a-z0-9_-]*)$/.exec(text)?.[1];
        if (text.startsWith("/") && !confirmedDeath && !/^\/tirar(?:\s|$)/.test(text)) {
          console.log("Comando desconocido.");
          continue;
        }
        console.log(`${playerName}> ${text}`);
        try {
          const narration = await agent.turn({
            playerId, mode: view().combat.active ? "combate" : "exploracion", confirmedDeath, manualRolls,
            text: confirmedDeath ? "El árbitro confirma una muerte ya resuelta. Registrala y narrá las consecuencias." : text,
          }, values.trace ? (call, result) => {
            console.log(`[tool] ${call.name} ${JSON.stringify(call.args)} → ${JSON.stringify(result)}`);
          } : undefined);
          console.log(`DM> ${narration}`);
        } catch (error) {
          console.error(`No se pudo completar el turno: ${error instanceof Error ? error.message : "error desconocido"}`);
          process.exitCode = 1;
        }
        const current = view();
        if (showDefeat(current)) break;
        showCombat(current);
      }
    } finally {
      input.close();
    }
    console.log(`[estado] ${textSnapshot(log)}`);
  } finally {
    log.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
