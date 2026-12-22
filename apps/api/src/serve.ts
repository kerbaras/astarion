import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { z } from "zod";
import { GameError, MultiplayerGame } from "@astarion/chatroom/multiplayer";
import type { Audit, Room } from "@astarion/chatroom/multiplayer";
import type { DmContextSystemOption } from "@astarion/brain/context";
import type { RulesSearch } from "@astarion/brain/rules-index";
import type { DmModel } from "@astarion/brain";
import { createNarrationAudio } from "@astarion/voices/narration-audio";
import { providerAccess } from "@astarion/sdk/gateway";
import { log, structuredLogs } from "@astarion/sdk/log";
import { actionText, tableMessage, tableTurn } from "@astarion/chatroom/table-protocol";
import { gamePage, gameScript } from "./web.js";
import { mesaAssets, playerPage } from "./mesa-assets.js";
import { gameLink } from "./game-link.js";
import { checkoutGames, gameFile } from "./postgres-storage.js";
import { accountsFromEnv } from "./accounts.js";
import type { Account, Accounts } from "./accounts.js";
import { loadDemoKitCampaign } from "@astarion/brain/text-session";
import { loadExternalKit } from "@astarion/brain/kit";
import { openSeatRevocations } from "@astarion/chatroom/seat-revocations";
import type { PostgresGameStore } from "@astarion/store/postgres";
import { EvalStop } from "@astarion/brain/request-budget";
import { audioExtension, maxAudioBytes } from "@astarion/voices/speech";
import type { Transcriber } from "@astarion/voices/speech";
import type { TerminalReward } from "@astarion/brain/terminal-reward";
import { manualSections } from "@astarion/brain/manuals";
import { ManualLibrary } from "./manuals.js";

const help = `Astarion multiplayer playtest

Host: POST /games with {"size":3} (2–4, default 3) and Authorization: Bearer $HOST_TOKEN.
New games use runtime 2 with the canon-demo adventure kit; add "runtime":1 for the legacy runtime.
Share only the returned gameId, not the host token.
Players set BASE to this URL and GAME to the gameId supplied by your host.

  curl -s "$BASE/games/$GAME/join" -H 'Content-Type: application/json' \\
    -d '{"name":"Mira","job":"sanador","gender":"femenino"}'
  curl -s "$BASE/games/$GAME?after=0&afterRoll=0&afterAction=0" -H "Authorization: Bearer $TOKEN"
  curl -s "$BASE/games/$GAME/actions" -H "Authorization: Bearer $TOKEN" \\
    -H 'Content-Type: application/json' -d '{"turn":1,"text":"Busco huellas en el sendero."}'

Choose guerrero, asesino, mago or sanador (optional gender: femenino, masculino or neutro). Keep your token private; it lets you act as your playerId.
Poll every 2–5 seconds with after set to the last cursor you received (initially 0).
Seat polls include panels.scene and panels.sheet with visible scene information and your own sheet.
turnOrder.text shows who acts now, who's next, and the initiative order.
rollResults contains recorded rolls and outcomes; pass the last rollCursor as afterRoll (initially 0).
Use actionCursor as afterAction to receive only new confirmed submissions.
Pass the last version as since to hold the poll until something you see changes (up to 25 seconds) instead of polling on a timer.
POST /games/$GAME/messages accepts action, roll, query and ready envelopes with your seat token.
Send {"kind":"action","turn":1,"inputId":"your-unique-id","text":"Escucho."}; use ready to pass,
or roll with the pending rollId and optional answer (omit it for a table roll).
Send {"kind":"query","turn":1,"text":"¿Cuántos PV tengo?"} for a private HTTP 200 reply
with kind, current turn and answer. Queries work outside your turn and do not submit an action.
POST /games/$GAME/transcribe with a held voice clip (audio/webm, ogg, mp4, mpeg or wav; up to 4 MB) and your token
returns {"text":"..."} to send as your action; the audio is transcribed in memory and never stored.
POST /games/$GAME/activity with {"activity":"typing"|"talking"|"idle"} and your token while you compose;
outside combat the narrator waits for you before closing a burst of table talk (at most 20 seconds).
Clients that play the narration post {"listening":"playing"} every few seconds while it plays, then "heard" or "off";
outside combat the story waits until everyone listening has heard the last narration (at most 60 seconds).
POST /games/$GAME/recovery with {} and your token; redeem its one-time code at /recover with {"code":"..."}.
Hosts can POST /games/$GAME/close with the host token to close a lobby without deleting replay.
Hosts can POST /games/$GAME/pause and /games/$GAME/resume with the host token to freeze and rearm a waiting round. A round already resolving cannot be paused.
Once the lobby fills, submit one action for your playerId if it appears in eligible but not in submitted.
Use the current turn from state, not the example's turn. An accepted action returns HTTP 202.
Supply an optional commandId (1–128 URL-safe characters) to safely retry the same action.
In exploration, the first action starts the deadline; the DM resolves all submitted actions
in one shared scene when everyone acts or time runs out. Hostile actions in this scene start
combat and resolve before the regular initiative turns.
In combat, only the active player submits; missed turns are passed, and the DM plays monsters.
If phase is retryable, a joined player can POST /games/$GAME/retry with {"turn":1}
(use the current turn) and their Bearer token when unpaused, or the host can POST /games/$GAME/retry
with the host token to unpause and retry canon-safely (narration-only when mechanics already committed). Do not resubmit the stored actions.
Follow the roll prompt: for roll(1d20 + 3 (FUE)), a die showing 14 means "/tirar 17".
When keeping the highest or lowest die, enter each die separately, without modifiers (e.g. "/tirar 8 14").
Submit "/tirar" alone to let the table roll; pendingRolls lists your open rolls. A missed turn cancels its roll.
deadline is Unix time in milliseconds or null. Stop when phase is finished.
Games resume from SQLite after a restart; the host keeps a separate transcript log. Narration is in Spanish.
`;

