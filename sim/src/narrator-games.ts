// Narrator games: every arm's Narrator voices the same long hosted games of one kit, with the same Brain, prose gate
// and players. Two blind judges then score each turn the table heard and each whole game, shuffled across arms and
// never told which arm or model wrote it. Games, transcripts and judge reasons stay in the private output directory;
// `report` writes only per-arm numbers.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { DmModel, Message, Reply } from "@astarion/brain";
import { loadExternalKit } from "@astarion/brain/kit";
import { tokenCost, tokenRates } from "@astarion/brain/pricing";
import { EvalBudget, EvalStop } from "@astarion/brain/request-budget";
import type { SpendLedger } from "@astarion/brain/request-budget";
import { resolveEvalArm } from "./eval-arms.js";
import { playTable } from "./eval-table.js";
import type { Line, Persona, TableResult } from "./eval-table.js";
import { benchJudgeSystem, hash, parseJudgment, percentile, readJsonl, specModel } from "./narrator-bench.js";
import type { ModelSpec } from "./narrator-bench.js";
import { judgeAxes } from "./narrator-dataset.js";
import type { JudgeScores } from "./narrator-dataset.js";

export type GamesConfig = {
  brain: ModelSpec;
  gate: ModelSpec;
  player: ModelSpec;
  judges: (ModelSpec & { id: string })[];
  topologyId: string;
  personas: Persona[];
  /** Game `n` of every arm plays seed `seed + n`. */
  seed: number;
  games: number;
  turns: number;
  arms: { id: string; narrator: ModelSpec }[];
};
type CallKind = "narration" | "storyteller" | "other";
export type NarratorCall = { turn: number; kind: CallKind; draft: boolean; facts?: string; ms: number; usd: number; capped?: true };
export type GameRecord = {
  arm: string; game: number; seed: number; outcome: TableResult["outcome"];
  issues: { kind: string; turn: number; message: string }[];
  narrationFallbacks: number; canonContradictions: number | null; usd: Record<string, number>;
  timings: TableResult["timings"]; transcript: Line[]; calls: NarratorCall[];
};
export type TurnRecord = {
  arm: string; game: number; turn: number; facts: unknown[]; before: string[]; heard: string;
  drafts: number; narratorMs: number; fullTurnMs: number;
};
type Judgment<Scores> = { key: string; judge: string; scores: Scores; reason: string };

export const gameAxes = ["continuity", "variety", "pacing", "agency", "immersion"] as const;
type GameScores = Record<(typeof gameAxes)[number], number>;

const gameJudgeSystem = `Sos jurado ciego de partidas largas de una mesa de rol de fantasía en español rioplatense. Recibís la transcripción completa de una partida: jugadores, tiradas y DM. Puntuá solo al DM, de 1 a 5 cada eje, donde 5 es lo que haría un gran DM de actual play como Matt Mercer y 3 es correcto pero olvidable:
- continuity: recuerda y respeta lo que ya pasó (PNJ, lugares, objetos, promesas, heridas, decisiones); no se contradice ni pierde hilos.
- variety: cada intervención suena fresca; no repite imágenes, fórmulas, muletillas ni estructuras a lo largo de la partida.
- pacing: el ritmo sostiene la partida; avanza cuando la mesa duda, se detiene en lo que importa, no se estanca ni se apura.
- agency: cada jugador pesa; sus decisiones cambian el mundo, recibe respuesta clara y su momento para hablar.
- immersion: el mundo se siente vivo y dan ganas de seguir jugando: PNJ con voz propia, tensión, sorpresa y un tono consistente.
Devolvé solo el JSON {"scores": {"continuity": n, "variety": n, "pacing": n, "agency": n, "immersion": n}, "reason": "..."} con una razón breve.`;

const narratorPrompt = "Sos el narrador de Astarion";
const storytellerPrompt = "Sos el Storyteller de Astarion";
const beforeLines = 12;

export function callKind(system: string): CallKind {
  return system.startsWith(narratorPrompt) ? "narration" : system.startsWith(storytellerPrompt) ? "storyteller" : "other";
}

