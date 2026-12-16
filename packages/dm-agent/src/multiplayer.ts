import { createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { formatRoll, openRoll, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { D20Outcome, D20Proposal, Gender, JobId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { describeVictoryOutcomes, resolveD20Tool } from "./d20.js";
import { explorationContext, explorationText } from "./exploration.js";
import { d20Canon, DmAgent } from "./index.js";
import type { DmModel, DmTurn } from "./index.js";
import { rollInstructions } from "./roll-input.js";
import { findBeat } from "./spine.js";
import { tableRollResults, tableTurnOrder } from "./table-display.js";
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

export class GameError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type Audit = (event: Record<string, unknown>) => void;
type Entry = { cursor: number; turn: number; seq?: number; kind: "dm" | "table"; playerId?: string; text: string };
type ActionEntry = { playerId: string; text: string; afterNarration: number; afterRoll: number };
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
};

export class MultiplayerGame {
  readonly #store: SqliteCanonLog;
  readonly #db: DatabaseSync;
  readonly #settings: Settings;
  readonly #tokenKey: string;
  readonly #entries: Entry[];
  readonly #actions: ActionEntry[];
  readonly #pending: Map<string, string>;
  readonly #dm: DmAgent;
  #turn = 1;
  #phase: Checkpoint["phase"] = "lobby";
  #resolutionStartSeq?: number;
  #timer?: ReturnType<typeof setTimeout>;
  #deadline: number | null = null;
  #work?: Promise<void>;
  #closing = false;
  #idleCombatTurns = 0;
  #retryFromCanon = false;

  constructor(
    model: DmModel, readonly id: string, path: string, readonly audit: Audit,
    create?: Settings & { seed: number },
  ) {
    const context = { sessionId: this.id, actor: "dm" };
    this.#store = new SqliteCanonLog(path, d20Ruleset);
    let db: DatabaseSync | undefined;
    try {
      this.#db = db = new DatabaseSync(path);
      if (create) {
        this.#db.exec("CREATE TABLE hosted_game (id INTEGER PRIMARY KEY CHECK (id = 1), checkpoint TEXT NOT NULL) STRICT");
      }
      const row = this.#db.prepare("SELECT checkpoint FROM hosted_game WHERE id = 1").get();
      const saved = row && JSON.parse(String(row.checkpoint)) as Checkpoint;
      const settings = saved?.settings ?? create;
      if (!settings) throw new Error("Missing hosted game checkpoint");
      const campaign = create ? loadDemoCampaign() : restoreDemoCampaign(this.#store.read());
      this.#settings = settings;
      this.#tokenKey = saved?.tokenKey ?? randomBytes(32).toString("hex");
      this.#turn = saved?.turn ?? 1;
      this.#phase = saved?.phase ?? "lobby";
      this.#entries = saved?.entries ?? [];
      this.#pending = new Map(saved?.pending);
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
    } catch (error) {
      db?.close();
      this.#store.close();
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
      this.#arm(this.#deadline);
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
    };
    this.#db.prepare("INSERT OR REPLACE INTO hosted_game (id, checkpoint) VALUES (1, ?)").run(JSON.stringify(checkpoint));
  }

  #playerToken(playerId: string) {
    return createHmac("sha256", this.#tokenKey).update(playerId).digest("hex");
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
    const displayName = formatCharacterName(name);
    const { party } = this.#view();
    if (party.some((hero) => hero.name.toLowerCase() === displayName.toLowerCase())) {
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

  state(cursor: number, afterRoll: number, afterAction: number) {
    const events = this.#store.read();
    const state = replay(events);
    const view = this.#view(events, state);
    return {
      gameId: this.id, size: this.#settings.size, phase: this.#phase, turn: this.#turn, deadline: this.#deadline,
      eligible: this.#phase === "waiting" ? this.#eligible(view) : [],
      submitted: [...this.#pending.keys()],
      actionCursor: this.#actions.length, actions: this.#actions.slice(afterAction),
      ...view, cursor: this.#entries.length, narration: this.#entries.slice(cursor),
      exploration: this.#phase === "lobby" || this.#phase === "finished" ? null
        : explorationText(explorationContext(this.#dm.campaign, state, this.id, true)),
      turnOrder: this.#phase === "finished" ? null : tableTurnOrder(view, state, this.id),
      rollCursor: events.at(-1)?.seq ?? 0, rollResults: tableRollResults(events, afterRoll, this.id, view),
    };
  }

  get finished() {
    return this.#phase === "finished";
  }

  #player({ party }: Pick<ReturnType<typeof d20Canon>, "party">, token: string | undefined) {
    const player = party.find(({ id }) => this.#playerToken(id) === token);
    if (!player) throw new GameError(401, "Supply your player token as a Bearer credential.");
    return player;
  }

  submit(token: string | undefined, turn: number, text: string) {
    const events = this.#store.read();
    const view = this.#view(events);
    const player = this.#player(view, token);
    if (turn !== this.#turn || this.#phase !== "waiting") {
      throw new GameError(409, "That turn is not accepting actions. Poll state for the current turn.");
    }
    const eligible = this.#eligible(view);
    if (!eligible.includes(player.id)) throw new GameError(409, "It is not your character's turn.");
    if (this.#pending.has(player.id)) throw new GameError(409, "Your action is already recorded.");
    this.#pending.set(player.id, text);
    this.#actions.push({ playerId: player.id, text, afterNarration: this.#entries.length, afterRoll: events.at(-1)?.seq ?? 0 });
    this.audit({ event: "action", gameId: this.id, turn, playerId: player.id, text });
    if (eligible.every((id) => this.#pending.has(id))) this.#resolve();
    else {
      this.#arm();
      this.#save();
    }
  }

  retry(token: string | undefined, turn: number) {
    this.#player(this.#view(), token);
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
      this.#db.close();
      this.#store.close();
    }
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
    this.#timer = setTimeout(() => this.#resolve(), Math.max(0, deadline - Date.now()));
    this.#timer.unref();
  }

  #clearTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#deadline = null;
  }

  #resolve(mode: "play" | "interrupted" | "retryFromCanon" = "play") {
    const startSeq = this.#store.read().at(-1)?.seq;
    const startCursor = this.#entries.length;
    this.#clearTimer();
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
      this.#idleCombatTurns = text ? 0 : this.#idleCombatTurns + 1;
      if (text) await this.#narrate({ playerId: id, text, mode: "combate", autoAdvanceCombat: true, manualRolls: this.#settings.manualRolls });
      else {
        this.#say("table", "Se agotó el tiempo de este turno.", id);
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