const createInput = z.strictObject({
  size: z.int().min(2).max(4).default(3),
  open: z.boolean().optional(),
  runtime: z.union([z.literal(1), z.literal(2)]).optional(),
  topologyId: z.string().regex(/^[a-z][a-z0-9_-]*$/).optional(),
});
const joinInput = z.strictObject({
  name: z.string().trim().normalize("NFC").min(1).max(32).regex(/^[\p{L}][\p{L}\p{M}\p{N} '-]*$/u),
  job: z.enum(["guerrero", "asesino", "mago", "sanador"]),
  gender: z.enum(["femenino", "masculino", "neutro"]).optional(),
});
const actionInput = z.strictObject({
  turn: tableTurn, text: actionText,
  commandId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_:-]+$/).optional(),
});
const retryInput = z.strictObject({ turn: tableTurn });
/** `phase: "lobby"` closes the table only if it has not started since the owner saw it. */
const closeInput = z.strictObject({ phase: z.literal("lobby").optional() });
/** A table a signed-in account opens: its seats, an optional password and a story kit; the host's models play it. */
const roomInput = z.strictObject({
  size: z.int().min(2).max(4).default(4),
  // Players send it in a header, which carries Latin-1 without surrounding spaces: no emoji, no spaces at either end.
  password: z.string().transform((value) => value.normalize("NFC")).pipe(
    z.string().min(8).max(128).regex(/^[\x21-\x7E\xA1-\xFF](?:[\x20-\x7E\xA0-\xFF]*[\x21-\x7E\xA1-\xFF])?$/)).optional(),
  kit: z.string().regex(/^[a-z][a-z0-9_-]*$/).max(64).optional(),
});
const activityInput = z.union([
  z.strictObject({ activity: z.enum(["typing", "talking", "idle"]) }),
  z.strictObject({ listening: z.enum(["playing", "heard", "off"]) }),
]);
const recoveryInput = z.strictObject({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const seatInput = recoveryInput.extend({ character: joinInput.optional() });
const manualPath = /^\/manuals(?:\/([a-z0-9][a-z0-9-]{0,47}))?$/;
const gamePath = /^\/games\/(game_[a-f0-9]{32})(?:\/(join|seat|me|start|actions|retry|lobby|messages|recovery|recover|close|pause|resume|transcribe|narration-audio|activity))?$/;
const bearer = (request: IncomingMessage) => /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
const digest = (value: string) => createHash("sha256").update(value).digest();
/** Open tables one host keeps at once, and per account that opened them. */
const maxOpenGames = 8;
const maxOpenRoomsPerAccount = 3;

/** A table password: what the device types is checked once, then a cookie carries `proof` so it is not typed again. */
type PasswordGate = { matches(password: string): Promise<boolean>; proof: Buffer };

function passwordGate(hash: Buffer, check: (password: string) => Buffer | Promise<Buffer>): PasswordGate {
  // A typed password is checked with scrypt once; repeats of the one that matched compare a SHA-256 digest.
  let accepted: Buffer | undefined;
  return {
    async matches(password) {
      const typed = digest(password);
      if (accepted && timingSafeEqual(accepted, typed)) return true;
      if (!timingSafeEqual(hash, await check(password))) return false;
      accepted = typed;
      return true;
    },
    proof: createHmac("sha256", hash).update("astarion-table-password").digest(),
  };
}

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
/** Off the event loop: a run of wrong guesses at one table never stalls the others. */
const scryptKey = (password: string, salt: Buffer) => scryptAsync(password.normalize("NFC"), salt, 32);

export async function roomPassword(password: string): Promise<NonNullable<Room["password"]>> {
  const salt = randomBytes(16);
  return { salt: salt.toString("base64url"), hash: (await scryptKey(password, salt)).toString("base64url") };
}

/** The device's seat token, so a reload or another tab on the same browser sits back down as the same character. */
const seatCookie = "astarion_seat";
/** Proof that this device typed the table password, so it is asked only once. */
const passwordCookie = "astarion_password";
const cookieLifetimeSeconds = 30 * 24 * 60 * 60;

function cookie(request: IncomingMessage, name: string) {
  for (const pair of (request.headers.cookie ?? "").split(";")) {
    const split = pair.indexOf("=");
    if (split > 0 && pair.slice(0, split).trim() === name) return pair.slice(split + 1).trim();
  }
  return undefined;
}

/** HttpOnly, same-site only and scoped to one game's API, so neither page scripts nor other games ever see it. */
function setCookie(request: IncomingMessage, response: ServerResponse, gameId: string, name: string, value: string | null) {
  const secure = request.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  response.appendHeader("set-cookie", `${name}=${value ?? ""}; Path=/games/${gameId}; Max-Age=${
    value === null ? 0 : cookieLifetimeSeconds}; HttpOnly; SameSite=Strict${secure}`);
}

/** The host-wide `ASTARION_GAME_PASSWORD`, which every table without its own setting asks for. */
function hostPasswordGate(password: string) {
  return passwordGate(digest(password), digest);
}

function roomPasswordGate({ salt, hash }: NonNullable<Room["password"]>) {
  const key = Buffer.from(salt, "base64url");
  return passwordGate(Buffer.from(hash, "base64url"), (password) => scryptKey(password, key));
}

function sendWeb(response: ServerResponse, type: string, content: string) {
  response.writeHead(200, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  response.end(content);
}

/** Parses a JSON request body; a route with only optional fields passes `empty` to accept a bodyless POST. */
async function body<S extends z.ZodType>(request: IncomingMessage, schema: S, empty?: z.input<S>): Promise<z.output<S>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) throw new GameError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  let raw: unknown = empty;
  if (text || empty === undefined) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new GameError(400, "Supply a JSON request body.");
    }
  }
  const result = schema.safeParse(raw);
  if (!result.success) throw new GameError(400, "Invalid fields; see GET / for the request format.");
  return result.data;
}

