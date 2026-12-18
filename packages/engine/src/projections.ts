import { isDeepStrictEqual } from "node:util";
import { locationTemplateSchema } from "@astarion/package-schema";
import type { CanonEvent, RunStarted, WorldGenerated } from "./events.js";
import type { EscapeState } from "./flee.js";
import { acceptAnswer } from "./dice.js";
import { draw } from "./rng.js";
import type { Draw } from "./rng.js";
import { spendInspiration } from "./inspiration.js";
import { answeredRolls, resolveRule } from "./rolls.js";
import type { RollRecord } from "./rolls.js";
import { systemContext } from "./ruleset.js";
import type { JsonValue, Ruleset } from "./ruleset.js";
import type { SceneWorld } from "./scenes.js";
import { joinCombat, leaveCombat, nextTurn, startCombat } from "./turns.js";
import type { Combat } from "./turns.js";

type Snapshot = RunStarted["payload"];
type Location = Snapshot["locations"][number] & { visited: boolean };
type Faction = Snapshot["factions"][number];
type Npc = Snapshot["npcs"][number] & { alive: boolean; appeared?: true };
type Sheet = Extract<CanonEvent, { type: "sheet_set" }>["payload"]["sheet"];
type Player = { sheet: Sheet; inventory: Map<string, number>; xp: number };
/** `combat.order` retains departed slots for turn advancement; `initiative` omits heroes who used Huir. */
type Session = { sceneId: string | null; initiative: string[]; combat?: Combat } & EscapeState;
type DiceRoll = { seq: number; count: number; sides: number; faces: number[]; total: number };
type QuestFlag = Extract<CanonEvent, { type: "quest_set" }>["payload"]["flag"];
type TableValue = Snapshot["tables"][number]["entries"][number]["value"];
type Fact = Extract<CanonEvent, { type: "fact_declared" }>["payload"];
type RuleResult = Extract<CanonEvent, { type: "rule_resolved" }>["payload"];
/** A player's accepted submission; `accepted` stays open until one terminal record seals it. */
export type ActionRecord = Extract<CanonEvent, { type: "action_accepted" }>["payload"] & {
  seq: number;
  status: "accepted" | "resolved" | "rejected";
};

export type Projection = {
  run: Snapshot;
  seq: number;
  nextDrawIndex: number;
  nextSlotIndex: number;
  world: {
    locations: Map<string, Location>;
    partyLocationId: string | null;
    npcs: Map<string, Npc>;
    factions: Map<string, Faction>;
    facts: Map<string, Fact>;
    quests: Map<string, QuestFlag>;
  };
  party: Map<string, Player>;
  sessions: Map<string, Session>;
  sceneWorld?: SceneWorld;
  generatedWorld?: WorldGenerated["payload"];
  dice: DiceRoll[];
  tableResults: { seq: number; tableId: string; entryIndex: number; value: TableValue }[];
  ruleResults: { seq: number; result: RuleResult }[];
  rolls: Map<string, RollRecord>;
  actions: Map<string, ActionRecord>;
  inspiration: Map<string, number>;
  systemState?: JsonValue;
};

/** The player's accepted action that has no terminal record yet. */
/** Action records are table bookkeeping: they change no game state the narration describes. */
export function isActionRecord({ type }: CanonEvent): boolean {
  return type === "action_accepted" || type === "action_resolved" || type === "action_rejected";
}

export function openAction(state: Projection, playerId: string): ActionRecord | undefined {
  return [...state.actions.values()].find((action) => action.playerId === playerId && action.status === "accepted");
}

export function initialStateV1(event: RunStarted): Projection {
  const run = event.payload;
  return {
    run,
    seq: event.seq,
    nextDrawIndex: 0,
    nextSlotIndex: 0,
    world: {
      locations: new Map(run.locations.map((location) => [location.id, { ...location, visited: false }])),
      partyLocationId: null,
      npcs: new Map(run.npcs.map((npc) => [npc.id, { ...npc, alive: true }])),
      factions: new Map(run.factions.map((faction) => [faction.id, { ...faction }])),
      facts: new Map(),
      quests: new Map(),
    },
    party: new Map(),
    sessions: new Map([[event.sessionId, { sceneId: null, initiative: [] }]]),
    dice: [],
    tableResults: [],
    ruleResults: [],
    rolls: new Map(),
    actions: new Map(),
    inspiration: new Map(),
  };
}