function replyUsd(spec: ModelSpec, reply: Reply) {
  const usage = reply.usage;
  if (!usage || spec.provider === "local") return 0;
  if (usage.costUsd !== undefined) return usage.costUsd;
  const rates = tokenRates("OpenAI", spec.model);
  return rates ? tokenCost(rates, usage.inputTokens, usage.outputTokens, usage.cachedTokens).total : 0;
}

/** Records each call to the arm's Narrator under the turn being played: narration drafts with their sealed facts, and Storyteller consults. */
export function recordingNarrator(model: Pick<DmModel, "generate">, spec: ModelSpec, turn: () => number, calls: NarratorCall[]) {
  return {
    async generate(system: string, messages: Message[], tools: Parameters<DmModel["generate"]>[2]) {
      const kind = callKind(system);
      // A tool round continues the draft before it; every other narration call is a first draft or a repair.
      const draft = kind === "narration" && messages.at(-1)?.role !== "tool";
      const facts = draft ? messages.find((message) => message.role === "user") : undefined;
      const started = performance.now();
      let reply: Reply | undefined;
      let capped = false;
      try {
        reply = await model.generate(system, messages, tools);
        return reply;
      } catch (error) {
        // The Narrator turns a failed draft into a fallback, so the spend stop is kept here for the game to see.
        capped = kind === "narration" && error instanceof EvalStop && error.kind === "spend_cap";
        throw error;
      } finally {
        calls.push({ turn: turn(), kind, draft, ...(facts?.role === "user" && { facts: facts.text }), ms: performance.now() - started,
          usd: reply ? replyUsd(spec, reply) : 0, ...(capped && { capped: true as const }) });
      }
    },
  };
}

const speak = ({ speaker, text, audience }: Line) => `${speaker}${audience ? ` (solo ${audience.join(", ")})` : ""}: ${text}`;

/** One record per played turn the Narrator voiced: its sealed facts, the public lines just before, and what the table heard. */
export function turnRecords(game: Pick<GameRecord, "arm" | "game" | "timings" | "transcript" | "calls">): TurnRecord[] {
  return game.timings.flatMap(({ turn, fullTurnMs }) => {
    const narration = game.calls.filter((call) => call.turn === turn && call.kind === "narration");
    // The Narrator answers the turn's last action or roll; engine lines before it (a combat prompt) are context.
    const lines = game.transcript.flatMap((line, index) => line.turn === turn ? [index] : []);
    const acted = Math.max(-1, ...lines.filter((index) => ["player", "roll"].includes(game.transcript[index].kind)));
    const told = lines.find((index) => index > acted && game.transcript[index].kind === "dm");
    if (!narration.length || told === undefined) return [];
    const heard = lines.filter((index) => index >= told && game.transcript[index].kind === "dm")
      .map((index) => speak(game.transcript[index])).join("\n");
    const before = game.transcript.slice(0, told).filter(({ audience }) => !audience).slice(-beforeLines).map(speak);
    const facts = [...new Set(narration.flatMap(({ facts }) => facts === undefined ? [] : [facts]))].map(parseFacts);
    return [{
      arm: game.arm, game: game.game, turn, facts, before, heard,
      drafts: narration.filter(({ draft }) => draft).length,
      narratorMs: narration.reduce((sum, { ms }) => sum + ms, 0), fullTurnMs,
    }];
  });
}

