import { randomInt } from "node:crypto";
import { appendFileSync, closeSync, constants, fstatSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { replay } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { d20Canon, isSoloDefeated } from "@astarion/brain/d20";
import { explorationContext, explorationText } from "@astarion/brain/exploration";
import { createDefaultContextSystem } from "@astarion/brain/context";
import { createGameMasterContextSystem } from "@astarion/brain/game-master";
import { createLongQdrantGameMasterContextSystem } from "@astarion/brain/gm-long-qdrant";
import { createGmStorytellerContextSystem } from "@astarion/brain/gm-storyteller-context";
import { hostDefaults, hostLangfuseEnv, newHostLog } from "./host-defaults.js";
import { hasHostBudget, openHostBudget, spendCapNotice } from "@astarion/brain/host-budget";
import { loadExternalKit } from "@astarion/brain/kit";
import { createRulesSearch } from "@astarion/brain/rules-index";
import { configureLangfuse } from "@astarion/brain/langfuse";
import { importLangfuse } from "@astarion/brain/langfuse-import";
import { tokenRates } from "@astarion/brain/pricing";
import { defaultGeminiModel, defaultOpenAiModel, gemini, openai, openaiResponses, openrouter } from "@astarion/brain/providers";
import type { ServiceTier } from "@astarion/brain/providers";
import type { RequestInterceptor } from "@astarion/brain/providers";
import { serve } from "@astarion/api/serve";
import { providerAccess, providerKeyVariable } from "@astarion/sdk/gateway";
import { configureLogs } from "@astarion/sdk/log";
import { linkGameId } from "@astarion/api/game-link";
import { exportGame, importGames } from "@astarion/api/postgres-storage";
import { openaiTranscriber } from "@astarion/voices/speech";
import { tableRollResults, tableTurnOrder } from "@astarion/brain/table-display";
import { startTextSession, textSnapshot } from "@astarion/brain/text-session";
import { terminalRewardConfig } from "@astarion/brain/terminal-reward";

/** Hosted --context values; the Game Master runs unless another is named, and `default` is the single Brain. */
const hostedContexts = {
  "game-master": createGameMasterContextSystem,
  default: createDefaultContextSystem,
  "gm-storyteller": createGmStorytellerContextSystem,
};
const defaultBrain = { provider: "openai", name: "gpt-6.2-sol", effort: "medium" };
const defaultNarrator = { provider: "openai", name: "gpt-6.2-sol", effort: "medium" };

type ModelSettings = { provider?: string; name?: string; effort?: string };

function modelOverrides(layers: { settings: ModelSettings; scope?: string }[], provider: string, defaultProvider: string) {
  let name: string | undefined;
  let effort: string | undefined;
  for (const { settings, scope } of layers) {
    if (scope === undefined || scope === provider) name = settings.name ?? name;
    if ((scope ?? defaultProvider) === provider) effort = settings.effort ?? effort;
  }
  return { name, effort };
}

function brainEnvironment(env?: NodeJS.ProcessEnv): ModelSettings {
  return { provider: env?.ASTARION_PROVIDER || undefined, name: env?.ASTARION_MODEL, effort: env?.ASTARION_REASONING_EFFORT };
}

function narratorEnvironment(env?: NodeJS.ProcessEnv): ModelSettings {
  return { provider: env?.ASTARION_NARRATOR_PROVIDER, name: env?.ASTARION_NARRATOR_MODEL, effort: env?.ASTARION_NARRATOR_REASONING_EFFORT };
}

function resolveModels(layers: { brain: ModelSettings; narrator: ModelSettings }[]) {
  let brainOverride: string | undefined;
  let narratorOverride: string | undefined;
  let hasBrainName = false;
  const scoped = layers.map(({ brain, narrator }) => {
    brainOverride = brain.provider ?? brainOverride;
    narratorOverride = narrator.provider ?? narratorOverride;
    hasBrainName ||= brain.name !== undefined;
    const brainScope = brainOverride ?? (hasBrainName ? "gemini" : undefined);
    return {
      brain: { settings: brain, scope: brainScope },
      narrator: { settings: narrator, scope: narratorOverride ?? brainScope },
    };
  });
  const customBrain = brainOverride !== undefined || hasBrainName;
  const provider = brainOverride ?? (hasBrainName ? "gemini" : defaultBrain.provider);
  return {
    customBrain, provider, narratorOverride,
    brainSettings: modelOverrides(scoped.map(({ brain }) => brain), provider, defaultBrain.provider),
    narratorSettings: modelOverrides(scoped.map(({ narrator }) => narrator), narratorOverride ?? provider, defaultNarrator.provider),
  };
}

function configuredModel(provider: string, name?: string, effort?: string, openrouterProvider?: string,
  capped = false, requestedTier?: ServiceTier) {
  if (provider !== "gemini" && provider !== "openai" && provider !== "openrouter") {
    throw new Error(`Proveedor desconocido: ${provider}`);
  }
  const reasoning = (["none", "minimal", "low", "medium", "high", "xhigh"] as const).find((level) => level === effort);
  if (effort !== undefined && (!reasoning || provider === "gemini")) throw new Error(`Esfuerzo inválido para ${provider}: ${effort}`);
  if (openrouterProvider !== undefined && provider !== "openrouter") {
    throw new Error(`--openrouter-provider solo aplica a openrouter (no a ${provider})`);
  }
  const { key } = providerAccess(provider);
  if (!key) throw new Error(`Falta la variable ${providerKeyVariable(provider)}`);
  const modelName = name ?? (provider === "gemini" ? defaultGeminiModel : provider === "openai" ? defaultOpenAiModel : "");
  if (!modelName) throw new Error(`Falta el nombre del modelo de ${provider}`);
  if (capped && provider !== "openai") throw new Error("--cap-usd requiere modelos oficiales de OpenAI con tarifas conocidas.");
  const serviceTier = provider !== "openai" ? "default"
    : requestedTier ?? (tokenRates("OpenAI", modelName, "priority") ? "priority" : "default");
  if (capped && !tokenRates("OpenAI", modelName, serviceTier)) {
    throw new Error(`No ${serviceTier === "priority" ? "priority" : "standard"} rate for ${modelName}`);
  }
  return {
    name: modelName,
    serviceTier,
    label: `${provider}/${modelName}${openrouterProvider ? ` [${openrouterProvider}]` : ""}${reasoning ? ` (${reasoning})` : ""}`,
    create: (intercept?: RequestInterceptor) => provider === "gemini" ? gemini(key, modelName)
      : provider === "openai" ? openai(key, modelName, reasoning, intercept, serviceTier) : openrouter(key, modelName, reasoning, openrouterProvider),
  };
}

function parseSeed(value: string | undefined) {
  if (value === undefined) return undefined;
  const seed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(seed)) throw new Error("Semilla inválida");
  return seed;
}

