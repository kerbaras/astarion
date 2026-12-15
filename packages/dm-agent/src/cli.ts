import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseCampaignPackage } from "@astarion/package-schema";
import { DmAgent } from "./index.js";
import { defaultGeminiModel, defaultOpenAiModel, gemini, openai } from "./providers.js";

const campaignFile = new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url);

function snapshot(log: SqliteCanonLog): string {
  return JSON.stringify(log.project(), (_key, value: unknown) => value instanceof Map ? [...value] : value);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      log: { type: "string" }, seed: { type: "string" }, provider: { type: "string" },
      model: { type: "string" }, trace: { type: "boolean" },
    },
  });
  const [action = "play"] = positionals;
  if (!values.log || positionals.length > 1 || !["play", "replay"].includes(action)) {
    throw new Error("Uso: pnpm dm [play|replay] --log <archivo.sqlite> [--provider gemini|openai] [--model nombre] [--seed n] [--trace]");
  }
  if (action === "replay") {
    const log = new SqliteCanonLog(values.log);
    try {
      console.log(`[estado] ${snapshot(log)}`);
    } finally {
      log.close();
    }
    return;
  }
  const provider = values.provider ?? "gemini";
  if (provider !== "gemini" && provider !== "openai") throw new Error(`Proveedor desconocido: ${provider}`);
  const keyEnv = provider === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
  const key = process.env[keyEnv];
  if (!key) throw new Error(`Falta la variable ${keyEnv}`);
  const modelName = values.model ?? (provider === "gemini" ? defaultGeminiModel : defaultOpenAiModel);
  const model = provider === "gemini" ? gemini(key, modelName) : openai(key, modelName);
  const campaign = parseCampaignPackage(JSON.parse(readFileSync(campaignFile, "utf8")));
  const log = new SqliteCanonLog(values.log);
  const context = { sessionId: "texto", actor: "dm" };
  const playerId = "ana";
  try {
    if (!log.read().length) {
      log.initialize(campaign, Number(values.seed ?? "42"), { ...context, actor: "arranque" });
    }
    const state = log.project();
    if (state.run.campaignId !== campaign.id) throw new Error("El archivo no corresponde a canon-demo");
    const setup = { ...context, actor: "arranque" };
    if (!state.world.partyLocationId) log.record({ type: "move_party", locationId: "crossroads" }, setup);
    if (!state.party.has(playerId)) log.record({ type: "set_sheet", playerId, sheet: { name: "Ana" } }, setup);
    const agent = new DmAgent(model, log, campaign, context);
    console.log(`La aventura está lista (${provider}/${modelName}). Contá qué hacés o escribí /salir.`);
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    try {
      for await (const line of input) {
        const text = line.trim();
        if (!text) continue;
        if (text === "/salir") break;
        const confirmedDeath = /^\/confirmar-muerte ([a-z][a-z0-9_-]*)$/.exec(text)?.[1];
        if (text.startsWith("/") && !confirmedDeath) {
          console.log("Comando desconocido.");
          continue;
        }
        console.log(`Ana> ${text}`);
        try {
          const narration = await agent.turn({
            playerId, mode: "exploracion", confirmedDeath,
            text: confirmedDeath ? "El árbitro confirma una muerte ya resuelta. Registrala y narrá las consecuencias." : text,
          }, values.trace ? (call, result) => {
            console.log(`[tool] ${call.name} ${JSON.stringify(call.args)} → ${JSON.stringify(result)}`);
          } : undefined);
          console.log(`DM> ${narration}`);
        } catch (error) {
          console.error(`No se pudo completar el turno: ${error instanceof Error ? error.message : "error desconocido"}`);
          process.exitCode = 1;
        }
      }
    } finally {
      input.close();
    }
    console.log(`[estado] ${snapshot(log)}`);
  } finally {
    log.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
