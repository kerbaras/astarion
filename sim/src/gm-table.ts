import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { rulesetFor } from "@astarion/engine";
import { loadExternalKit } from "@astarion/dm-agent/kit";
import { openai } from "@astarion/dm-agent/providers";
import { EvalBudget } from "@astarion/dm-agent/request-budget";
import { longCampaign, longScene, sessionBreaks } from "./eval-long-scene.js";
import { personaStyles } from "./eval-table.js";
import type { Persona } from "./eval-table.js";
import { players } from "./session.js";

/**
 * A table run by a human-style game master (a Devin session) instead of the Brain: the GM reads the module,
 * calls for rolls and narrates; the harness only seats the players, rolls dice and keeps the transcript.
 * The transcript is the raw material a later session derives Brain plans from.
 */

const terra = "gpt-6.1-terra";
const usage = `Usage:
  pnpm sim:gm start <new dir> (--long-horizon [--personas a,b] | --kit <absolute path> --topology <id> --personas a,b[,c,d])
                    [--turns N] [--seed N] [--cap-usd 0.5]
  pnpm sim:gm roll <dir> --actor <seat id> --check "<stat/skill>" --bonus=N --dc N [--why "<reason>"]   (--bonus=-1 for negatives)
  pnpm sim:gm narrate <dir> --file <beat.json>   (beat: {"narration": "...", "notes": "...", "end"?: true})
  pnpm sim:gm show <dir>`;

/** `sheet` is the character the hosted game seats for this job under the kit's ruleset, so the GM rolls what the replay plays. */
type Seat = { id: string; name: string; job: string; persona: Persona; sheet: unknown };
type Game = {
  source: "devin-human-gm"; scenario: string; provenance: string; kit: { id: string; title: string; sha256: string; path: string | null };
  topologyId: string; seed: number; turns: number; sessionBreaks: number[]; scripted: boolean; capUsd: number; spentUsd: number;
  seats: Seat[]; turn: number; rolls: number; pending: { seat: string; text: string }[]; finished: boolean;
};
export type GmLine =
  | { turn: number; kind: "player"; seat: string; speaker: string; text: string }
  | { turn: number; kind: "roll"; seat: string; speaker: string; check: string; d20: number; bonus: number; total: number;
    dc: number; success: boolean; why?: string }
  | { turn: number; kind: "gm"; narration: string; notes: string; end?: boolean }
  | { turn: number; kind: "table"; text: string };

const files = (dir: string) => ({ game: join(dir, "game.json"), module: join(dir, "module.json"), transcript: join(dir, "transcript.jsonl") });
const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
const load = (dir: string): Game => JSON.parse(readFileSync(files(dir).game, "utf8"));
const append = (dir: string, line: GmLine) => appendFileSync(files(dir).transcript, JSON.stringify(line) + "\n", { mode: 0o600 });
export const readTranscript = (dir: string): GmLine[] => readFileSync(files(dir).transcript, "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line));

/** Deterministic d20 per game seed and roll index, so a rerun of the same calls rolls the same dice. */
export function d20(seed: number, index: number) {
  const digest = createHash("sha256").update(`${seed}:${index}`).digest();
  return (digest.readUInt32BE(0) % 20) + 1;
}

function integer(value: string | undefined, name: string, min: number, max: number) {
  const parsed = Number(value);
  if (value === undefined || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`--${name} must be a whole number in [${min}, ${max}]\n${usage}`);
  }
  return parsed;
}