/** Where an imported manual belongs: its system, a title for citations and, for the host, the account it is for. */
const manualQuery = z.strictObject({
  system: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/).default("dnd5e"),
  title: z.string().trim().min(1).max(120),
  owner: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
});
const maxManualBytes = 8 * 1024 * 1024;
const maxManualSections = 20_000;
const maxManualsPerAccount = 20;

/** A manual's UTF-8 text, as Markdown or as plain text (`pdftotext` output keeps its pages). */
async function manualBody(request: IncomingMessage) {
  const type = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "text/markdown" && type !== "text/plain") throw new GameError(415, "Send the manual as text/markdown or text/plain.");
  const format = type === "text/markdown" ? "markdown" : "plain";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxManualBytes) throw new GameError(413, "The manual is larger than 8 MB.");
    chunks.push(chunk);
  }
  try {
    return { format, text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) } as const;
  } catch {
    throw new GameError(400, "The manual must be UTF-8 text.");
  }
}

async function audioBody(request: IncomingMessage) {
  const type = request.headers["content-type"];
  if (!audioExtension(type)) throw new GameError(415, "Send the recording as audio/webm, ogg, mp4, mpeg or wav.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxAudioBytes) throw new GameError(413, "La grabación es demasiado larga.");
    chunks.push(chunk);
  }
  if (!size) throw new GameError(400, "La grabación está vacía.");
  return new Blob([new Uint8Array(Buffer.concat(chunks))], { type });
}

/** A state poll that passes the `version` it last saw is held until something that seat sees changes, or this long. */
const stateHoldMs = 25_000;
const stateRecheckMs = 1_000;

/** Fingerprint of a state poll without its cursor-relative deltas, which only grow when the cursors move. */
function stateVersion({ narration: _narration, actions: _actions, rollResults: _rollResults, ...view }:
  { narration: unknown[]; actions: unknown[]; rollResults: unknown[] }) {
  return createHash("sha256").update(JSON.stringify(view)).digest("base64url").slice(0, 22);
}

function writeJson(response: ServerResponse, status: number, data: unknown) {
  const plain = typeof data === "string";
  response.writeHead(status, {
    "content-type": plain ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(plain ? data : JSON.stringify(data));
}

export function fileAudit(path: string): Audit {
  return (event) => appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n", { mode: 0o600 });
}

function lockDataDir(dataDir: string) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(dataDir, ".host.lock"));
  try {
    // Keep the transaction open for the host's lifetime; SQLite releases the lock on process exit.
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) {
      throw new Error(`Hosted data directory is already in use: ${dataDir}`, { cause: error });
    }
    throw error;
  }
}

type HostRunOptions = { pauseReason?: () => string | undefined; checkpointsDir?: string; strictNarration?: boolean;
  terminalReward?: TerminalReward; transcribe?: Transcriber; contextSystem?: DmContextSystemOption; narratorVoiceId?: string;
  rulesSearch?: RulesSearch };