/** `db import` moves a SQLite data directory into Postgres; `db export` writes one game back out for the replay tools. */
async function database(positionals: string[], values: Record<string, string | boolean | undefined>) {
  const [, command] = positionals;
  const options = command === "import" ? ["data-dir"] : command === "export" ? ["game", "out"] : [];
  const url = process.env.ASTARION_DATABASE_URL;
  if (!url || positionals.length !== 2 || !options.length || Object.keys(values).some((name) => !options.includes(name))
    || options.some((name) => typeof values[name] !== "string" || !values[name])) {
    throw new Error("Uso: ASTARION_DATABASE_URL=postgres://… pnpm dm db import --data-dir <directorio>\n"
      + "     ASTARION_DATABASE_URL=postgres://… pnpm dm db export --game <id|código del enlace> --out <partida.sqlite>");
  }
  const { PostgresGameStore } = await import("@astarion/store/postgres");
  const store = await PostgresGameStore.open(url, { lock: command === "import" });
  try {
    if (command === "import") {
      const { imported, skipped } = await importGames(store, values["data-dir"] as string);
      console.log(`Importadas ${imported.length} partidas a Postgres${skipped.length ? `; ya estaban ${skipped.length}` : ""}.`);
    } else {
      const game = values.game as string;
      const gameId = linkGameId(game) ?? game;
      await exportGame(store, gameId, values.out as string);
      console.log(`${gameId} → ${values.out}`);
    }
  } finally {
    await store.close();
  }
}