function start(dir: string, values: Record<string, string | boolean | undefined>) {
  const long = values["long-horizon"] === true;
  const kitPath = typeof values.kit === "string" ? resolve(values.kit) : undefined;
  if (long === (kitPath !== undefined)) throw new Error(usage);
  const campaign = long ? longCampaign : loadExternalKit(kitPath!, "--kit");
  if (campaign.schemaVersion !== 2) throw new Error("The GM table needs a runtime 2 kit");
  if (/icespire/iu.test(`${campaign.id} ${campaign.title} ${kitPath ?? ""}`)) throw new Error("Icespire is private; use a public kit.");
  const table = rulesetFor(campaign.ruleset)?.system?.table;
  if (table && table.die !== 20) throw new Error(`The GM table rolls d20s; ${table.label} rolls d${table.die}.`);
  const topologyId = long ? longScene.topologyId : String(values.topology ?? "");
  if (!campaign.kit.topologies.some(({ id }) => id === topologyId)) throw new Error(`Unknown topology ${topologyId}\n${usage}`);
  const scripted = long && values.personas === undefined;
  const personas = (scripted ? longScene.personas : String(values.personas ?? "").split(",")) as Persona[];
  if (personas.length < 2 || personas.length > players.length || personas.some((name) => !Object.hasOwn(personaStyles, name))) {
    throw new Error(`--personas takes 2–${players.length} of ${Object.keys(personaStyles).join(", ")}`);
  }
  const turns = values.turns === undefined ? (long ? longScene.turns : 12)
    : integer(values.turns as string, "turns", 1, long ? longScene.turns : 60);
  const capUsd = Number(values["cap-usd"] ?? "0.5");
  if (!(capUsd >= 0 && capUsd <= 20)) throw new Error("--cap-usd must be in [0, 20]");
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const seats = personas.map((persona, i) => {
    const { id, name, job, stats, trainedSkills } = players[i];
    return { id, name, job, persona, sheet: table?.starter(id, name, job) ?? { stats, trainedSkills } };
  });
  const game: Game = {
    source: "devin-human-gm", scenario: long ? longScene.id : `${campaign.id}/${topologyId}`,
    provenance: long ? longScene.provenance : `Public kit ${campaign.title}`,
    kit: { id: campaign.id, title: campaign.title, path: kitPath ?? null,
      sha256: createHash("sha256").update(kitPath ? readFileSync(kitPath) : JSON.stringify(campaign)).digest("hex") },
    topologyId, seed: values.seed === undefined ? longScene.seed : integer(values.seed as string, "seed", 0, 2 ** 31),
    turns, sessionBreaks: long ? [...sessionBreaks] : [], scripted, capUsd, spentUsd: 0,
    seats, turn: 0, rolls: 0, pending: [], finished: false,
  };
  save(files(dir).game, game);
  save(files(dir).module, campaign);
  writeFileSync(files(dir).transcript, "", { mode: 0o600 });
  console.log(`Table ready in ${dir}. Module: ${files(dir).module} (topology ${topologyId}). Seats:`);
  for (const seat of seats) console.log(`  ${seat.id} ${seat.name} (${seat.job}, ${seat.persona}) ${JSON.stringify(seat.sheet)}`);
  const topology = campaign.kit.topologies.find(({ id }) => id === topologyId)!;
  const endings = topology.scenes.filter(({ terminal }) => terminal).map(({ id }) => id);
  if (endings.length) console.log(`The adventure ends when the party enters ${endings.join(" or ")}: narrate that beat with "end": true.`);
  console.log("Turn 0: no player has spoken yet. Narrate the opening with `narrate`.");
}

function roll(dir: string, values: Record<string, string | boolean | undefined>) {
  const game = load(dir);
  if (game.finished) throw new Error("The game is over.");
  const seat = game.seats.find(({ id }) => id === values.actor);
  if (!seat || typeof values.check !== "string" || !values.check.trim()) throw new Error(usage);
  const bonus = integer(values.bonus as string, "bonus", -10, 20);
  const dc = integer(values.dc as string, "dc", 1, 40);
  const die = d20(game.seed, game.rolls++);
  const total = die + bonus;
  const line: GmLine = { turn: game.turn, kind: "roll", seat: seat.id, speaker: seat.name, check: values.check.trim(),
    d20: die, bonus, total, dc, success: total >= dc, ...(typeof values.why === "string" && { why: values.why }) };
  append(dir, line);
  save(files(dir).game, game);
  console.log(`${seat.name} · ${line.check}: d20 ${die} ${bonus < 0 ? "-" : "+"} ${Math.abs(bonus)} = ${total} vs CD ${dc} → ${line.success ? "éxito" : "fallo"}`);
}