export function createGameServer(model: DmModel, options: HostRunOptions & {
  audit: Audit; seed?: number; timeoutMs: number; hostToken: string; dataDir: string; manualRolls?: boolean;
  gamePassword?: string; defaultRuntime?: 1 | 2; kitCampaign?: CampaignPackageV2; mesaDir?: string; resumeGame?: string;
  narrationAudio?: ReturnType<typeof createNarrationAudio>;
  /** Copies every game write to Postgres; API answers wait until what they show is stored. */
  storage?: Pick<PostgresGameStore, "mirrorGame" | "mirrorSeatRevisions" | "flushed">;
  /** Serve the player pages and remember devices with cookies; a password, when set, is asked once per device. */
  web?: boolean;
  /** Clerk sign-in: signed-in accounts open their own tables and sit at them from any device. */
  accounts?: Accounts;
  /** The story kits an account can open a table with, the default first; the demo kit when none is given. */
  kits?: CampaignPackageV2[];
  /** The director and narrator every table plays with, as the host labels them. */
  models?: Room["models"];
  /** Manuals accounts import for their own tables; with the host token, for an account named by `?owner=`. */
  manuals?: ManualLibrary;
}) {
  const web = options.web ?? false;
  const { accounts } = options;
  if (accounts && !(web && options.mesaDir)) throw new Error("El inicio de sesión necesita la Mesa (ASTARION_MESA_DIR).");
  const mesa = web && options.mesaDir ? mesaAssets(options.mesaDir, accounts) : undefined;
  const canShowAssets = Boolean(mesa);
  const hostPassword = options.gamePassword === undefined ? undefined : hostPasswordGate(options.gamePassword);
  const roomGates = new Map<string, PasswordGate>();
  /** The password a table asks for: its own when an account opened it, otherwise the host-wide one. */
  const gateFor = (gameId: string, game: MultiplayerGame | undefined) => {
    const password = game?.room?.password;
    if (!game?.room) return hostPassword;
    if (!password) return undefined;
    let gate = roomGates.get(gameId);
    if (!gate) roomGates.set(gameId, gate = roomPasswordGate(password));
    return gate;
  };
  const knowsPassword = (request: IncomingMessage, gate: PasswordGate) => {
    const proof = cookie(request, passwordCookie);
    return Boolean(proof && /^[A-Za-z0-9_-]{43}$/.test(proof) && timingSafeEqual(gate.proof, Buffer.from(proof, "base64url")));
  };
  const kits = options.kits?.length ? options.kits : [options.kitCampaign ?? loadDemoKitCampaign()];
  const models = options.models ?? { director: "predeterminado", narrator: "predeterminado" };
  /** The signed-in account a Clerk session token names; tables that belong to accounts answer nobody else. */
  const signedIn = async (request: IncomingMessage): Promise<Account> => {
    const token = bearer(request);
    const account = accounts && token && await accounts.verify(token);
    if (!account) throw new GameError(401, "Iniciá sesión para entrar a esta mesa.", "sign_in");
    return account;
  };
  const hostDigest = digest(options.hostToken);
  const isHost = (token: string | undefined) => token !== undefined && timingSafeEqual(hostDigest, digest(token));
  /** The account whose manuals a request reads or writes: the signed-in one, or for the host the one it names. */
  const manualOwner = async (request: IncomingMessage, owner: string | undefined) => {
    if (!isHost(bearer(request))) return (await signedIn(request)).id;
    if (owner === undefined) throw new GameError(400, "Name the account with ?owner=.");
    return owner;
  };
  async function manualRoute(request: IncomingMessage, url: URL, id: string | undefined, method: string | undefined, library: ManualLibrary) {
    const query = manualQuery.partial({ title: true }).safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) throw new GameError(400, "Invalid manual fields: system, title, owner.");
    const owner = await manualOwner(request, query.data.owner);
    if (id === undefined) {
      if (method === "GET") return { status: 200, data: { manuals: library.list(owner) } };
      return undefined;
    }
    if (method === "PUT") {
      const { system, title } = query.data;
      if (title === undefined) throw new GameError(400, "Name the manual with ?title=.");
      const shelved = library.list(owner);
      if (shelved.length >= maxManualsPerAccount && !shelved.some((manual) => manual.id === id)) {
        throw new GameError(409, `An account keeps at most ${maxManualsPerAccount} manuals; remove one first.`);
      }
      const { format, text } = await manualBody(request);
      const sections = manualSections(id, title, text, format);
      if (!sections.length) throw new GameError(400, "The manual has no text.");
      if (sections.length > maxManualSections) throw new GameError(413, `The manual has more than ${maxManualSections} sections.`);
      const manual = library.put(owner, { id, system, title, importedAt: new Date().toISOString(), sections });
      audit({ event: "manual_imported", manual: id, system, sections: sections.length });
      return { status: 200, data: manual };
    }
    if (method === "DELETE") {
      if (!library.remove(owner, id)) throw new GameError(404, "No manual with that id.");
      audit({ event: "manual_removed", manual: id });
      return { status: 200, data: { removed: id } };
    }
    return undefined;
  }
  const games = new Map<string, MultiplayerGame>();
  let auditWarning = false;
  const audit: Audit = (event) => {
    try {
      options.audit(event);
    } catch {
      if (!auditWarning) console.warn("Astarion could not write to the audit log.");
      auditWarning = true;
    }
  };
  const { storage } = options;
  const mirror = (gameId: string) => storage && ((db: DatabaseSync, created: boolean) => storage.mirrorGame(gameId, db, { created }));
  const lock = lockDataDir(options.dataDir);
  let seatRevocations: ReturnType<typeof openSeatRevocations> | undefined;
  try {
    seatRevocations = openSeatRevocations(options.dataDir, storage && ((db) => storage.mirrorSeatRevisions(db)));
    for (const file of readdirSync(options.dataDir, { withFileTypes: true })) {
      const match = gameFile.exec(file.name);
      if (!file.isFile() || !match) continue;
      const [, gameId] = match;
      try {
        const game = new MultiplayerGame(model, gameId, join(options.dataDir, file.name), audit, undefined,
          { ...options, seatRevocations, canShowAssets, mirror: mirror(gameId) });
        games.set(gameId, game);
      } catch {
        const game = games.get(gameId);
        if (game) void game.close().catch(() => {});
        games.delete(gameId);
        console.warn(`Astarion could not restore ${gameId} from SQLite.`);
      }
    }
    if (options.resumeGame) {
      const game = games.get(options.resumeGame);
      if (!game) throw new Error(`No se encontró la partida ${options.resumeGame}.`);
      if (!mesa && game.seatInvites().length) {
        throw new Error("--resume-game requiere ASTARION_MESA_DIR para una mesa con enlaces de asiento.");
      }
    }
    for (const [gameId, game] of games) {
      try {
        game.resume();
      } catch {
        void game.close().catch(() => {});
        games.delete(gameId);
        console.warn(`Astarion could not restore ${gameId} from SQLite.`);
      }
    }
  } catch (error) {
    for (const game of games.values()) void game.close().catch(() => {});
    void seatRevocations?.close().catch(() => {});
    lock.close();
    throw error;
  }
  function createLobby(size: number, runtime: 1 | 2 = options.defaultRuntime ?? 2, topologyId?: string, seatInvites = false,
    openSeats = false, room?: { settings: Room; kit: CampaignPackageV2 }) {
    if (runtime === 1 && topologyId !== undefined) {
      throw new GameError(400, "topologyId is only supported for runtime 2.");
    }
    const gameId = `game_${randomBytes(16).toString("hex")}`;
    const path = join(options.dataDir, `${gameId}.sqlite`);
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    const game = new MultiplayerGame(model, gameId, path, audit, {
      seed: options.seed ?? randomInt(2 ** 48 - 1), size, timeoutMs: options.timeoutMs, manualRolls: options.manualRolls ?? false,
      runtime, seatInvites, openSeats, ...(topologyId !== undefined && { topologyId }),
      ...(room ? { room: room.settings, kitCampaign: room.kit } : runtime === 2 && options.kitCampaign && { kitCampaign: options.kitCampaign }),
    }, { ...options, seatRevocations, canShowAssets, mirror: mirror(gameId) });
    games.set(gameId, game);
    return { gameId, size, runtime };
  }
  const openGames = () => [...games.values()].filter((game) => !game.finished);
  const gameLimit = () => new GameError(503, "El servidor llegó a su límite de mesas abiertas. Probá de nuevo en un rato.", "game_limit");
  /** A table this account opened or sits at, as its lists show it. */
  const roomSummary = (game: MultiplayerGame, room: Room, account: Account) => ({
    gameId: game.id, link: gameLink(game.id), kit: room.kit, models: room.models, phase: game.lobby().phase, ...game.seats(),
    owner: room.ownerId === account.id, seated: game.accountSeat(account.id) !== null, password: Boolean(room.password),
    createdAt: new Date(room.createdAt).toISOString(),
  });
  async function openRoom(request: IncomingMessage) {
    const account = await signedIn(request);
    const { size, password, kit: kitId } = await body(request, roomInput);
    const kit = kitId === undefined ? kits[0] : kits.find(({ id }) => id === kitId);
    if (!kit) throw new GameError(400, "Esa historia no está disponible en este servidor.", "unknown_kit");
    const checkLimits = () => {
      const open = openGames();
      if (open.filter((game) => game.room?.ownerId === account.id).length >= maxOpenRoomsPerAccount) {
        throw new GameError(429, `Ya tenés ${maxOpenRoomsPerAccount} mesas abiertas. Cerrá una antes de abrir otra.`, "room_limit");
      }
      if (open.length >= maxOpenGames) throw gameLimit();
    };
    // Checked before hashing, so a refused request costs no scrypt, and again after, since other tables may open meanwhile.
    checkLimits();
    const hashed = password === undefined ? undefined : await roomPassword(password);
    checkLimits();
    const settings: Room = {
      ownerId: account.id, createdAt: Date.now(), kit: { id: kit.id, title: kit.title }, models,
      ...(hashed && { password: hashed }),
    };
    const { gameId } = createLobby(size, 2, undefined, false, true, { settings, kit });
    audit({ event: "room_opened", gameId, kit: kit.id, size, password: password !== undefined });
    return roomSummary(games.get(gameId)!, settings, account);
  }
  const stopping = new AbortController();
  const server = createServer(async (request, response) => {
    const method = request.method;
    const started = performance.now();
    let route = "unknown";
    let gameId: string | undefined;
    let auditRequest = !web;
    let reply: Parameters<typeof writeJson> | undefined;
    const send = (...answer: Parameters<typeof writeJson>) => { reply = answer; };
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (web && method === "GET") {
        const play = playerPage.test(url.pathname);
        if (accounts && url.pathname === "/kits") {
          route = "kits";
          await signedIn(request);
          return send(response, 200, { kits: kits.map(({ id, title }) => ({ id, title })), models });
        }
        if (mesa?.(url.pathname, response)) return;
        if (play) return sendWeb(response, "text/html", gamePage);
        if (url.pathname === "/app.js") return sendWeb(response, "text/javascript", gameScript);
      }
      const manual = options.manuals && manualPath.exec(url.pathname);
      if (manual) {
        route = "manuals";
        const answer = await manualRoute(request, url, manual[1], method, options.manuals!);
        if (answer) return send(response, answer.status, answer.data);
      }
      if (!web && url.pathname === "/") {
        route = "help";
        if (method === "GET") return send(response, 200, help);
      }
      if (url.pathname === "/games") {
        route = "create";
        if (method === "GET" && accounts) {
          route = "rooms";
          const account = await signedIn(request);
          const rooms = [...games.values()].flatMap((game) => {
            const { room } = game;
            return room && !game.finished && (room.ownerId === account.id || game.accountSeat(account.id))
              ? [roomSummary(game, room, account)] : [];
          });
          return send(response, 200, { rooms: rooms.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
        }
        if (method === "POST") {
          if (accounts && !isHost(bearer(request))) {
            const room = await openRoom(request);
            gameId = room.gameId;
            return send(response, 201, room);
          }
          if (!isHost(bearer(request))) {
            throw new GameError(401, "Supply the host token as a Bearer credential.");
          }
          const { size, runtime, topologyId, open } = await body(request, createInput);
          if (openGames().length >= maxOpenGames) throw gameLimit();
          const lobby = createLobby(size, runtime, topologyId, false, open);
          gameId = lobby.gameId;
          return send(response, 201, lobby);
        }
      }
      const match = gamePath.exec(url.pathname);
      if (match) {
        route = match[2] ?? "state";
        const game = games.get(match[1]);
        const room = game?.room;
        const deviceSeat = web && !room ? cookie(request, seatCookie) : undefined;
        const host = isHost(bearer(request) ?? deviceSeat);
        // At an account's table the signed-in account is the seat: its Clerk session token stands in for the seat token.
        const account = room && !host ? await signedIn(request) : undefined;
        const token = account ? game!.accountSeat(account.id)?.token : bearer(request) ?? deviceSeat;
        const owner = account !== undefined && account.id === room?.ownerId;
        // The account that opened a table may close its lobby too, which frees one of its open tables.
        const hostOnlyCommand = method === "POST" && ((route === "close" && !owner) || route === "pause" || route === "resume");
        const hostRetry = method === "POST" && route === "retry" && host;
        if (hostOnlyCommand && !host) {
          throw new GameError(401, "Supply the host token as a Bearer credential.");
        }
        const gate = gateFor(match[1], game);
        if (gate && !hostOnlyCommand && !hostRetry && !owner) {
          const password = request.headers["x-astarion-password"];
          const typed = typeof password === "string" && password !== "";
          if (typed ? !(await gate.matches(password)) : !knowsPassword(request, gate)) {
            throw new GameError(401, "Contraseña de la mesa incorrecta.", "invalid_password");
          }
          if (typed && web) setCookie(request, response, match[1], passwordCookie, gate.proof.toString("base64url"));
        }
        auditRequest = true;
        gameId = match[1];
        const seatGameId = gameId;
        /** Seats this device: the API answers the seat as before and the cookie keeps it across reloads. */
        const seated = <T extends { token: string } | null>(seat: T) => {
          if (web && seat && !room) setCookie(request, response, seatGameId, seatCookie, seat.token);
          return seat;
        };
        if (!game) throw new GameError(404, "Game not found.");
        if (room && (route === "recovery" || route === "recover" || route === "seat")) {
          throw new GameError(409, "Esta mesa usa cuentas: entrá con tu cuenta desde cualquier dispositivo.", "sign_in_table");
        }
        if (route === "lobby" && method === "GET") return send(response, 200, game.lobby());
        if (route === "state" && method === "GET") {
          const after = url.searchParams.get("after") ?? "0";
          const cursor = Number(after);
          if (!/^\d+$/.test(after) || !Number.isSafeInteger(cursor)) throw new GameError(400, "Invalid after cursor.");
          const afterRoll = url.searchParams.get("afterRoll") ?? "0";
          const rollCursor = Number(afterRoll);
          if (!/^\d+$/.test(afterRoll) || !Number.isSafeInteger(rollCursor)) throw new GameError(400, "Invalid afterRoll cursor.");
          const afterAction = url.searchParams.get("afterAction") ?? "0";
          const actionCursor = Number(afterAction);
          if (!/^\d+$/.test(afterAction) || !Number.isSafeInteger(actionCursor)) throw new GameError(400, "Invalid afterAction cursor.");
          const since = url.searchParams.get("since");
          const read = () => {
            const state = host ? game.state(cursor, rollCursor, actionCursor, null)
              : game.playerState(cursor, rollCursor, actionCursor, token, Boolean(options.narrationAudio));
            const pauseReason = options.pauseReason?.();
            const speech = Boolean(options.transcribe) && !host;
            const view = pauseReason && state.phase !== "finished"
              ? { ...state, speech, pauseReason, deadline: null, canAct: false, canAside: false } : { ...state, speech };
            return { ...view, version: stateVersion(view) };
          };
          let state = read();
          if (since) {
            let open = true;
            response.once("close", () => { open = false; });
            const until = Date.now() + stateHoldMs;
            while (open && !stopping.signal.aborted && Date.now() < until && state.version === since
              && !state.narration.length && !state.actions.length && !state.rollResults.length) {
              await delay(stateRecheckMs, undefined, { signal: stopping.signal }).catch(() => {});
              state = read();
            }
            if (!open) {
              auditRequest = false;
              return;
            }
            // A poll released by shutdown closes its connection, or the client's next poll would keep the host open.
            if (stopping.signal.aborted) response.shouldKeepAlive = false;
          }
          return send(response, 200, state);
        }
        if (route === "narration-audio" && method === "GET") {
          const cursor = Number(url.searchParams.get("cursor"));
          const segment = Number(url.searchParams.get("segment") ?? NaN);
          if (!Number.isSafeInteger(cursor) || cursor < 1 || !Number.isSafeInteger(segment) || segment < 0) {
            throw new GameError(400, "Invalid narration cursor or segment.");
          }
          const part = game.narrationAudio(token, cursor, segment);
          if (!options.narrationAudio || !part) throw new GameError(404, "Narration audio is unavailable.");
          const clip = await options.narrationAudio(part.voice, part.text, part);
          if (!clip) throw new GameError(503, "Narration audio is unavailable.");
          response.writeHead(200, { "content-type": "audio/mpeg", "cache-control": "no-store", "x-content-type-options": "nosniff",
            ...(part.delivery && { "x-narration-delivery": part.delivery }) });
          return response.end(clip);
        }
        if (route === "join" && method === "POST") {
          const { name, job, gender } = await body(request, joinInput);
          return send(response, 201, seated(game.join(name, job, gender, account?.id)));
        }
        if (route === "seat" && method === "POST" && web) {
          const { code, character } = await body(request, seatInput);
          return send(response, 200, seated(game.invitedSeat(code, character)));
        }
        if (route === "me" && method === "GET") {
          try {
            return send(response, 200, seated(game.me(token)));
          } catch (error) {
            if (deviceSeat && !bearer(request) && error instanceof GameError && error.code === "invalid_seat") {
              setCookie(request, response, gameId, seatCookie, null);
            }
            throw error;
          }
        }
        if (route === "start" && method === "POST") return send(response, 200, game.start(token));
        if (route === "actions" && method === "POST") {
          const { turn, text, commandId } = await body(request, actionInput);
          const pauseReason = options.pauseReason?.();
          if (pauseReason) throw new GameError(409, pauseReason);
          game.submit(token, turn, text, commandId);
          return send(response, 202, { accepted: true, turn });
        }
        if (route === "retry" && method === "POST") {
          const { turn } = await body(request, retryInput);
          const pauseReason = options.pauseReason?.();
          if (pauseReason) throw new GameError(409, pauseReason);
          if (host) return send(response, 202, game.hostRetry(turn));
          game.retry(token, turn);
          return send(response, 202, { accepted: true, turn });
        }
        if (route === "messages" && method === "POST") {
          const message = await body(request, tableMessage);
          const pauseReason = options.pauseReason?.();
          if (pauseReason && message.kind !== "query") throw new GameError(409, pauseReason);
          const result = game.message(token, message);
          return send(response, result.kind === "query" ? 200 : 202, result);
        }
        if (route === "activity" && method === "POST") {
          const input = await body(request, activityInput);
          if ("activity" in input) game.activity(token, input.activity);
          else game.listening(token, input.listening);
          auditRequest = false;
          return send(response, 202, { accepted: true });
        }
        if (route === "transcribe" && method === "POST") {
          if (!options.transcribe) throw new GameError(404, "Voice input is not enabled on this host.");
          const pauseReason = options.pauseReason?.();
          if (pauseReason) throw new GameError(409, pauseReason);
          const names = game.speakerNames(token);
          const audio = await audioBody(request);
          let text: string;
          try {
            text = await options.transcribe(audio, names);
          } catch (error) {
            if (error instanceof EvalStop && error.kind === "spend_cap") {
              throw new GameError(409, options.pauseReason?.() ?? "El límite de gasto no alcanza para transcribir ahora. Escribilo o probá en un momento.");
            }
            throw new GameError(502, "No pudimos pasar tu voz a texto. Probá de nuevo o escribilo.");
          }
          return send(response, 200, { text: text.trim() });
        }
        if (route === "recovery" && method === "POST") return send(response, 201, game.recoveryLink(token));
        if (route === "recover" && method === "POST") {
          const { code } = await body(request, recoveryInput);
          return send(response, 200, seated(game.recover(code)));
        }
        if (route === "close" && method === "POST") {
          return send(response, 200, game.closeTable((await body(request, closeInput, {})).phase));
        }
        if ((route === "pause" || route === "resume") && method === "POST") {
          return send(response, 200, game.setPaused(route === "pause"));
        }
      }
      throw new GameError(route === "unknown" ? 404 : 405, "See GET / for available endpoints.");
    } catch (error) {
      if (error instanceof GameError) send(response, error.status, { error: error.message, code: error.code });
      else send(response, 500, { error: "The server could not process the request." });
    } finally {
      request.resume();
      // Answer only once what the answer shows is stored, so a crash never takes back what a player saw.
      if (reply) {
        try {
          await storage?.flushed();
          writeJson(...reply);
        } catch (error) {
          audit({ event: "storage_unavailable", route, gameId, error: String(error) });
          writeJson(reply[0], 503, { error: "The game could not be saved; try again in a moment.", code: "storage_unavailable" });
        }
      }
      if (auditRequest) audit({ event: "request", method, route, gameId, status: response.statusCode });
      if (structuredLogs()) {
        const status = response.statusCode;
        log(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "request", {
          method, route, gameId, status, durationMs: Math.round(performance.now() - started),
        });
      }
    }
  });
  server.requestTimeout = 15_000;
  return {
    server,
    createLobby,
    seatInvites(gameId: string) {
      const game = games.get(gameId);
      if (!game) throw new Error(`No se encontró la partida ${gameId}.`);
      return game.seatInvites();
    },
    async close() {
      stopping.abort();
      if (server.listening) {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
      const results = await Promise.allSettled([...games.values()].map((game) => game.close()));
      try { await seatRevocations?.close(); } finally { lock.close(); }
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  };
}

const defaultKitsDir = fileURLToPath(new URL("../../../../campaigns/", import.meta.url));

/** The story kits accounts choose from: `--kit` first, then every `<dir>/<name>/kit.json`, the repository's campaigns by default. */
export function kitCatalog(dir = defaultKitsDir, first?: CampaignPackageV2) {
  if (!isAbsolute(dir)) throw new Error("ASTARION_KITS_DIR debe ser una ruta absoluta.");
  const kits = first ? [first] : [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name, "kit.json");
    if (!entry.isDirectory() || !existsSync(path)) continue;
    const kit = loadExternalKit(path, "ASTARION_KITS_DIR");
    if (!kits.some(({ id }) => id === kit.id)) kits.push(kit);
  }
  if (!kits.length) throw new Error(`ASTARION_KITS_DIR no tiene ninguna historia (${dir}).`);
  return kits;
}

export async function serve(
  model: DmModel, path: string, dataDir: string, port: number, seed: number | undefined, timeoutMs: number, manualRolls: boolean,
  /** `seats` caps a new table; it starts when a seated player says so, not when the seats fill. */
  web?: { publicOrigin?: string; password?: string; bind?: "127.0.0.1" | "0.0.0.0"; seats?: number; resumeGame?: string;
    models?: Room["models"] },
  defaultRuntime: 1 | 2 = 2,
  kitCampaign?: CampaignPackageV2,
  runOptions?: HostRunOptions,
) {
  const configuredToken = process.env.ASTARION_HOST_TOKEN;
  if (configuredToken !== undefined && !/^\S+$/.test(configuredToken)) {
    throw new Error("ASTARION_HOST_TOKEN must be nonempty and contain no whitespace.");
  }
  const hostToken = configuredToken ?? randomBytes(32).toString("hex");
  const password = web?.password;
  if (password !== undefined && (!/^[!-~]{12,128}$/.test(password) || password === hostToken)) {
    throw new Error("ASTARION_GAME_PASSWORD debe tener 12 a 128 caracteres ASCII visibles y ser distinta del token del anfitrión.");
  }
  const mesaDir = process.env.ASTARION_MESA_DIR;
  const accounts = web ? accountsFromEnv(process.env, web.publicOrigin) : undefined;
  const kits = accounts ? kitCatalog(process.env.ASTARION_KITS_DIR, kitCampaign) : undefined;
  const elevenLabsKey = providerAccess("elevenlabs").key;
  const narratorVoiceId = process.env.ASTARION_NARRATOR_VOICE_ID?.trim() || undefined;
  const audit = fileAudit(path);
  const databaseUrl = process.env.ASTARION_DATABASE_URL;
  // Checking out games replaces the working copy, so the data directory is locked first.
  const dataDirLock = databaseUrl ? lockDataDir(dataDir) : undefined;
  const gamesDir = databaseUrl ? join(dataDir, "postgres-working-copy") : dataDir;
  const manualsDir = process.env.ASTARION_MANUALS_DIR;
  if (manualsDir && !accounts) throw new Error("ASTARION_MANUALS_DIR necesita cuentas (Clerk): cada manual es de una cuenta.");
  if (manualsDir && databaseUrl && !relative(gamesDir, resolve(manualsDir)).startsWith("..")) {
    throw new Error(`ASTARION_MANUALS_DIR no puede estar dentro de ${gamesDir}: se vacía al arrancar.`);
  }
  const manuals = manualsDir ? new ManualLibrary(manualsDir) : undefined;
  let storage: PostgresGameStore | undefined;
  let game: ReturnType<typeof createGameServer>;
  try {
    // Loaded only when used: the Postgres driver adds startup time a file-backed host does not need.
    storage = databaseUrl ? await (await import("@astarion/store/postgres")).PostgresGameStore.open(databaseUrl, {
      lock: true,
      // A rolling deploy starts this host before the previous one has stopped and released the database.
      lockWaitMs: 60_000,
      onFlushError: (error) => audit({ event: "storage_flush_failed", error: String(error) }),
      onLockLost: (error) => {
        console.error(`Se perdió la conexión que reserva la base de datos; el host se detiene para no competir con otro. (${String(error)})`);
        process.exit(1);
      },
    }) : undefined;
    if (storage) await checkoutGames(storage, gamesDir);
    game = createGameServer(model, {
      audit, dataDir: gamesDir, storage, seed, timeoutMs, hostToken, manualRolls, gamePassword: password, defaultRuntime, web: Boolean(web),
      mesaDir, kitCampaign, resumeGame: web?.resumeGame, ...(narratorVoiceId && { narratorVoiceId }), ...runOptions,
      accounts, kits, models: web?.models, manuals,
      narrationAudio: web && elevenLabsKey ? createNarrationAudio(elevenLabsKey) : undefined,
    });
  } catch (error) {
    try { await storage?.close(); }
    finally { dataDirLock?.close(); }
    throw error;
  }
  const close = async () => {
    try { await game.close(); }
    finally {
      try { await storage?.close(); }
      finally { dataDirLock?.close(); }
    }
  };
  const localOrigin = `http://127.0.0.1:${port}`;
  let gameId: string | undefined;
  try {
    if (web?.resumeGame) {
      gameId = web.resumeGame;
    }
    await new Promise<void>((resolve, reject) => {
      game.server.once("error", reject);
      game.server.listen(port, web?.bind ?? "127.0.0.1", () => {
        game.server.off("error", reject);
        resolve();
      });
    });
    if (web && !gameId && !accounts) {
      gameId = game.createLobby(web.seats ?? 4, defaultRuntime, undefined, false, true).gameId;
    }
  } catch (error) {
    await close();
    throw error;
  }
  console.log(`Astarion multiplayer: ${localOrigin} (audit: ${path}; canon: ${storage ? "Postgres" : dataDir})`);
  const runtimeLabel = defaultRuntime === 2
    ? `runtime 2 (kit ${kitCampaign?.id ?? "canon-demo"} v2)` : "runtime 1 (legado)";
  console.log(`Partidas nuevas: ${runtimeLabel}, ${
    seed === undefined ? "semilla nueva por partida" : `semilla ${seed}`}.`);
  if (gameId) {
    const invitePath = gameLink(gameId);
    const inviteUrl = `${web?.publicOrigin ?? localOrigin}${invitePath}`;
    console.log(`Invitación: ${inviteUrl}`);
    if (!web?.publicOrigin) console.log(`Para compartir vía ngrok, agregá ${invitePath} a la URL HTTPS del túnel.`);
    console.log(password === undefined
      ? "Mesa abierta: entra cualquiera con el enlace, sin contraseña."
      : "Mesa con contraseña: cada dispositivo la escribe una sola vez.");
  }
  if (accounts) {
    console.log(`Mesas: ${web?.publicOrigin ?? localOrigin}/ (iniciá sesión con Clerk para abrir una; historias: ${
      kits!.map(({ id }) => id).join(", ")}).`);
  }
  if (!configuredToken) {
    console.log(`Host token (keep private): ${hostToken}`);
  }
  const stop = () => { void close().catch(() => { process.exitCode = 1; }); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