export function drawTable(run: Snapshot, tableId: string, index: number) {
  const table = run.tables.find((candidate) => candidate.id === tableId);
  if (!table) throw new Error(`Unknown table: ${tableId}`);
  const rng = draw(run.seed, index, table.entries.reduce((sum, entry) => sum + entry.weight, 0));
  let remaining = rng.value;
  const entryIndex = table.entries.findIndex(({ weight }) => (remaining -= weight) <= 0);
  return { rng, entryIndex, value: table.entries[entryIndex].value };
}

export function createLocation(run: Snapshot, slot: Snapshot["slots"][number], index: number) {
  const { rng, value } = drawTable(run, slot.tableId, index);
  const { tableId: _, ...coordinates } = slot;
  return { rng, location: { ...coordinates, ...locationTemplateSchema.parse(value) } };
}

export function applyEventV1(state: Projection, event: Exclude<CanonEvent, RunStarted | WorldGenerated>, ruleset?: Ruleset) {
  const { run, world } = state;
  let expectedDraws: Draw[] = [];
  if (event.type !== "location_instantiated" && state.nextSlotIndex !== run.slots.length) {
    throw new Error("Procedural locations must be instantiated before play");
  }
  const session = state.sessions.get(event.sessionId) ?? { sceneId: null, initiative: [] };
  switch (event.type) {
    case "location_instantiated": {
      const slot = run.slots[state.nextSlotIndex];
      if (!slot || world.locations.has(slot.id)) throw new Error("Unexpected location instantiation");
      const { location, rng } = createLocation(run, slot, state.nextDrawIndex);
      const recorded = event.payload;
      if (location.id !== recorded.id || location.regionId !== recorded.regionId
        || location.x !== recorded.x || location.y !== recorded.y
        || location.name !== recorded.name || location.description !== recorded.description) {
        throw new Error(`Location replay mismatch: ${slot.id}`);
      }
      expectedDraws = [rng];
      world.locations.set(recorded.id, { ...recorded, visited: false });
      state.nextSlotIndex++;
      break;
    }
    case "party_moved": {
      const { locationId } = event.payload;
      const location = world.locations.get(locationId);
      if (!location) throw new Error(`Unknown location: ${locationId}`);
      const from = world.partyLocationId;
      if (from !== null && from !== locationId
        && !run.travel.some((edge) => edge.from === from && edge.to === locationId)) {
        throw new Error(`No travel route: ${from} → ${locationId}`);
      }
      world.partyLocationId = locationId;
      location.visited = true;
      break;
    }
    case "npc_killed": {
      const { npcId } = event.payload;
      const npc = world.npcs.get(npcId);
      if (!npc?.alive) throw new Error(`Unknown or already dead NPC: ${npcId}`);
      npc.alive = false;
      for (const rule of run.consequences) {
        if (rule.npcId !== npcId) continue;
        const faction = world.factions.get(rule.factionId);
        if (!faction) throw new Error(`Unknown faction: ${rule.factionId}`);
        faction.attitude = rule.attitude;
      }
      break;
    }
    case "npc_arrived": {
      const { npcId, path } = event.payload;
      const npc = world.npcs.get(npcId);
      const here = world.partyLocationId;
      if (session.initiative.length || !npc?.alive || !here || path[0] !== npc.locationId
        || path.at(-1) !== here || (path.length === 1 && npc.appeared)
        || new Set(path).size !== path.length
        || path.some((to, index) => !world.locations.has(to) || (index > 0
          && !run.travel.some((edge) => edge.from === path[index - 1] && edge.to === to)))) {
        throw new Error(`Invalid arrival route for NPC: ${npcId}`);
      }
      npc.locationId = here;
      npc.appeared = true;
      break;
    }
    case "exploration_stalled":
      if (session.initiative.length) throw new Error("Cannot record stalled exploration during combat");
      break;
    case "fact_declared": {
      const { id, locationId, name, kind } = event.payload;
      if (!world.locations.has(locationId)) throw new Error(`Unknown location: ${locationId}`);
      const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const aliases = new Set([normalize(id), normalize(name)]);
      if (aliases.has("")) throw new Error("Fact name must contain a letter or number");
      const existing = [...world.locations.values(), ...world.npcs.values(), ...world.factions.values(),
        ...world.facts.values()];
      if (existing.some((entity) => aliases.has(normalize(entity.id)) || aliases.has(normalize(entity.name)))) {
        throw new Error(`Fact conflicts with an existing entity: ${name}`);
      }
      world.facts.set(id, event.payload);
      if (kind === "npc") world.npcs.set(id, { id, name, locationId, goals: [], secrets: [], alive: true });
      break;
    }
    case "combat_fled":
    case "rule_resolved": {
      const { outcome, ...rule } = event.payload;
      if (ruleset) {
        const resolution = resolveRule(state, ruleset, rule, event.sessionId);
        if (resolution.kind !== "resolved" || !isDeepStrictEqual(resolution.outcome, outcome)) {
          throw new Error(`Rule replay mismatch at event ${event.seq}`);
        }
        expectedDraws = resolution.rng;
      } else {
        answeredRolls(state, rule);
        expectedDraws = event.rng.map(({ bound }, offset) => draw(run.seed, state.nextDrawIndex + offset, bound));
      }
      for (const rollId of rule.rolls ?? []) state.rolls.get(rollId)!.status = "consumed";
      if (!ruleset?.system) spendInspiration(state, rule);
      state.ruleResults.push({ seq: event.seq, result: event.payload });
      break;
    }
    case "roll_requested": {
      const { rollId, request, pending } = event.payload;
      if (rollId !== `roll-${event.seq}`) throw new Error(`Roll id must be roll-${event.seq}`);
      if (!pending.manual?.includes(request.roller)) throw new Error(`${request.roller} does not roll their own dice`);
      const chain = new Set(pending.rolls ?? []);
      const open = [...state.rolls].find(([id, roll]) => roll.request.roller === request.roller
        && (roll.status === "pending" || roll.status === "answered") && !chain.has(id));
      if (open) throw new Error(`${request.roller} still has roll ${open[0]} open`);
      if (ruleset) {
        const resolution = resolveRule(state, ruleset, pending, event.sessionId);
        if (resolution.kind !== "roll_needed" || !isDeepStrictEqual(resolution.request, request)) {
          throw new Error(`Roll request replay mismatch at event ${event.seq}`);
        }
      } else {
        answeredRolls(state, pending);
      }
      state.rolls.set(rollId, { seq: event.seq, request, pending, status: "pending", by: null, result: null });
      break;
    }
    case "roll_answered": {
      const { rollId, by, answer } = event.payload;
      const roll = state.rolls.get(rollId);
      if (roll?.status !== "pending") throw new Error(`Roll ${rollId} is not waiting for an answer`);
      if (by === "engine") {
        expectedDraws = Array.from({ length: roll.request.count },
          (_, i) => draw(run.seed, state.nextDrawIndex + i, roll.request.sides));
        if (!("faces" in answer) || !isDeepStrictEqual(answer.faces, expectedDraws.map(({ value }) => value))) {
          throw new Error(`Engine roll replay mismatch at event ${event.seq}`);
        }
      }
      Object.assign(roll, { status: "answered", by, result: acceptAnswer(roll.request, answer) });
      break;
    }
    case "action_accepted": {
      const { actionId, playerId } = event.payload;
      if (state.actions.has(actionId)) throw new Error(`Action ${actionId} was already accepted`);
      if (!state.party.has(playerId)) throw new Error(`Unknown player: ${playerId}`);
      if (openAction(state, playerId)) {
        throw new Error(`Player ${playerId} already has an open action`);
      }
      state.actions.set(actionId, { ...event.payload, seq: event.seq, status: "accepted" });
      break;
    }
    case "action_resolved":
    case "action_rejected": {
      const action = state.actions.get(event.payload.actionId);
      if (action?.status !== "accepted") throw new Error(`Action ${event.payload.actionId} is not open`);
      action.status = event.type === "action_resolved" ? "resolved" : "rejected";
      break;
    }
    case "roll_cancelled": {
      const { rollId } = event.payload;
      const roll = state.rolls.get(rollId);
      if (roll?.status !== "pending" && roll?.status !== "answered") throw new Error(`Roll ${rollId} is not open`);
      const chainLength = (record: RollRecord) => record.pending.rolls?.length ?? 0;
      const [tailId, tail] = [...state.rolls]
        .filter(([id, other]) => (other.status === "pending" || other.status === "answered")
          && (id === rollId || other.pending.rolls?.includes(rollId)))
        .reduce((last, next) => chainLength(next[1]) > chainLength(last[1]) ? next : last);
      for (const id of [...(tail.pending.rolls ?? []), tailId]) state.rolls.get(id)!.status = "cancelled";
      break;
    }
    case "dice_rolled": {
      const { count, sides } = event.payload;
      expectedDraws = Array.from({ length: count }, (_, i) => draw(run.seed, state.nextDrawIndex + i, sides));
      const faces = expectedDraws.map(({ value }) => value);
      state.dice.push({ seq: event.seq, count, sides, faces, total: faces.reduce((sum, face) => sum + face, 0) });
      break;
    }
    case "table_rolled": {
      const { tableId, entryIndex } = event.payload;
      const { rng, entryIndex: expected, value } = drawTable(run, tableId, state.nextDrawIndex);
      if (entryIndex !== expected) throw new Error(`Table replay mismatch: ${tableId}`);
      expectedDraws = [rng];
      state.tableResults.push({ seq: event.seq, tableId, entryIndex, value });
      break;
    }
    case "sheet_set": {
      const { playerId, sheet } = event.payload;
      const player = state.party.get(playerId) ?? { inventory: new Map(), xp: 0 };
      state.party.set(playerId, { ...player, sheet });
      break;
    }
    case "inventory_set": {
      const { playerId, itemId, quantity } = event.payload;
      const player = state.party.get(playerId);
      if (!player) throw new Error(`Unknown player: ${playerId}`);
      if (quantity === 0) player.inventory.delete(itemId);
      else player.inventory.set(itemId, quantity);
      break;
    }
    case "xp_granted": {
      const { playerId, amount } = event.payload;
      const player = state.party.get(playerId);
      if (!player) throw new Error(`Unknown player: ${playerId}`);
      if (!Number.isSafeInteger(player.xp + amount)) throw new Error("XP exceeds safe integer range");
      player.xp += amount;
      break;
    }
    case "quest_set":
      world.quests.set(event.payload.questId, event.payload.flag);
      break;
    case "scene_set":
      session.sceneId = event.payload.sceneId;
      break;
    case "initiative_set":
      if (new Set(event.payload.order).size !== event.payload.order.length) {
        throw new Error("Duplicate initiative participant");
      }
      session.initiative = event.payload.order;
      break;
    case "combat_started":
      if (session.combat) throw new Error("A combat is already in progress");
      session.combat = startCombat(event.payload);
      session.initiative = session.combat.order.map(({ id }) => id);
      break;
    case "turn_started": {
      if (!session.combat) throw new Error("No combat in progress");
      const expected = nextTurn(session.combat);
      if (!isDeepStrictEqual(event.payload, expected)) {
        throw new Error(`Turn replay mismatch at event ${event.seq}: expected ${expected.actor} in round ${expected.round}`);
      }
      session.combat = { ...session.combat, ...expected };
      break;
    }
    case "combatant_joined":
    case "combatant_left": {
      if (!session.combat) throw new Error("No combat in progress");
      session.combat = event.type === "combatant_joined"
        ? joinCombat(session.combat, event.payload)
        : leaveCombat(session.combat, event.payload);
      session.initiative = session.combat.order.map(({ id }) => id);
      break;
    }
    case "combat_ended":
      if (!session.combat) throw new Error("No combat in progress");
      delete session.combat;
      session.initiative = [];
      break;
  }
  if (event.rng.length !== expectedDraws.length) throw new Error(`Wrong RNG draw count at event ${event.seq}`);
  for (const [offset, expected] of expectedDraws.entries()) {
    const recorded = event.rng[offset];
    if (recorded.index !== expected.index || recorded.bound !== expected.bound || recorded.value !== expected.value) {
      throw new Error(`RNG replay mismatch at event ${event.seq}, draw ${expected.index}`);
    }
  }
  state.nextDrawIndex += expectedDraws.length;
  state.seq = event.seq;
  state.sessions.set(event.sessionId, session);
  if (ruleset?.system) {
    switch (event.type) {
      case "rule_resolved":
      case "combat_started":
      case "turn_started":
      case "combat_ended":
      case "combatant_joined":
      case "combatant_left":
        state.systemState = ruleset.system.reduce(event, systemContext(state, event.sessionId, ruleset.system.defaultChecks));
    }
  }
}