async function nextInputs(lines: GmLine[], game: Game, turn: number): Promise<{ seat: string; text: string }[]> {
  if (game.scripted) {
    const beat = longScene.scripted[turn - 1];
    return game.seats.map(({ id }, i) => ({ seat: id, text: beat?.[i] ?? "Paso." }));
  }
  const remaining = game.capUsd - game.spentUsd;
  if (remaining <= 0) throw new Error(`Spend cap reached (USD ${game.spentUsd.toFixed(4)} of ${game.capUsd}).`);
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  const budget = new EvalBudget(remaining);
  const model = openai(key, terra, "medium", budget.intercept("player", terra));
  const opening = lines.find((line) => line.kind === "gm");
  const recent = lines.slice(-14).map((line) => line.kind === "gm" ? { speaker: "DM", text: line.narration }
    : line.kind === "roll" ? { speaker: "Dados", text: `${line.speaker} · ${line.check}: ${line.total} vs CD ${line.dc} (${line.success ? "éxito" : "fallo"})` }
    : line.kind === "player" ? { speaker: line.speaker, text: line.text } : { speaker: "Mesa", text: line.text });
  try {
    return await Promise.all(game.seats.map(async (seat) => {
      const reply = await model.generate(
        `Sos ${seat.name}, una persona jugando rol. ${personaStyles[seat.persona]}
Contestá en español rioplatense con una sola intención o pregunta, en una o dos frases, sin inventar resultados.
Elegí qué hacer según lo que viste y tu personaje. No conocés la historia preparada. Podés negociar, dudar, pasar o preguntar.`,
        [{ role: "user", text: JSON.stringify({
          opening: opening?.kind === "gm" ? opening.narration : undefined, recent,
          ownSheet: { name: seat.name, job: seat.job, sheet: seat.sheet },
          companions: game.seats.filter(({ id }) => id !== seat.id).map(({ name, job }) => ({ name, job })),
        }) }], [],
      );
      const text = reply.text?.trim();
      if (!text) throw new Error(`No action from ${seat.name}`);
      return { seat: seat.id, text: text.slice(0, 1000) };
    }));
  } finally {
    game.spentUsd += budget.report().estimatedUsd + budget.report().unconfirmedUsd;
  }
}

async function narrate(dir: string, values: Record<string, string | boolean | undefined>) {
  const game = load(dir);
  if (game.finished) throw new Error("The game is over.");
  if (typeof values.file !== "string") throw new Error(usage);
  const beat = JSON.parse(readFileSync(values.file, "utf8")) as { narration?: unknown; notes?: unknown; end?: unknown };
  if (typeof beat.narration !== "string" || !beat.narration.trim() || (beat.notes !== undefined && typeof beat.notes !== "string")) {
    throw new Error("The beat needs a non-empty \"narration\" string and an optional \"notes\" string.");
  }
  const end = beat.end === true || game.turn >= game.turns;
  const told: GmLine[] = [{ turn: game.turn, kind: "gm", narration: beat.narration.trim(), notes: String(beat.notes ?? "").trim(), ...(end && { end: true }) }];
  if (end) {
    append(dir, told[0]);
    game.finished = true;
    game.pending = [];
    save(files(dir).game, game);
    console.log(`Game over after ${game.turn} turns. Transcript: ${files(dir).transcript}`);
    return;
  }
  const sessionBreak = game.sessionBreaks.includes(game.turn);
  if (sessionBreak) told.push({ turn: game.turn, kind: "table", text: "Fin de la sesión. La mesa vuelve otro día." });
  // Players answer before anything is recorded, so a failed call (spend cap, provider error) leaves the turn to retry as is.
  let pending: Game["pending"];
  try {
    pending = await nextInputs([...readTranscript(dir), ...told], game, game.turn + 1);
  } finally {
    save(files(dir).game, game);
  }
  for (const line of told) append(dir, line);
  if (sessionBreak) console.log("— Session break: the table stops here and meets again; open the next turn as a new session would. —");
  game.turn++;
  game.pending = pending;
  for (const { seat, text } of pending) {
    const { name } = game.seats.find(({ id }) => id === seat)!;
    append(dir, { turn: game.turn, kind: "player", seat, speaker: name, text });
  }
  save(files(dir).game, game);
  show(dir);
}

function show(dir: string) {
  const game = load(dir);
  console.log(`Turn ${game.turn}/${game.turns}${game.finished ? " (finished)" : ""} · player spend USD ${game.spentUsd.toFixed(4)} of ${game.capUsd}`);
  for (const { seat, text } of game.pending) console.log(`  ${game.seats.find(({ id }) => id === seat)!.name} (${seat}): ${text}`);
}

async function main() {
  const [command, dir, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: {
    "long-horizon": { type: "boolean" }, kit: { type: "string" }, topology: { type: "string" }, personas: { type: "string" },
    turns: { type: "string" }, seed: { type: "string" }, "cap-usd": { type: "string" },
    actor: { type: "string" }, check: { type: "string" }, bonus: { type: "string" }, dc: { type: "string" }, why: { type: "string" },
    file: { type: "string" },
  } });
  if (!dir) throw new Error(usage);
  if (command === "start") start(dir, values);
  else if (command === "roll") roll(dir, values);
  else if (command === "narrate") await narrate(dir, values);
  else if (command === "show") show(dir);
  else throw new Error(usage);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
