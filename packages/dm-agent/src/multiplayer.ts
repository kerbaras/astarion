import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { formatRoll, openRoll, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { D20Outcome, D20Proposal, Gender, JobId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { describeVictoryOutcomes, resolveD20Tool } from "./d20.js";
import { explorationContext, explorationText } from "./exploration.js";
import { d20Canon, DmAgent } from "./index.js";
import type { DmModel, DmTurn } from "./index.js";
import { playerScene, playerSheet } from "./player-panels.js";
import { answerQuery } from "./query-answers.js";
import { parseRollAnswer, rollInstructions, tableRolls } from "./roll-input.js";
import { findBeat } from "./spine.js";
import { tableRollResults, tableTurnOrder } from "./table-display.js";
import type { QueryAnswer, Submission, SubmissionReceipt, TableMessage } from "./table-protocol.js";
import { loadDemoCampaign, restoreDemoCampaign } from "./text-session.js";

type Starter = Pick<Extract<D20Proposal, { kind: "create_character" }>, "stats" | "trainedSkills" | "startingWeapon">;
const starters: Record<JobId, Starter> = {
  guerrero: { stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: ["atletismo", "intimidar", "supervivencia"], startingWeapon: "mandoble" },
  asesino: { stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 }, trainedSkills: ["sigilo", "acrobacia", "percibir"], startingWeapon: "daga" },
  mago: { stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 }, trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston" },
  sanador: { stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 }, trainedSkills: ["medicina", "persuadir", "percibir"], startingWeapon: "maza" },
};

