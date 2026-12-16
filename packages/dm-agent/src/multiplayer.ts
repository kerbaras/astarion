import { randomBytes } from "node:crypto";
import { formatRoll, openRoll, replay } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { D20Outcome, D20Proposal, Gender, JobId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { resolveD20Tool } from "./d20.js";
import { d20Canon, DmAgent } from "./index.js";
import type { DmModel, DmTurn } from "./index.js";
import { findBeat } from "./spine.js";
import { loadDemoCampaign } from "./text-session.js";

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
type Entry = { cursor: number; turn: number; kind: "dm" | "table"; playerId?: string; text: string };
type Seat = { playerId: string; token: string };

export class MultiplayerGame {
  readonly id = `game_${randomBytes(16).toString("hex")}`;
  readonly #store = new SqliteCanonLog(":memory:", d20Ruleset);
  readonly #seats: Seat[] = [];
  readonly #entries: Entry[] = [];
  readonly #pending = new Map<string, string>();
  readonly #dm: DmAgent;
  #turn = 1;
  #phase: "lobby" | "waiting" | "resolving" | "finished" = "lobby";
  #timer?: ReturnType<typeof setTimeout>;
  #deadline: number | null = null;
  #work?: Promise<void>;
  #closing = false;
  #idleCombatTurns = 0;

  constructor(
    model: DmModel, seed: number, readonly size: number, readonly timeoutMs: number, readonly audit: Audit,
    readonly manualRolls = false,
  ) {
    const campaign = loadDemoCampaign();
    const context = { sessionId: this.id, actor: "dm" };
    this.#dm = new DmAgent(model, this.#store, campaign, context, d20Ruleset);
    const setup = { ...context, actor: "setup" };
    this.#store.initialize(campaign, seed, setup);
    this.#store.record({ type: "move_party", locationId: "crossroads" }, setup);
  }

  #view() {
    const events = this.#store.read();
    const state = replay(events);
    return {
      ...d20Canon(state, events, this.id, this.#dm.campaign),
      locationId: state.world.partyLocationId,
      locations: [...state.world.locations.values()],
      npcs: [...state.world.npcs.values()].map(({ secrets: _secrets, goals: _goals, ...npc }) => npc),
      factions: [...state.world.factions.values()].map(({ id, name, attitude }) => ({ id, name, attitude })),
      travel: state.run.travel,
      sceneId: state.sessions.get(this.id)?.sceneId ?? this.#dm.campaign.spine.entryBeatId,
      pendingRolls: [...state.rolls].filter(([, { status }]) => status === "pending").map(([rollId, { request }]) => ({
        rollId, playerId: request.roller, label: request.label, roll: formatRoll(request),
      })),
    };
  }

  join(name: string, job: JobId, gender?: Gender) {
    if (this.#phase !== "lobby") throw new GameError(409, "The party is already full.");
    const displayName = formatCharacterName(name);
    if (this.#view().party.some((hero) => hero.name.toLowerCase() === displayName.toLowerCase())) {
      throw new GameError(409, "That character name is taken.");
    }
    const playerId = `hero_${this.#seats.length + 1}`;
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
    const seat = { playerId, token: randomBytes(32).toString("hex") };
    this.#seats.push(seat);
    this.audit({ event: "join", gameId: this.id, playerId, name: displayName, job, ...(gender && { gender }) });
    if (this.#seats.length === this.size) {
      this.#phase = "waiting";
      this.#say("dm", this.#dm.formatNarration(
        "el grupo se reúne en [[crossroads]]. hacia el sur, entre los árboles, se esconde un calabozo. ¿qué hacen?",
      ));
    }
    return seat;
  }

  state(cursor: number) {
    const view = this.#view();
    return {
      gameId: this.id, size: this.size, phase: this.#phase, turn: this.#turn, deadline: this.#deadline,
      eligible: this.#phase === "waiting" ? this.#eligible(view) : [],
      submitted: [...this.#pending.keys()],
      ...view, cursor: this.#entries.length, narration: this.#entries.slice(cursor),
    };
  }

  get finished() {
    return this.#phase === "finished";
  }

  submit(token: string | undefined, turn: number, text: string) {
    const seat = this.#seats.find((entry) => entry.token === token);
    if (!seat) throw new GameError(401, "Supply your player token as a Bearer credential.");
    if (turn !== this.#turn || this.#phase !== "waiting") {
      throw new GameError(409, "That turn is not accepting actions. Poll state for the current turn.");
    }
    const eligible = this.#eligible(this.#view());
    if (!eligible.includes(seat.playerId)) throw new GameError(409, "It is not your character's turn.");
    if (this.#pending.has(seat.playerId)) throw new GameError(409, "Your action is already recorded.");
    this.#pending.set(seat.playerId, text);
    this.audit({ event: "action", gameId: this.id, turn, playerId: seat.playerId, text });
    if (eligible.every((id) => this.#pending.has(id))) this.#resolve();
    else this.#arm();
  }

  async close() {
    this.#closing = true;
    this.#clearTimer();
    await this.#work;
    this.#store.close();
  }

  #eligible({ combat, party }: ReturnType<typeof d20Canon>) {
    return combat.active && combat.currentActor
      ? [combat.currentActor]
      : party.filter(({ hp }) => hp > 0).map(({ id }) => id);
  }

  #say(kind: Entry["kind"], text: string, playerId?: string) {
    const entry = { cursor: this.#entries.length + 1, turn: this.#turn, kind, playerId, text };
    this.#entries.push(entry);
    this.audit({ event: "narration", gameId: this.id, ...entry });
  }

  #arm() {
    if (this.#timer || this.#closing) return;
    this.#deadline = Date.now() + this.timeoutMs;
    this.#timer = setTimeout(() => this.#resolve(), this.timeoutMs);
    this.#timer.unref();
  }

  #clearTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#deadline = null;
  }

  #resolve() {
    this.#clearTimer();
    this.#phase = "resolving";
    this.#work = this.#play().then(() => {
      const view = this.#view();
      const ending = this.#ending(view);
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
    }).catch(() => {
      this.audit({ event: "turn_error", gameId: this.id, turn: this.#turn });
      this.#finish("No se pudo completar el turno. Consultá el último estado registrado.");
    }).finally(() => this.#pending.clear());
  }

  #ending({ party, sceneId }: Pick<ReturnType<MultiplayerGame["state"]>, "party" | "sceneId">):
    Pick<Entry, "kind" | "text"> | undefined {
    if (!party.some(({ hp }) => hp > 0)) return { kind: "table", text: "El grupo quedó fuera de combate." };
    const beat = findBeat(this.#dm.campaign, sceneId);
    if (beat?.terminal) {
      return beat.closingNarration
        ? { kind: "dm", text: beat.closingNarration }
        : { kind: "table", text: "El grupo llegó al final de la aventura." };
    }
    if (this.#idleCombatTurns >= this.size) return { kind: "table", text: "La partida terminó por inactividad en combate." };
  }

  #finish(text: string, kind: Entry["kind"] = "table") {
    this.#phase = "finished";
    this.#say(kind, text);
  }

  async #narrate(turn: DmTurn) {
    const playerId = "playerId" in turn ? turn.playerId : undefined;
    const narration = await this.#dm.turn({ ...turn, deferClosingNarration: true }, (call, result) => this.audit({
      event: "tool", gameId: this.id, turn: this.#turn, playerId, name: call.name,
      ok: result.ok, ...(result.ok && { seq: result.event?.seq }),
    }), (removed) => this.audit({ event: "narration_repair", gameId: this.id, turn: this.#turn, playerId, removed }));
    if (narration) this.#say("dm", narration, playerId);
  }

  async #play() {
    const { combat } = this.#view();
    if (combat.active && combat.currentActor) {
      const id = combat.currentActor;
      const text = this.#pending.get(id);
      this.#idleCombatTurns = text ? 0 : this.#idleCombatTurns + 1;
      if (text) await this.#narrate({ playerId: id, text, mode: "combate", autoAdvanceCombat: true, manualRolls: this.manualRolls });
      else {
        this.#say("table", "Se agotó el tiempo de este turno.", id);
        if (this.#idleCombatTurns >= this.size) return;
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
    for (let step = 0; ; step++) {
      const view = this.#view();
      if (this.#ending(view)) return;
      const { combat: next, party: heroes } = view;
      const id = next.currentActor;
      const monster = next.monsters.find((entry) => entry.id === id);
      const hero = heroes.find((entry) => entry.id === id);
      if (!id || (!monster && !hero?.caido && next.actionsRemaining > 0)) break;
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
