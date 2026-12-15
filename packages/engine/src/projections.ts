import { isDeepStrictEqual } from "node:util";
import { locationTemplateSchema } from "@astarion/package-schema";
import { eventSchema } from "./events.js";
import type { CanonEvent, RunStarted } from "./events.js";
import { draw } from "./rng.js";
import type { Draw } from "./rng.js";
import type { Ruleset } from "./ruleset.js";

type Snapshot = RunStarted["payload"];
type Location = Snapshot["locations"][number] & { visited: boolean };
type Faction = Snapshot["factions"][number];
type Npc = Snapshot["npcs"][number] & { alive: boolean };
type Sheet = Extract<CanonEvent, { type: "sheet_set" }>["payload"]["sheet"];
type Player = { sheet: Sheet; inventory: Map<string, number>; xp: number };
type Session = { sceneId: string | null; initiative: string[] };
type DiceRoll = { seq: number; count: number; sides: number; faces: number[]; total: number };
type QuestFlag = Extract<CanonEvent, { type: "quest_set" }>["payload"]["flag"];
type TableValue = Snapshot["tables"][number]["entries"][number]["value"];
type Fact = Extract<CanonEvent, { type: "fact_declared" }>["payload"];
type RuleResult = Extract<CanonEvent, { type: "rule_resolved" }>["payload"];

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
  dice: DiceRoll[];
  tableResults: { seq: number; tableId: string; entryIndex: number; value: TableValue }[];
  ruleResults: { seq: number; result: RuleResult }[];
};

function initialState(event: RunStarted): Projection {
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

export function applyEvent(state: Projection, event: Exclude<CanonEvent, RunStarted>, ruleset?: Ruleset) {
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
    case "rule_resolved": {
      if (ruleset) {
        if (ruleset.id !== run.ruleset.id || ruleset.version !== run.ruleset.version) {
          throw new Error("No matching ruleset is configured");
        }
        const draws: Draw[] = [];
        const recomputed = ruleset.resolve({ action: event.payload.action, args: event.payload.args }, (bound) => {
          const next = draw(run.seed, state.nextDrawIndex + draws.length, bound);
          draws.push(next);
          return next.value;
        });
        if (!isDeepStrictEqual(recomputed, event.payload.outcome)) {
          throw new Error(`Rule replay mismatch at event ${event.seq}`);
        }
        expectedDraws = draws;
      } else {
        expectedDraws = event.rng.map(({ bound }, offset) => draw(run.seed, state.nextDrawIndex + offset, bound));
      }
      state.ruleResults.push({ seq: event.seq, result: event.payload });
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
}

export function replay(log: readonly unknown[], ruleset?: Ruleset): Projection {
  const first = eventSchema.parse(log[0]);
  if (first.type !== "run_started" || first.seq !== 1 || first.rng.length !== 0) {
    throw new Error("Canon must start with an unrolled run_started event at sequence 1");
  }
  const state = initialState(first);
  for (let i = 1; i < log.length; i++) {
    const event = eventSchema.parse(log[i]);
    if (event.type === "run_started" || event.seq !== state.seq + 1) {
      throw new Error(`Unexpected event or sequence: ${event.type} at ${event.seq}`);
    }
    applyEvent(state, event, ruleset);
  }
  if (state.nextSlotIndex !== state.run.slots.length) {
    throw new Error("Canon log is missing procedural locations");
  }
  return state;
}