async function main() {
  configureLogs();
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      log: { type: "string" }, sqlite: { type: "string" }, game: { type: "string" },
      seed: { type: "string" }, provider: { type: "string" },
      model: { type: "string" }, trace: { type: "boolean" }, "reasoning-effort": { type: "string" },
      "openrouter-provider": { type: "string" },
      "narrator-model": { type: "string" }, "narrator-provider": { type: "string" }, "narrator-reasoning-effort": { type: "string" },
      port: { type: "string" }, "turn-timeout": { type: "string" }, dados: { type: "string" },
      "data-dir": { type: "string" }, "public-url": { type: "string" }, bind: { type: "string" },
      runtime: { type: "string" }, kit: { type: "string" },
      seats: { type: "string" }, "resume-game": { type: "string" }, "cap-usd": { type: "string" },
      "checkpoints-dir": { type: "string" }, context: { type: "string" }, "service-tier": { type: "string" },
      out: { type: "string" },
    },
  });
  const [action = "play"] = positionals;
  if (action === "langfuse-import") {
    if (positionals.length !== 1 || !values.log || !values.sqlite || !values.game
      || Object.keys(values).some((name) => !["log", "sqlite", "game"].includes(name))) {
      throw new Error("Uso: pnpm dm langfuse-import --log <archivo.jsonl> --sqlite <partida.sqlite> --game <id>");
    }
    const turns = await importLangfuse(values.log, values.sqlite, values.game);
    console.log(`Langfuse accepted ${turns} turn traces for ${values.game}.`);
    return;
  }
  if (action === "db") {
    await database(positionals, values);
    return;
  }
  const hosted = action === "serve" || action === "host";
  const host = action === "host" ? hostDefaults() : undefined;
  const { customBrain, provider, narratorOverride, brainSettings, narratorSettings } = resolveModels([
    { brain: brainEnvironment(host?.values), narrator: narratorEnvironment(host?.values) },
    {
      brain: host ? brainEnvironment(process.env) : {},
      narrator: host ? narratorEnvironment(process.env) : { name: process.env.ASTARION_NARRATOR_MODEL },
    },
    {
      brain: { provider: values.provider, name: values.model, effort: values["reasoning-effort"] },
      narrator: { provider: values["narrator-provider"], name: values["narrator-model"], effort: values["narrator-reasoning-effort"] },
    },
  ]);
  const { name: narratorName, effort: narratorEffort } = narratorSettings;
  const openrouterProviderFlag = values["openrouter-provider"];
  if ((!values.log && !(host && values.log === undefined)) || values.sqlite !== undefined || values.game !== undefined
    || positionals.length > 1 || (!hosted && action !== "play" && action !== "replay")
    || (values["data-dir"] !== undefined && (!hosted || !values["data-dir"]))
    || (values.kit !== undefined && !hosted)
    || (values["cap-usd"] !== undefined && !hosted)
    || (values["service-tier"] !== undefined && (!hosted || !["default", "priority"].includes(values["service-tier"])))
    || (values["checkpoints-dir"] !== undefined && (!hosted || !values["checkpoints-dir"]))
    || ((values["public-url"] !== undefined || values.bind !== undefined || values.seats !== undefined
      || values["resume-game"] !== undefined) && action !== "host")
    || ((narratorOverride !== undefined || narratorEffort !== undefined) && !narratorName)
    || openrouterProviderFlag === ""
    || narratorName === "" || !["manual", "auto", undefined].includes(values.dados)
    || (values.runtime !== undefined && (!hosted || !["1", "2"].includes(values.runtime)))
    || (values.context !== undefined && (!hosted
      || (values.context !== "gm-long-qdrant" && !Object.hasOwn(hostedContexts, values.context))))) {
    throw new Error("Uso: pnpm dm [play|replay] --log <archivo.sqlite> [--seed n] [--dados manual|auto] [--trace]\n"
      + "     pnpm dm serve --log <archivo.jsonl> [--data-dir <directorio>] [--port 8787] [--turn-timeout 90] [--seed n] [--dados manual|auto] [--runtime 1|2]\n"
      + "     pnpm dm langfuse-import --log <archivo.jsonl> --sqlite <partida.sqlite> --game <id>\n"
      + "     pnpm dm host [--log <archivo.jsonl>] [--port 8787] [--public-url https://tu-túnel] [--bind 127.0.0.1] [--runtime 1|2] [--seats 2|3|4 | --resume-game <id|código del enlace>]\n"
      + "Partidas nuevas de serve y host: runtime 2 con el kit canon-demo v2 y una semilla nueva por partida; --runtime 1 elige el runtime anterior.\n"
      + "Para runtime 2, --kit <ruta absoluta> o ASTARION_KIT_PATH seleccionan un kit externo.\n"
      + "En host y serve, el Game Master (Storyteller, Rulekeeper, Cartographer y narrador) dirige la partida; --context default vuelve al director único, --context gm-storyteller suma solo el Storyteller y --context gm-long-qdrant agrega historial público largo y memoria Qdrant.\n"
      + "En partidas 5e, el Rulekeeper busca en el texto del SRD 5.1 por palabra clave; con ASTARION_QDRANT_URL también por significado (embeddings de OpenAI).\n"
      + "En host y serve, --cap-usd <monto> limita el gasto estimado de OpenAI; --checkpoints-dir <directorio> guarda una copia por ronda.\n"
      + "host pide a OpenAI el modo Fast (--service-tier priority, el doble por token) para los modelos con tarifa Fast publicada; --service-tier default vuelve al nivel estándar, y serve lo usa por defecto.\n"
      + "Modelos (play, serve y host): [--provider gemini|openai|openrouter] [--model nombre] [--reasoning-effort nivel] [--openrouter-provider ruta]\n"
      + "     [--narrator-model nombre [--narrator-provider gemini|openai|openrouter] [--narrator-reasoning-effort nivel]]\n"
      + "     Predeterminado: gpt-6.2-sol como director y narrador (OpenAI, medium; requiere OPENAI_API_KEY).\n"
      + "     Con --provider o --model, el narrador usa el modelo del director salvo que se indique --narrator-model o ASTARION_NARRATOR_MODEL.\n"
      + "     Usá --provider gemini para jugar con Gemini 3.1 Flash-Lite.");
  }
  if (action === "replay") {
    const log = new SqliteCanonLog(values.log!, undefined, { readOnly: true });
    try {
      console.log(`[estado] ${textSnapshot(log)}`);
    } finally {
      log.close();
    }
    return;
  }
  const kitPath = hosted ? values.kit ?? process.env.ASTARION_KIT_PATH : undefined;
  const kitOption = values.kit === undefined ? "ASTARION_KIT_PATH" : "--kit";
  if (kitPath !== undefined && values.runtime === "1") {
    throw new Error(`${kitOption} requiere runtime 2; no se puede usar con --runtime 1.`);
  }
  const longQdrant = values.context === "gm-long-qdrant";
  if (longQdrant && values.runtime === "1") {
    throw new Error("--context gm-long-qdrant requiere runtime 2; no se puede usar con --runtime 1.");
  }
  const kitCampaign = kitPath === undefined ? undefined : loadExternalKit(kitPath, kitOption);
  const manualRolls = values.dados !== "auto";
  const narratorProvider = narratorName ? (narratorOverride ?? provider) : undefined;
  const usesOpenRouter = provider === "openrouter" || narratorProvider === "openrouter";
  if (openrouterProviderFlag !== undefined && !usesOpenRouter) {
    throw new Error(`--openrouter-provider solo aplica a openrouter (no a ${provider})`);
  }
  const openrouterProvider = usesOpenRouter
    ? openrouterProviderFlag ?? process.env.ASTARION_OPENROUTER_PROVIDER ?? host?.values?.ASTARION_OPENROUTER_PROVIDER
    : undefined;
  if (openrouterProvider === "") throw new Error("ASTARION_OPENROUTER_PROVIDER no puede estar vacía");
  const hostedLog = hosted ? values.log ?? newHostLog() : undefined;
  const dataDir = hosted ? values["data-dir"] ?? `${hostedLog}.games` : undefined;
  const capUsd = values["cap-usd"] === undefined ? undefined : Number(values["cap-usd"]);
  const capped = dataDir !== undefined && (capUsd !== undefined || hasHostBudget(dataDir));
  // host asks for Fast mode wherever OpenAI publishes a Fast rate for the model.
  const serviceTier = (values["service-tier"] ?? (action === "host" ? undefined : "default")) as ServiceTier | undefined;
  const brain = configuredModel(provider, brainSettings.name ?? (customBrain ? undefined : defaultBrain.name),
    brainSettings.effort ?? (customBrain ? undefined : defaultBrain.effort),
    provider === "openrouter" ? openrouterProvider : undefined, capped, serviceTier);
  const narrator = narratorName
    ? configuredModel(narratorProvider!, narratorName, narratorEffort,
      narratorProvider === "openrouter" ? openrouterProvider : undefined, capped, serviceTier)
    : customBrain ? brain
      : configuredModel(defaultNarrator.provider, defaultNarrator.name, defaultNarrator.effort, undefined, capped, serviceTier);
  const spend = capped ? openHostBudget(dataDir, capUsd) : undefined;
  if (spend) process.once("exit", spend.close);
  const model = brain.create(spend?.budget.intercept("brain", brain.name, brain.serviceTier));
  const narration = narrator === brain ? model
    : narrator.create(spend?.budget.intercept("narrator", narrator.name, narrator.serviceTier));
  model.narrator = { generate: narration.generate.bind(narration) };
  if (action === "host" && provider === "openai") {
    const sol = /^gpt-6\.\d+-sol(?:-|$)/u.test(brain.name) ? brain.name : "gpt-6.2-sol";
    const gateTier = serviceTier ?? "priority";
    model.proseGate = openaiResponses(providerAccess("openai").key!, sol, "low", gateTier,
      spend?.budget.intercept("prose-gate", sol, gateTier), 1024);
  }
  const draftLog = action === "host" ? process.env.ASTARION_PRIVATE_TERRA_TRACE : undefined;
  if (draftLog) {
    if (!isAbsolute(draftLog)) throw new Error("ASTARION_PRIVATE_TERRA_TRACE debe ser una ruta absoluta.");
    const fd = openSync(draftLog, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT
      | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1) {
      closeSync(fd);
      throw new Error("ASTARION_PRIVATE_TERRA_TRACE requiere un archivo privado regular (0600).");
    }
    process.once("exit", () => closeSync(fd));
    model.captureRejectedDraft = (entry) => {
      try {
        appendFileSync(fd, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
      } catch {
        console.error("No se pudo guardar un borrador rechazado en el registro privado.");
      }
    };
  }
  const langfuseEnv = host ? hostLangfuseEnv() : process.env;
  model.observability = configureLangfuse(langfuseEnv);
  if (hosted) {
    const port = Number(values.port ?? "8787");
    const timeout = Number(values["turn-timeout"] ?? "90");
    const seed = parseSeed(values.seed);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Puerto inválido");
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) throw new Error("Tiempo de turno inválido (1 a 3600 s)");
    const bind = values.bind ?? "127.0.0.1";
    const seats = values.seats === undefined ? undefined : Number(values.seats);
    const resumeGame = values["resume-game"] === undefined ? undefined : linkGameId(values["resume-game"]) ?? values["resume-game"];
    if (values.seats !== undefined && !/^[234]$/u.test(values.seats)) throw new Error("--seats (máximo de personajes) debe ser 2, 3 o 4.");
    if (resumeGame !== undefined && (seats !== undefined || !/^game_[a-f0-9]{32}$/u.test(resumeGame))) {
      throw new Error("--resume-game requiere un ID válido y no se combina con --seats.");
    }
    if (bind !== "127.0.0.1" && bind !== "0.0.0.0") throw new Error("--bind debe ser 127.0.0.1 o 0.0.0.0.");
    const publicUrl = values["public-url"] !== undefined ? URL.parse(values["public-url"]) : undefined;
    if (publicUrl !== undefined && (!publicUrl || publicUrl.protocol !== "https:" || publicUrl.username
      || publicUrl.password || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash)) {
      throw new Error("--public-url debe ser un origen HTTPS sin ruta ni credenciales.");
    }
    console.log(`Director: ${brain.label}; narrador: ${narrator.label}`);
    if (brain.serviceTier === "priority" || narrator.serviceTier === "priority") {
      console.log("OpenAI: modo Fast (service_tier priority) para responder antes.");
    }
    if (host) {
      console.log(`Configuración de modelos: ${host.path ?? "entorno y valores predeterminados"} (los flags tienen prioridad).`);
      console.log(`Langfuse: ${model.observability ? new URL(langfuseEnv.LANGFUSE_HOST!).origin : "desactivado"}`);
    }
    if (spend) console.log(`Límite de gasto del director: USD ${spend.budget.capUsd}.`);
    const password = process.env.ASTARION_GAME_PASSWORD;
    const openaiKey = providerAccess("openai").key;
    const defaultRuntime: 1 | 2 = values.runtime === "1" ? 1 : 2;
    const terminalReward = process.env.ASTARION_TERMINAL_REWARD;
    await serve(model, hostedLog!, dataDir!, port, seed, timeout * 1000, manualRolls,
      action === "host" || password !== undefined ? {
        publicOrigin: publicUrl?.origin, password, bind, seats, resumeGame, models: { director: brain.label, narrator: narrator.label },
      } : undefined,
      defaultRuntime, kitCampaign, {
        pauseReason: spend && (() => spend.exhausted() ? spendCapNotice : undefined), checkpointsDir: values["checkpoints-dir"],
        strictNarration: action === "host",
        transcribe: action === "host" && openaiKey ? openaiTranscriber(openaiKey, spend?.budget) : undefined,
        terminalReward: terminalReward === undefined ? undefined : terminalRewardConfig.parse(JSON.parse(terminalReward)),
        contextSystem: longQdrant
          ? createLongQdrantGameMasterContextSystem({ url: process.env.ASTARION_QDRANT_URL, apiKey: openaiKey, budget: spend?.budget })
          : hostedContexts[(values.context ?? "game-master") as keyof typeof hostedContexts],
        rulesSearch: process.env.ASTARION_QDRANT_URL
          ? createRulesSearch({ url: process.env.ASTARION_QDRANT_URL, apiKey: openaiKey, budget: spend?.budget })
          : undefined,
      });
    return;
  }
  const log = new SqliteCanonLog(values.log!);
  try {
    const { agent, playerId, playerName } = startTextSession(log, model, parseSeed(values.seed) ?? randomInt(2 ** 48 - 1));
    const view = () => {
      const events = log.read();
      const state = replay(events);
      return {
        ...d20Canon(state, events, agent.context.sessionId, agent.campaign),
        state, events,
        defeated: isSoloDefeated(state, agent.context.sessionId),
      };
    };
    const showDefeat = ({ defeated }: ReturnType<typeof view>) => {
      if (!defeated) return false;
      console.log(`[derrota] ${playerName} quedó fuera de combate. La partida terminó. Usá un archivo nuevo para volver a jugar.`);
      return true;
    };
    const showTable = (snapshot: ReturnType<typeof view>) => {
      const { combat, party, state } = snapshot;
      const turns = tableTurnOrder(snapshot, state, agent.context.sessionId);
      if (!turns) {
        const exploration = explorationText(explorationContext(agent.campaign, state, agent.context.sessionId, true));
        if (exploration) console.log(`[exploración] ${exploration}`);
        return;
      }
      const actors = [...party, ...combat.monsters].filter(({ id }) => combat.initiative.includes(id));
      console.log(`[combate] ${turns.text}. ${actors.map(({ name, hp, maxHp, zone }) =>
        `${name}: ${hp}/${maxHp} PV (${zone.replaceAll("_", " ")})`).join(" · ")}`);
    };
    const initial = view();
    if (showDefeat(initial)) {
      console.log(`[estado] ${textSnapshot(log)}`);
      return;
    }
    console.log(`La aventura d20 está lista (${brain.label}; narrador: ${narrator.label}). Jugás como ${playerName}. Contá qué hacés o escribí /salir.`);
    if (manualRolls) console.log("Tirás tus propios dados: cuando el DM pida roll(…), seguí las indicaciones o escribí /tirar para que tire la mesa.");
    showTable(initial);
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
        const before = view();
        try {
          const narration = await agent.turn({
            playerId, mode: before.combat.active ? "combate" : "exploracion", confirmedDeath, manualRolls,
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
        for (const { text: result } of tableRollResults(current.events, before.events.at(-1)?.seq ?? 0, agent.context.sessionId, current)) {
          console.log(`[tirada] ${result}`);
        }
        if (showDefeat(current)) break;
        showTable(current);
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