function parseFacts(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const turnKey = (record: TurnRecord) => hash(JSON.stringify({ facts: record.facts, before: record.before, heard: record.heard }));
const gameTranscript = (game: GameRecord) => game.transcript.map(speak).join("\n");
const gameKey = (game: GameRecord) => hash(gameTranscript(game));

/** One cap shared by every game and judge running at once, carried over from earlier runs against the same directory. */
export class SharedSpend implements SpendLedger {
  constructor(readonly capUsd: number, public usd = 0) {}
  exhausted() {
    return this.usd >= this.capUsd;
  }
  reserve(usd: number) {
    if (this.usd + usd > this.capUsd) return false;
    this.usd += usd;
    return true;
  }
  settle(deltaUsd: number) {
    this.usd += deltaUsd;
  }
}

class Games {
  readonly spend: SharedSpend;
  readonly spendPath: string;

  constructor(readonly config: GamesConfig, readonly out: string, cap: number) {
    mkdirSync(join(out, "games"), { recursive: true, mode: 0o700 });
    this.spendPath = join(out, "spend.json");
    const prior = existsSync(this.spendPath) ? (JSON.parse(readFileSync(this.spendPath, "utf8")) as { usd: number }).usd : 0;
    if (prior >= cap) throw new Error(`Already spent $${prior.toFixed(2)} of the $${cap} cap`);
    this.spend = new SharedSpend(cap, prior);
  }

  saveSpend() {
    writeFileSync(this.spendPath, JSON.stringify({ usd: this.spend.usd }) + "\n");
  }

  gamePath(arm: string, game: number) {
    return join(this.out, "games", `${arm}-${game}.json`);
  }

  games(): GameRecord[] {
    const dir = join(this.out, "games");
    return readdirSync(dir).filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as GameRecord);
  }

  async play(arm: GamesConfig["arms"][number], game: number, kit: ReturnType<typeof loadExternalKit>, timeoutMs: number) {
    const budget = new EvalBudget(this.spend.capUsd, this.spend);
    const calls: NarratorCall[] = [];
    let turn = 0;
    const seed = this.config.seed + game;
    const dm: DmModel = {
      ...specModel(budget, this.config.brain, "brain"),
      narrator: recordingNarrator(specModel(budget, arm.narrator, "narrator"), arm.narrator, () => turn, calls),
      proseGate: specModel(budget, this.config.gate, "prose-gate"),
    };
    const dir = join(this.out, "tables", `${arm.id}-${game}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const table = await playTable({ dm, player: specModel(budget, this.config.player, "player") }, budget, {
      path: join(dir, "game.sqlite"), seed, turns: this.config.turns, personas: this.config.personas, timeoutMs,
      kitCampaign: kit, topologyId: this.config.topologyId, http: true, contextSystem: resolveEvalArm("game-master"),
      onTurn: (current) => {
        turn = current;
      },
    });
    if (table.issues.some(({ kind }) => kind === "spend_cap") || calls.some(({ capped }) => capped)) {
      rmSync(dir, { recursive: true, force: true });
      throw new EvalStop("spend_cap", `${arm.id} game ${game} stopped at the spend cap; a rerun with a higher cap replays it`);
    }
    const usd: Record<string, number> = {};
    for (const call of budget.report().calls) usd[call.role] = (usd[call.role] ?? 0) + (call.estimatedUsd ?? call.reservedUsd);
    const record: GameRecord = {
      arm: arm.id, game, seed, outcome: table.outcome,
      issues: table.issues.map(({ kind, turn: at, message }) => ({ kind, turn: at, message })),
      narrationFallbacks: table.narrationFallbacks, canonContradictions: table.canon?.contradictions.length ?? null, usd,
      timings: table.timings, transcript: table.transcript, calls,
    };
    writeFileSync(this.gamePath(arm.id, game), JSON.stringify(record) + "\n", { mode: 0o600 });
    return record;
  }

  /** Each arm plays its games in order; arms play side by side. A rerun skips finished games. */
  async playAll(arms: GamesConfig["arms"], kit: ReturnType<typeof loadExternalKit>, timeoutMs: number) {
    let stopped: string | undefined;
    await Promise.all(arms.map(async (arm) => {
      for (let game = 1; game <= this.config.games && !stopped; game++) {
        if (existsSync(this.gamePath(arm.id, game))) continue;
        try {
          const record = await this.play(arm, game, kit, timeoutMs);
          const issue = record.issues[0];
          console.log(`${arm.id} game ${game}: ${record.outcome}, ${record.timings.length} turns${issue ? `, ${issue.kind} at turn ${issue.turn}` : ""}`);
          if (this.spend.exhausted()) stopped = "spend cap reached";
        } catch (error) {
          if (error instanceof EvalStop) stopped = error.message;
          else console.error(`${arm.id} game ${game}: ${error instanceof Error ? error.message : error}`);
        } finally {
          this.saveSpend();
        }
      }
    }));
    if (stopped) console.error(`Stopped: ${stopped}`);
  }

  /** Every voiced turn and every game, judged once per judge. */
  async judge(concurrency: number) {
    const budget = new EvalBudget(this.spend.capUsd, this.spend);
    const games = this.games();
    const turnsPath = join(this.out, "turn-judgments.jsonl");
    const gamesPath = join(this.out, "game-judgments.jsonl");
    const seen = new Set([...readJsonl<Judgment<unknown>>(turnsPath), ...readJsonl<Judgment<unknown>>(gamesPath)]
      .map(({ key, judge }) => `${judge} ${key}`));
    const items = [
      ...games.flatMap(turnRecords).map((record) => ({
        key: turnKey(record), path: turnsPath, system: benchJudgeSystem, parse: parseJudgment,
        asked: JSON.stringify({ hechos: record.facts, ...(record.before.length && { mesaAntes: record.before }), narracion: record.heard }),
      })),
      ...games.filter(({ timings }) => timings.length).map((game) => ({
        key: gameKey(game), path: gamesPath, system: gameJudgeSystem, parse: parseGameJudgment, asked: gameTranscript(game),
      })),
    ];
    const tasks = this.config.judges.flatMap((spec) => {
      const judge = specModel(budget, spec, "judge");
      return [...new Map(items.map((item) => [item.key, item])).values()]
        .filter(({ key }) => !seen.has(`${spec.id} ${key}`)).map((item) => ({ spec, judge, ...item }));
    // Whole games first, then turns in an order that mixes arms with every judge of a turn side by side, so a run the
    // cap stops early leaves an unbiased sample of fully judged turns.
    }).sort((a, b) => Number(b.path === gamesPath) - Number(a.path === gamesPath)
      || hash(a.key).localeCompare(hash(b.key)) || a.spec.id.localeCompare(b.spec.id));
    let next = 0;
    let stopped: string | undefined;
    const worker = async () => {
      while (!stopped && next < tasks.length) {
        const { spec, judge, key, path, system, parse, asked } = tasks[next++];
        try {
          for (let attempt = 1; ; attempt++) {
            const reply = await judge.generate(system, [{ role: "user", text: asked }], []);
            const judged = parse(reply.text);
            if (judged) {
              appendFileSync(path, JSON.stringify({ key, judge: spec.id, ...judged }) + "\n", { mode: 0o600 });
              break;
            }
            if (attempt >= 3) throw new Error("unreadable judgment");
          }
        } catch (error) {
          if (error instanceof EvalStop) stopped = error.message;
          else console.error(`${spec.id} ${key.slice(0, 12)}: ${error instanceof Error ? error.message : error}`);
        } finally {
          this.saveSpend();
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    if (stopped) console.error(`Stopped: ${stopped}`);
    console.log(`${next} of ${tasks.length} judgments`);
  }
}

export function parseGameJudgment(text: string | undefined) {
  try {
    const body = text?.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    const value = JSON.parse(body || "null") as { scores?: Record<string, unknown>; reason?: unknown } | null;
    const scores = value?.scores;
    if (!scores || !gameAxes.every((axis) => Number.isInteger(scores[axis]) && Number(scores[axis]) >= 1 && Number(scores[axis]) <= 5)) {
      return undefined;
    }
    return { scores: Object.fromEntries(gameAxes.map((axis) => [axis, scores[axis]])) as GameScores, reason: String(value?.reason ?? "") };
  } catch {
    return undefined;
  }
}

const mean = (values: readonly number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
const sum = (values: Record<string, number>) => Object.values(values).reduce((a, b) => a + b, 0);
/** Standard error of the mean across games. */
function standardError(values: readonly number[]) {
  const average = mean(values);
  if (average === undefined || values.length < 2) return undefined;
  return Math.sqrt(values.reduce((total, value) => total + (value - average) ** 2, 0) / (values.length - 1) / values.length);
}

/** Per arm: judged quality per turn and per game, Narrator time and spend per turn. Numbers only, never game text. */
export function summarize(config: GamesConfig, games: readonly GameRecord[], turnJudgments: readonly Judgment<JudgeScores>[],
  gameJudgments: readonly Judgment<GameScores>[]) {
  const judges = config.judges.map(({ id }) => id);
  const byKey = <T>(list: readonly Judgment<T>[]) => {
    const map = new Map<string, Judgment<T>[]>();
    for (const judgment of list) map.set(judgment.key, [...map.get(judgment.key) ?? [], judgment]);
    return map;
  };
  const turnsByKey = byKey(turnJudgments);
  const gamesByKey = byKey(gameJudgments);
  const complete = <T>(list: Judgment<T>[] | undefined) => list && judges.every((id) => list.some(({ judge }) => judge === id)) ? list : undefined;
  const total = <T extends Record<string, number>>(scores: T) => sum(scores);
  return config.arms.map((arm) => {
    const played = games.filter((game) => game.arm === arm.id).sort((a, b) => a.game - b.game);
    const turns = played.flatMap((game) => turnRecords(game).map((record) => ({ record, judged: complete(turnsByKey.get(turnKey(record))) })));
    const judged = turns.flatMap(({ record, judged }) => judged ? [{ record, judged }] : []);
    const turnTotal = (list: Judgment<JudgeScores>[]) => mean(list.map(({ scores }) => total(scores)))!;
    const perGame = played.flatMap((game) => {
      const scores = judged.filter(({ record }) => record.game === game.game).map(({ judged }) => turnTotal(judged));
      return scores.length ? [mean(scores)!] : [];
    });
    const gameScores = played.flatMap((game) => {
      const list = complete(gamesByKey.get(gameKey(game)));
      return list ? [mean(list.map(({ scores }) => total(scores)))!] : [];
    });
    const turnCount = played.reduce((count, game) => count + game.timings.length, 0);
    const usd = played.reduce((total, game) => total + sum(game.usd), 0);
    const narratorUsd = played.reduce((total, game) => total + game.calls.reduce((spent, call) => spent + call.usd, 0), 0);
    const narratorMs = turns.map(({ record }) => record.narratorMs);
    return {
      arm: arm.id, model: arm.narrator.model, games: played.length,
      finished: played.filter(({ outcome }) => outcome === "finished").length,
      interrupted: played.filter(({ outcome }) => outcome === "interrupted").length,
      turns: turnCount, voicedTurns: turns.length, judgedTurns: judged.length,
      turnScore: mean(perGame), turnScoreSe: standardError(perGame),
      axes: Object.fromEntries(judgeAxes.map((axis) => [axis, mean(judged.map(({ judged }) => mean(judged.map(({ scores }) => scores[axis]))!))])),
      byJudge: Object.fromEntries(judges.map((id) => [id, mean(judged.flatMap(({ judged }) =>
        judged.filter(({ judge }) => judge === id).map(({ scores }) => total(scores))))])),
      gameScore: mean(gameScores), gameScoreSe: standardError(gameScores), judgedGames: gameScores.length,
      narratorSecP50: percentile(narratorMs, 0.5) === undefined ? undefined : percentile(narratorMs, 0.5)! / 1000,
      narratorSecP90: percentile(narratorMs, 0.9) === undefined ? undefined : percentile(narratorMs, 0.9)! / 1000,
      turnSecP50: (percentile(played.flatMap(({ timings }) => timings.map(({ fullTurnMs }) => fullTurnMs)), 0.5) ?? NaN) / 1000,
      draftsPerTurn: mean(turns.map(({ record }) => record.drafts)),
      fallbacks: played.reduce((count, game) => count + game.narrationFallbacks, 0),
      canonContradictions: played.reduce((count, game) => count + (game.canonContradictions ?? 0), 0),
      narratorUsdPerTurn: turnCount ? narratorUsd / turnCount : undefined,
      usdPerTurn: turnCount ? usd / turnCount : undefined,
      usd,
    };
  });
}

function markdown(rows: ReturnType<typeof summarize>, judges: readonly string[]) {
  const f = (value: number | undefined, digits = 2) => value === undefined || Number.isNaN(value) ? "–" : value.toFixed(digits);
  const pm = (value: number | undefined, se: number | undefined) => `${f(value)}${se === undefined ? "" : ` ± ${f(se)}`}`;
  const head = ["arm", "games", "finished", "turns", "judged turns", "turn score /25", ...judgeAxes, ...judges, "game score /25",
    "Narrator p50 / p90", "turn p50", "drafts/turn", "fallbacks", "Narrator $/turn", "all $/turn"];
  return [`| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`,
    ...[...rows].sort((a, b) => (b.turnScore ?? 0) - (a.turnScore ?? 0)).map((row) => `| ${[
      row.arm, row.games, row.finished, row.turns, row.judgedTurns, pm(row.turnScore, row.turnScoreSe),
      ...judgeAxes.map((axis) => f(row.axes[axis])), ...judges.map((id) => f(row.byJudge[id])), pm(row.gameScore, row.gameScoreSe),
      `${f(row.narratorSecP50, 1)} / ${f(row.narratorSecP90, 1)} s`, `${f(row.turnSecP50, 1)} s`, f(row.draftsPerTurn),
      row.fallbacks, f(row.narratorUsdPerTurn, 4), f(row.usdPerTurn, 3),
    ].join(" | ")} |`)].join("\n") + "\n";
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "cap-usd": { type: "string" }, arms: { type: "string" }, kit: { type: "string" },
      concurrency: { type: "string", default: "8" }, "turn-timeout-s": { type: "string", default: "900" },
    },
  });
  const [command, configPath, out] = positionals;
  const cap = Number(values["cap-usd"]);
  const kitPath = values.kit ?? process.env.ASTARION_KIT_PATH;
  if (!["play", "judge", "report"].includes(command) || !configPath || !out || (command !== "report" && !(cap > 0))
    || (command === "play" && !kitPath)) {
    console.error("Usage: narrator-games play <games.json> <out-dir> --kit <absolute path> --cap-usd <n> [--arms id,id] [--turn-timeout-s 900]");
    console.error("       narrator-games judge <games.json> <out-dir> --cap-usd <n> [--concurrency 8]");
    console.error("       narrator-games report <games.json> <out-dir>   (OPENAI_API_KEY, OPENROUTER_API_KEY)");
    process.exitCode = 2;
    return;
  }
  const config = JSON.parse(readFileSync(configPath, "utf8")) as GamesConfig;
  if (command === "report") {
    const games = readdirSync(join(out, "games")).filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(join(out, "games", name), "utf8")) as GameRecord);
    const rows = summarize(config, games, readJsonl(join(out, "turn-judgments.jsonl")), readJsonl(join(out, "game-judgments.jsonl")));
    writeFileSync(join(out, "report.json"), JSON.stringify(rows, null, 2) + "\n");
    const text = markdown(rows, config.judges.map(({ id }) => id));
    writeFileSync(join(out, "report.md"), text);
    console.log(text);
    return;
  }
  const runner = new Games(config, out, cap);
  // In-flight calls are already billed; keep their reservations in the spend a rerun starts from.
  process.once("SIGINT", () => {
    runner.saveSpend();
    process.exit(130);
  });
  if (command === "play") {
    const kit = loadExternalKit(kitPath!, "--kit / ASTARION_KIT_PATH");
    if (!kit.kit.topologies.some(({ id }) => id === config.topologyId)) throw new Error(`The kit has no topology ${config.topologyId}`);
    const wanted = values.arms?.split(",");
    await runner.playAll(config.arms.filter(({ id }) => !wanted || wanted.includes(id)), kit, Number(values["turn-timeout-s"]) * 1000);
  } else {
    await runner.judge(Number(values.concurrency));
  }
  runner.saveSpend();
  console.log(`spent $${runner.spend.usd.toFixed(2)} of $${cap}`);
}

if (process.argv[1]?.endsWith("narrator-games.js")) await main();