function formatCharacterName(name: string): string {
  return name === name.toLowerCase()
    ? name.replace(/(^|[\s'-])(\p{Ll})/gu, (_match, sep: string, letter: string) => sep + letter.toUpperCase())
    : name;
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase().normalize("NFC");
const recoveryDigest = (code: string) => createHash("sha256").update(code).digest("hex");
const recoveryLifetime = 5 * 60_000;
const presenceLifetime = 5_000;

export class GameError extends Error {
  constructor(readonly status: number, message: string, readonly code?: "invalid_password" | "invalid_seat") { super(message); }
}

export type Audit = (event: Record<string, unknown>) => void;
type Entry = { cursor: number; turn: number; seq?: number; kind: "dm" | "table"; playerId?: string; text: string };
type ActionEntry = { playerId: string; text: string; afterNarration: number; afterRoll: number };
type TableView = ReturnType<typeof d20Canon>;
type Recovery = { digest: string; expires: number };
type Settings = { size: number; timeoutMs: number; manualRolls: boolean };
type Checkpoint = {
  settings: Settings;
  tokenKey: string;
  turn: number;
  phase: "lobby" | "waiting" | "resolving" | "retryable" | "finished";
  entries: Entry[];
  actions?: ActionEntry[];
  pending: [string, string][];
  resolutionStartSeq?: number;
  deadline: number | null;
  idleCombatTurns: number;
  retryFromCanon?: boolean;
  passed?: string[];
  receipts?: [string, Submission][];
  recovery?: [string, Recovery][];
  revisions?: [string, number][];
};

export class MultiplayerGame {
  readonly #store: SqliteCanonLog;
  readonly #db: DatabaseSync;
  readonly #settings: Settings;
  readonly #tokenKey: string;
  readonly #entries: Entry[];
  readonly #actions: ActionEntry[];
  readonly #pending: Map<string, string>;
  readonly #passed: Set<string>;
  readonly #receipts: Map<string, Submission>;
  readonly #recovery: Map<string, Recovery>;
  readonly #revisions: Map<string, number>;
  readonly #seen = new Map<string, number>();
  readonly #dm: DmAgent;
  #turn = 1;
  #phase: Checkpoint["phase"] = "lobby";
  #resolutionStartSeq?: number;
  #timer?: ReturnType<typeof setTimeout>;
  #deadline: number | null = null;
  #work?: Promise<void>;
  #closing = false;
  #released = false;
  #idleCombatTurns = 0;
  #retryFromCanon = false;

  constructor(
    model: DmModel, readonly id: string, private readonly path: string, readonly audit: Audit,
    create?: Settings & { seed: number },
  ) {
    const context = { sessionId: this.id, actor: "dm" };
    let db: DatabaseSync | undefined;
    let store: SqliteCanonLog | undefined;
    try {
      this.#db = db = new DatabaseSync(path);
      if (create) {
        this.#db.exec("CREATE TABLE hosted_game (id INTEGER PRIMARY KEY CHECK (id = 1), checkpoint TEXT NOT NULL) STRICT");
      }
      const row = this.#db.prepare("SELECT checkpoint FROM hosted_game WHERE id = 1").get();
      const saved = row && JSON.parse(String(row.checkpoint)) as Checkpoint;
      const settings = saved?.settings ?? create;
      if (!settings) throw new Error("Missing hosted game checkpoint");
      this.#settings = settings;
      this.#tokenKey = saved?.tokenKey ?? randomBytes(32).toString("hex");
      this.#turn = saved?.turn ?? 1;
      this.#phase = saved?.phase ?? "lobby";
      this.#store = store = new SqliteCanonLog(path, d20Ruleset, { readOnly: this.finished });
      const campaign = create ? loadDemoCampaign() : restoreDemoCampaign(this.#store.read());
      this.#entries = saved?.entries ?? [];
      this.#pending = new Map(saved?.pending);
      this.#passed = new Set(saved?.passed);
      this.#receipts = new Map(saved?.receipts);
      this.#recovery = new Map(saved?.recovery);
      this.#revisions = new Map(saved?.revisions);
      this.#resolutionStartSeq = saved?.resolutionStartSeq;
      this.#actions = saved?.actions ?? [];
      if (saved?.actions === undefined && this.#pending.size) {
        const afterRoll = this.#phase === "resolving"
          ? this.#resolutionStartSeq ?? this.#entries.at(-1)?.seq ?? 0
          : this.#store.read().at(-1)?.seq ?? 0;
        for (const [playerId, text] of this.#pending) {
          this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
        }
      }
      this.#deadline = saved?.deadline ?? null;
      this.#idleCombatTurns = saved?.idleCombatTurns ?? 0;
      this.#retryFromCanon = saved?.retryFromCanon ?? false;
      this.#dm = new DmAgent(model, this.#store, campaign, context, d20Ruleset);
      if (create) {
        const setup = { ...context, actor: "setup" };
        this.#store.initialize(campaign, create.seed, setup);
        this.#store.record({ type: "move_party", locationId: "crossroads" }, setup);
        this.#save();
      }
      if (this.finished) this.#release();
    } catch (error) {
      db?.close();
      store?.close();
      throw error;
    }
  }

  resume() {
    if (this.#phase === "resolving") {
      if (this.#retryFromCanon) {
        this.#resolve("retryFromCanon");
        return;
      }
      // Older checkpoints can only prove there were no new writes if their last narration is at the canon head.
      const startSeq = this.#resolutionStartSeq ?? this.#entries.at(-1)?.seq;
      const interrupted = startSeq !== this.#store.read().at(-1)?.seq;
      if (interrupted) this.#pending.clear();
      this.#resolve(interrupted ? "interrupted" : "play");
    } else if (this.#phase === "waiting" && this.#deadline !== null) {
      if (this.#eligible(this.#view()).every((id) => this.#ready(id))) this.#resolve();
      else this.#arm(this.#deadline);
    } else if (this.#phase === "lobby") {
      this.#openLobby(this.#view().party.length);
    }
  }

  #save() {
    const checkpoint: Checkpoint = {
      settings: this.#settings, tokenKey: this.#tokenKey, phase: this.#phase, turn: this.#turn,
      entries: this.#entries, actions: this.#actions, pending: [...this.#pending],
      deadline: this.#deadline, idleCombatTurns: this.#idleCombatTurns,
      resolutionStartSeq: this.#resolutionStartSeq,
      ...(this.#retryFromCanon && { retryFromCanon: true }),
      passed: [...this.#passed], receipts: [...this.#receipts],
      recovery: [...this.#recovery], revisions: [...this.#revisions],
    };
    this.#db.prepare("INSERT OR REPLACE INTO hosted_game (id, checkpoint) VALUES (1, ?)").run(JSON.stringify(checkpoint));
  }

  #playerToken(playerId: string) {
    const revision = this.#revisions.get(playerId);
    return createHmac("sha256", this.#tokenKey).update(revision ? `${playerId}:${revision}` : playerId).digest("hex");
  }

  #seat(token: string | undefined, party: ReturnType<typeof d20Canon>["party"]) {
    const seat = token && /^[a-f0-9]{64}$/.test(token) && party.find(({ id }) =>
      timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(this.#playerToken(id), "hex")));
    if (!seat) throw new GameError(401, "Supply your player token as a Bearer credential.", "invalid_seat");
    this.#seen.set(seat.id, Date.now());
    return seat;
  }

  #view(events = this.#store.read(), state = replay(events)) {
    return {
      ...d20Canon(state, events, this.id, this.#dm.campaign),
      locationId: state.world.partyLocationId,
      locations: [...state.world.locations.values()],
      npcs: [...state.world.npcs.values()].map(({ secrets: _secrets, goals: _goals, ...npc }) => npc),
      factions: [...state.world.factions.values()].map(({ id, name, attitude }) => ({ id, name, attitude })),
      travel: state.run.travel,
      sceneId: state.sessions.get(this.id)?.sceneId ?? this.#dm.campaign.spine.entryBeatId,
      pendingRolls: [...state.rolls].filter(([, { status }]) => status === "pending").map(([rollId, { request }]) => ({
        rollId, playerId: request.roller, label: request.label, roll: formatRoll(request), instructions: rollInstructions(request),
      })),
    };
  }

  join(name: string, job: JobId, gender?: Gender) {
    if (this.#phase !== "lobby") throw new GameError(409, "The party is already full.");
    const displayName = formatCharacterName(name.normalize("NFC"));
    const { party } = this.#view();
    if (party.some((hero) => nameKey(hero.name) === nameKey(displayName))) {
      throw new GameError(409, "That character name is taken.");
    }
    const playerId = `hero_${party.length + 1}`;
    const setup = { sessionId: this.id, actor: "setup" };
    const event = this.#store.record({
      type: "resolve_rule", action: "create_character",
      args: {
        id: playerId, name: displayName, job, ...(gender && { gender }),
        ...starters[job], consumables: { pocion_vida: 1, pocion_mana: 0 },
      },
    }, setup);
    if (event.type !== "rule_resolved") throw new Error("Expected d20 rule result");
    const outcome = event.payload.outcome as D20Outcome;
    if (outcome.kind !== "character_created") throw new Error("Expected d20 character");
    this.#store.record({ type: "set_sheet", playerId, sheet: outcome.character }, setup);
    this.audit({ event: "join", gameId: this.id, playerId, name: displayName, job, ...(gender && { gender }) });
    this.#seen.set(playerId, Date.now());
    this.#openLobby(party.length + 1);
    return { playerId, token: this.#playerToken(playerId) };
  }

  #openLobby(seats: number) {
    if (seats === this.#settings.size) {
      this.#phase = "waiting";
      this.#say("dm", this.#dm.formatNarration(
        "el grupo se reúne en [[crossroads]]. hacia el sur, entre los árboles, se esconde un calabozo. ¿qué hacen?",
      ));
      this.#save();
    }
  }

  lobby() {
    return { phase: this.#phase };
  }

  #pollState(cursor: number, afterRoll: number, afterAction: number, state: ReturnType<typeof replay>,
    view: TableView, events: ReturnType<SqliteCanonLog["read"]>) {
    const now = Date.now();
    return {
      gameId: this.id, size: this.#settings.size, phase: this.#phase, turn: this.#turn, deadline: this.#deadline,
      eligible: this.#phase === "waiting" ? this.#eligible(view) : [],
      submitted: [...this.#pending.keys()],
      readiness: view.party.map(({ id }) => ({
        playerId: id,
        present: !this.finished && now - (this.#seen.get(id) ?? -Infinity) <= presenceLifetime,
        ready: this.#ready(id),
      })),
      cursor: this.#entries.length, narration: this.#entries.slice(cursor),
      actionCursor: this.#actions.length, actions: this.#actions.slice(afterAction),
      turnOrder: this.#phase === "finished" ? null : tableTurnOrder(view, state, this.id),
      rollCursor: events.at(-1)?.seq ?? 0, rollResults: tableRollResults(events, afterRoll, this.id, view),
    };
  }

  state(cursor: number, afterRoll: number, afterAction: number, _host: null) {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    return {
      ...this.#pollState(cursor, afterRoll, afterAction, state, view, events), ...view,
      exploration: this.#phase === "lobby" || this.#phase === "finished" ? null
        : explorationText(explorationContext(this.#dm.campaign, state, this.id, true)),
    };
  }

  playerState(cursor: number, afterRoll: number, afterAction: number, token: string | undefined) {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    const player = this.#seat(token, view.party);
    const { active, currentActor, monsters, initiative } = view.combat;
    const poll = this.#pollState(cursor, afterRoll, afterAction, state, view, events);
    const scene = poll.phase === "lobby" ? null : playerScene(state, this.id, player.id, this.#dm.campaign);
    const canAct = poll.eligible.includes(player.id) && !this.#ready(player.id)
      && (poll.deadline === null || poll.deadline > Date.now());
    return {
      ...poll,
      party: view.party.map(({ id, name }) => ({ id, name })),
      combat: { currentActor, monsters: active
        ? monsters.filter(({ id }) => initiative.includes(id)).map(({ id, name }) => ({ id, name })) : [] },
      pendingRolls: view.pendingRolls.filter(({ playerId }) => playerId === player.id),
      panels: {
        scene: scene && { ...scene, options: canAct ? scene.options : [] },
        sheet: playerSheet(player),
      },
    };
  }

  #events() {
    if (!this.#released) return this.#store.read();
    const reader = new SqliteCanonLog(this.path, d20Ruleset, { readOnly: true });
    try { return reader.read(); }
    finally { reader.close(); }
  }

  get finished() {
    return this.#phase === "finished";
  }

  submit(token: string | undefined, turn: number, text: string) {
    const events = this.#events();
    const view = this.#view(events);
    const player = this.#seat(token, view.party);
    this.#accept(view, player.id, turn, text, events.at(-1)?.seq ?? 0);
  }

  message(token: string | undefined, input: TableMessage): SubmissionReceipt | QueryAnswer {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    const player = this.#seat(token, view.party);
    if (input.kind === "query") {
      const otherNames = view.party.filter(({ id }) => id !== player.id).map(({ name }) => name);
      return { kind: "query", turn: this.#turn, answer: answerQuery(player, input.text, otherNames) };
    }
    const { kind, turn, inputId } = input;
    const key = `${player.id}:${inputId}`;
    const previous = this.#receipts.get(key);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(input)) throw new GameError(409, "That input ID is already in use.");
    } else {
      let text: string | undefined;
      if (kind === "roll") {
        const pending = openRoll(state, player.id);
        if (!pending || pending[0] !== input.rollId) throw new GameError(409, "That roll is not pending for your seat.");
        const { request } = pending[1];
        const parsed = input.answer ? parseRollAnswer(request, input.answer) : undefined;
        if (parsed && "problem" in parsed) {
          const fix = parsed.fix ? `${parsed.fix[0].toUpperCase()}${parsed.fix.slice(1)}, ${tableRolls}` : rollInstructions(request);
          throw new GameError(400, `Esa tirada no vale para roll(${formatRoll(request)}): ${parsed.problem} ${fix}`);
        }
        text = input.answer ? `/tirar ${input.answer}` : "/tirar";
      } else {
        if (openRoll(state, player.id)) throw new GameError(409, "Respondé la tirada pendiente primero.");
        if (kind === "action") {
          if (/^\/tirar(?:\s|$)/i.test(input.text)) throw new GameError(400, "Use a roll message for a pending roll.");
          text = input.text;
        }
      }
      this.#accept(view, player.id, turn, text, events.at(-1)?.seq ?? 0, { key, input });
    }
    return { accepted: true, kind, turn, inputId };
  }

  #ready(playerId: string) {
    return this.#pending.has(playerId) || this.#passed.has(playerId);
  }

  #accept(view: ReturnType<typeof d20Canon>, playerId: string, turn: number, text: string | undefined, afterRoll: number,
    receipt?: { key: string; input: Submission }) {
    if (turn !== this.#turn || this.#phase !== "waiting") {
      throw new GameError(409, "That turn is not accepting actions. Poll state for the current turn.");
    }
    const eligible = this.#eligible(view);
    if (!eligible.includes(playerId)) throw new GameError(409, "It is not your character's turn.");
    if (this.#ready(playerId)) throw new GameError(409, "Your action is already recorded.");
    if (this.#deadline !== null && this.#deadline <= Date.now()) {
      this.#resolve("play", true);
      throw new GameError(409, "That turn's deadline has passed.");
    }
    if (text === undefined) this.#passed.add(playerId);
    else {
      this.#pending.set(playerId, text);
      this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
    }
    if (receipt) this.#receipts.set(receipt.key, receipt.input);
    const oldDeadline = this.#deadline;
    this.#deadline ??= Date.now() + this.#settings.timeoutMs;
    try {
      this.#save();
    } catch (error) {
      this.#deadline = oldDeadline;
      if (receipt) this.#receipts.delete(receipt.key);
      this.#passed.delete(playerId);
      if (this.#pending.delete(playerId)) this.#actions.pop();
      throw error;
    }
    this.audit({ event: text === undefined ? "ready" : "action", gameId: this.id, turn, playerId, text });
    if (eligible.every((id) => this.#ready(id))) this.#resolve();
    else this.#arm(this.#deadline);
  }

  recoveryLink(token: string | undefined) {
    const player = this.#seat(token, this.#view(this.#events()).party);
    if (this.finished) throw new GameError(409, "The table has already closed.");
    const code = randomBytes(32).toString("base64url");
    const expires = Date.now() + recoveryLifetime;
    this.#recovery.set(player.id, { digest: recoveryDigest(code), expires });
    this.#save();
    return { code, expires };
  }

  recover(code: string) {
    const hash = recoveryDigest(code);
    const now = Date.now();
    const record = [...this.#recovery].find(([, { digest, expires }]) => expires > now &&
      timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(digest, "hex")));
    if (this.finished || !record) throw new GameError(401, "El enlace de recuperación no es válido o venció.");
    const [playerId, recovery] = record;
    const player = this.#view().party.find(({ id }) => id === playerId);
    if (!player) throw new GameError(401, "El enlace de recuperación no es válido o venció.");
    const revision = this.#revisions.get(playerId) ?? 0;
    this.#recovery.delete(playerId);
    this.#revisions.set(playerId, revision + 1);
    try { this.#save(); }
    catch (error) {
      this.#recovery.set(playerId, recovery);
      this.#revisions.set(playerId, revision);
      throw error;
    }
    this.#seen.set(playerId, now);
    return { playerId, name: player.name, token: this.#playerToken(playerId) };
  }

  closeLobby() {
    if (this.#phase !== "lobby") throw new GameError(409, "Only an abandoned lobby can be closed.");
    this.#finish("El anfitrión cerró la mesa.");
    this.#save();
    this.#release();
    return { phase: this.#phase };
  }

  retry(token: string | undefined, turn: number) {
    this.#seat(token, this.#view(this.#events()).party);
    if (turn !== this.#turn || this.#phase !== "retryable") {
      throw new GameError(409, "That turn is not waiting to be retried. Poll state for the current turn.");
    }
    this.#resolve(this.#retryFromCanon ? "retryFromCanon" : "play");
  }

  async close() {
    this.#closing = true;
    this.#clearTimer();
    try {
      await this.#work;
    } finally {
      this.#release();
    }
  }

  #release() {
    if (this.#released) return;
    this.#released = true;
    try { this.#db.close(); }
    finally { this.#store.close(); }
  }

  #eligible({ combat, party }: ReturnType<typeof d20Canon>) {
    return combat.active && combat.currentActor
      ? [combat.currentActor]
      : party.filter(({ hp }) => hp > 0).map(({ id }) => id);
  }

  #say(kind: Entry["kind"], text: string, playerId?: string, seq = this.#store.read().at(-1)?.seq ?? 0) {
    const entry = { cursor: this.#entries.length + 1, turn: this.#turn, seq, kind, playerId, text };
    this.#entries.push(entry);
    this.audit({ event: "narration", gameId: this.id, ...entry });
  }

  #arm(deadline = Date.now() + this.#settings.timeoutMs) {
    if (this.#timer) return;
    this.#deadline = deadline;
    if (this.#closing) return;
    this.#timer = setTimeout(() => this.#resolve("play", true), Math.max(0, deadline - Date.now()));
    this.#timer.unref();
  }

  #clearTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#deadline = null;
  }

  #resolve(mode: "play" | "interrupted" | "retryFromCanon" = "play", timedOut = false) {
    this.#clearTimer();
    if (timedOut) {
      const view = this.#view();
      if (!view.combat.active) {
        const absent = view.party.filter(({ id }) => this.#eligible(view).includes(id) && !this.#ready(id));
        if (absent.length) this.#say("table", `Se agotó el tiempo de exploración. Sin respuesta: ${absent.map(({ name }) => name).join(", ")}.`);
      }
    }
    const startSeq = this.#store.read().at(-1)?.seq;
    const startCursor = this.#entries.length;
    this.#phase = "resolving";
    if (mode !== "interrupted") this.#resolutionStartSeq = startSeq;
    this.#save();
    this.#work = (mode === "play" ? this.#play() : this.#advanceCombat(mode === "retryFromCanon")).then(() => {
      const view = this.#view();
      const ending = this.#ending(view, true);
      if (ending) {
        this.#finish(ending.text, ending.kind);
      } else {
        this.#phase = "waiting";
        this.#turn++;
        const hero = view.party.find(({ id }) => id === view.combat.currentActor);
        if (hero) {
          if (!view.pendingRolls.some(({ playerId }) => playerId === hero.id)) this.#say("dm", `¿Qué hacés, ${hero.name}?`, hero.id);
          this.#arm();
        }
      }
      this.#pending.clear();
      this.#passed.clear();
      this.#retryFromCanon = false;
    }).catch(() => {
      this.audit({ event: "turn_error", gameId: this.id, turn: this.#turn });
      this.#phase = "retryable";
      // Never rerun player actions if the failed attempt already recorded any results.
      this.#retryFromCanon = mode !== "play" || this.#store.read().at(-1)?.seq !== startSeq || this.#entries.length !== startCursor;
      this.#say("table", this.#retryFromCanon
        ? "No se pudo completar el turno. Podés reintentar desde el último estado registrado, sin repetir acciones."
        : "No se pudo completar el turno. Las acciones recibidas siguen guardadas para reintentar.");
    }).finally(() => {
      this.#resolutionStartSeq = undefined;
      this.#save();
      if (this.finished) this.#release();
    });
  }

  #ending({ party, sceneId }: Pick<ReturnType<MultiplayerGame["state"]>, "party" | "sceneId">, narrateOutcomes = false):
    Pick<Entry, "kind" | "text"> | undefined {
    if (!party.some(({ hp }) => hp > 0)) return { kind: "table", text: "El grupo quedó fuera de combate." };
    const beat = findBeat(this.#dm.campaign, sceneId);
    if (beat?.terminal) {
      const closing = beat.closingNarration ?? "El grupo llegó al final de la aventura.";
      const outcomes = narrateOutcomes ? describeVictoryOutcomes(this.#store.read(), this.id, sceneId) : [];
      return {
        kind: beat.closingNarration || outcomes.length ? "dm" : "table",
        text: [closing, outcomes.join(" ")].filter(Boolean).join("\n\n"),
      };
    }
    if (this.#idleCombatTurns >= this.#settings.size) return { kind: "table", text: "La partida terminó por inactividad en combate." };
  }

  #finish(text: string, kind: Entry["kind"] = "table") {
    this.#phase = "finished";
    this.#say(kind, text);
  }

  async #narrate(turn: DmTurn) {
    const playerId = "playerId" in turn ? turn.playerId : undefined;
    let recapAnchor: number | undefined;
    const narration = await this.#dm.turn({ ...turn, deferClosingNarration: true }, (call, result) => this.audit({
      event: "tool", gameId: this.id, turn: this.#turn, playerId, name: call.name,
      ok: result.ok, ...(result.ok && { seq: result.event?.seq }),
    }), (removed) => this.audit({ event: "narration_repair", gameId: this.id, turn: this.#turn, playerId, removed }),
    (seq) => { recapAnchor = seq; });
    if (narration) this.#say("dm", narration, playerId, recapAnchor);
  }

  async #play() {
    const { combat } = this.#view();
    if (combat.active && combat.currentActor) {
      const id = combat.currentActor;
      const text = this.#pending.get(id);
      const passed = this.#passed.has(id);
      this.#idleCombatTurns = text || passed ? 0 : this.#idleCombatTurns + 1;
      if (text) await this.#narrate({ playerId: id, text, mode: "combate", autoAdvanceCombat: true, manualRolls: this.#settings.manualRolls });
      else {
        this.#say("table", passed ? "El jugador pasó su turno." : "Se agotó el tiempo de este turno.", id);
        if (this.#idleCombatTurns >= this.#settings.size) return;
        const open = openRoll(replay(this.#store.read()), id);
        if (open) this.#store.record({ type: "cancel_roll", rollId: open[0] }, this.#dm.context);
        const events = this.#store.read();
        resolveD20Tool("next_turn", {}, events, replay(events), this.#dm.campaign, this.id,
          (command) => this.#store.record(command, this.#dm.context));
      }
    } else {
      this.#idleCombatTurns = 0;
      const actions = Array.from(this.#pending, ([playerId, text]) => ({ playerId, text }));
      if (actions.length && !this.#ending(this.#view())) await this.#narrate({ actions });
    }
    await this.#advanceCombat();
  }

  async #advanceCombat(retryOpening = false) {
    if (retryOpening) {
      const events = this.#store.read();
      const state = replay(events);
      const view = this.#view(events, state);
      if (!this.#ending(view) && view.combat.active && view.combat.currentActor === null) {
        resolveD20Tool("next_turn", {}, events, state, this.#dm.campaign, this.id,
          (command) => this.#store.record(command, this.#dm.context));
      }
    }
    for (let step = 0; ; step++) {
      const view = this.#view();
      if (this.#ending(view)) return;
      const { combat: next, party: heroes } = view;
      const id = next.currentActor;
      const monster = next.monsters.find((entry) => entry.id === id);
      const hero = heroes.find((entry) => entry.id === id);
      if (!id || (!monster && !hero?.caido && (next.actionsRemaining > 0 || next.actionSpentHelping))) break;
      if (step >= next.initiative.length) throw new Error("No player can act");
      await this.#narrate({
        playerId: id, mode: "combate", autoAdvanceCombat: true,
        text: monster
          ? "Dirigí solo el turno del monstruo actual con las herramientas. Si no hay objetivo a alcance, acercate a un héroe en pie usando su targetId."
          : "Este héroe no puede actuar. Narrá solo el resultado confirmado y pasá el turno.",
      });
    }
  }
}
