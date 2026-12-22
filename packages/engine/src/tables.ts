import { isDeepStrictEqual } from "node:util";
import { tableEntryAt } from "@astarion/package-schema";
import type { CampaignPackageV2, KitTable, TableEffect, TableTriggerKind } from "@astarion/package-schema";
import type { CanonEvent, EventContext } from "./events.js";
import type { Projection } from "./projections.js";
import { draw } from "./rng.js";
import type { Ruleset } from "./ruleset.js";
import { JOB_SKILLS } from "./rulesets/d20/constants.js";
import { ambushEvent, triggerFiredEvent } from "./triggers.js";

type Topology = CampaignPackageV2["kit"]["topologies"][number];
type Event<T extends CanonEvent["type"]> = Extract<CanonEvent, { type: T }>;
type TableRollCause = Event<"kit_table_rolled">["payload"]["cause"];

export const MINUTES_PER_DAY = 24 * 60;

/** One logged roll of a kit table, and whether the party has learned its result yet. */
export type TableRoll = {
  seq: number;
  sessionId: string;
  tableId: string;
  face: number;
  entryIndex: number;
  cause: TableRollCause;
  actorId?: string;
  revealedSeq?: number;
  /** Game minute the roll happened at: a dawn roll happens at that dawn, even inside a longer jump of time. */
  minute: number;
  /** For a "DM's invention" row: the effect the Game Master proposed and the engine accepted. */
  inventedSeq?: number;
};

export type EffectTargetRef =
  | { kind: "hero"; heroId: string }
  | { kind: "npc"; npcId: string }
  | { kind: "entity"; entityId: string }
  | { kind: "party"; sessionId: string }
  | { kind: "location"; locationId: string };

/** A lasting effect; `endedSeq` is set once it is over. */
export type ActiveEffect = {
  id: string;
  target: EffectTargetRef;
  appliedSeq: number;
  endsAtMinute?: number;
  endedSeq?: number;
} & (
  | { rollSeq: number; effect: TableEffect }
  | { source: "agent"; sessionId: string; effect: Extract<Event<"effect_applied">["payload"], { source: "agent" }>["effect"] }
);

/** Consequences the engine owes after an event; it commits them, in order, before anything else. */
export type OwedTableWork =
  | { kind: "roll"; tableId: string; on: TableTriggerKind; eventSeq: number; sessionId: string; actorId?: string; minute?: number }
  | { kind: "effect"; rollSeq: number }
  | { kind: "move"; rollSeq: number }
  | { kind: "expire"; effectId: string }
  | { kind: "fire"; triggerId: string; eventSeq: number; periods: number; depth: number }
  | { kind: "reaction_roll"; tableId: string; triggerId: string; firedSeq: number; depth: number }
  | { kind: "ambush"; npcId: string; triggerId: string; firedSeq: number; depth: number };

/** Replayed table state: the kit's tables, every roll, lasting effects and the game clock. */
export type TableBook = {
  tables: Map<string, KitTable>;
  rolls: Map<number, TableRoll>;
  effects: Map<string, ActiveEffect>;
  /** Game minutes since dawn of the first day. */
  minute: number;
  owed: OwedTableWork[];
};

export function createTableBook(topology: Topology): TableBook {
  return {
    tables: new Map((topology.tables ?? []).map((table) => [table.id, table])),
    rolls: new Map(), effects: new Map(), minute: 0, owed: [],
  };
}

function book(state: Projection): TableBook {
  const tables = state.sceneWorld?.tables;
  if (!tables) throw new Error("Roll tables require an adventure kit");
  return tables;
}

function table(state: Projection, tableId: string): KitTable {
  const found = book(state).tables.get(tableId);
  if (!found) throw new Error(`Unknown table: ${tableId}`);
  return found;
}

/** Where a session's party stands: its scene and that scene's location. */
export function partyPlace(state: Projection, sessionId: string) {
  const sceneId = state.sessions.get(sessionId)?.sceneId ?? undefined;
  const locationId = sceneId ? state.sceneWorld?.atlas.sceneLocation.get(sceneId) : undefined;
  return { sceneId, locationId };
}

export function tableInScope(state: Projection, sessionId: string, { scope }: KitTable): boolean {
  const { sceneId, locationId } = partyPlace(state, sessionId);
  switch (scope.kind) {
    case "global": return true;
    case "location": return scope.locationId === locationId;
    case "scene": return scope.sceneId === sceneId;
  }
}

const SCOPE_ORDER = { scene: 0, location: 1, global: 2 } as const;

/** Tables the party may roll where it stands now, most specific first. */
export function tablesInScope(state: Projection, sessionId: string): KitTable[] {
  return [...book(state).tables.values()].filter((candidate) => tableInScope(state, sessionId, candidate))
    .sort((a, b) => SCOPE_ORDER[a.scope.kind] - SCOPE_ORDER[b.scope.kind]);
}

/** Entries of a table the party already learned from an earlier roll. */
export function heardEntries(state: Projection, tableId: string): Set<number> {
  return new Set([...book(state).rolls.values()].filter((roll) => roll.tableId === tableId && roll.revealedSeq !== undefined)
    .map(({ entryIndex }) => entryIndex));
}

/** The die faces a roll can land on: all of them, or with `skipHeard` only those of entries not yet heard. */
/** Whether the engine can roll this kit table now: it exists and has a face the party has not already heard. */
export function canRollTable(state: Projection, tableId: string): boolean {
  const rolled = state.sceneWorld?.tables.tables.get(tableId);
  return rolled !== undefined && rollableFaces(state, rolled).length > 0;
}

function rollableFaces(state: Projection, rolled: KitTable): number[] {
  const heard = rolled.skipHeard ? heardEntries(state, rolled.id) : new Set<number>();
  return Array.from({ length: rolled.die }, (_, i) => i + 1).filter((face) => !heard.has(tableEntryAt(rolled, face)));
}

function rollTable(state: Projection, rolled: KitTable) {
  const faces = rollableFaces(state, rolled);
  if (!faces.length) throw new Error(`Table ${rolled.id} has nothing left the party has not heard`);
  const rng = draw(state.run.seed, state.nextDrawIndex, faces.length);
  const face = faces[rng.value - 1];
  return { rng, face, entryIndex: tableEntryAt(rolled, face) };
}

/** The table an agent's roll request names, or for `gather_rumors` the most specific rumor table that has news left. */
export function requestedTable(state: Projection, sessionId: string, request: { tableId?: string; occasion?: "gather_rumors" }) {
  if (request.tableId) {
    const requested = table(state, request.tableId);
    if (!tableInScope(state, sessionId, requested)) throw new Error(`Table ${requested.id} cannot be rolled where the party is`);
    return requested;
  }
  const rumors = tablesInScope(state, sessionId).filter((candidate) => candidate.triggers?.some(({ on }) => on === "gather_rumors"));
  if (!rumors.length) throw new Error("There is no rumor table where the party is");
  const fresh = rumors.find((candidate) => rollableFaces(state, candidate).length);
  if (!fresh) throw new Error("The party has already heard every rumor here");
  return fresh;
}

export function proposeTableRoll(
  state: Projection, envelope: EventContext & { seq: number }, rolled: KitTable, cause: TableRollCause, actorId?: string,
): Event<"kit_table_rolled"> {
  const { rng, face, entryIndex } = rollTable(state, rolled);
  return {
    ...envelope, type: "kit_table_rolled", rng: [rng],
    payload: { tableId: rolled.id, face, entryIndex, cause, ...(actorId && { actorId }) },
  };
}

function rollFor(state: Projection, rollSeq: number): TableRoll {
  const roll = book(state).rolls.get(rollSeq);
  if (!roll) throw new Error(`No table roll at event ${rollSeq}`);
  return roll;
}

function entryOf(state: Projection, roll: TableRoll) {
  return table(state, roll.tableId).entries[roll.entryIndex];
}

function effectTarget(state: Projection, roll: TableRoll, effect: TableEffect): EffectTargetRef {
  if (effect.target === "actor" && roll.actorId) return { kind: "hero", heroId: roll.actorId };
  const { locationId } = partyPlace(state, roll.sessionId);
  if (effect.target === "location" && locationId) return { kind: "location", locationId };
  return { kind: "party", sessionId: roll.sessionId };
}

/** The next consequence the engine owes, as an event stamped with `context`, or undefined when nothing is owed. */
export function owedTableEvent(state: Projection, context: EventContext): CanonEvent | undefined {
  const tables = state.sceneWorld?.tables;
  const [work] = tables?.owed ?? [];
  if (!work) return undefined;
  const envelope = { ...context, seq: state.seq + 1, rng: [] };
  switch (work.kind) {
    case "roll":
      return proposeTableRoll(state, { ...context, seq: envelope.seq }, table(state, work.tableId),
        { kind: "trigger", on: work.on, eventSeq: work.eventSeq }, work.actorId);
    case "effect": {
      const entry = entryOf(state, rollFor(state, work.rollSeq));
      if (entry.kind !== "effect") throw new Error(`Table roll ${work.rollSeq} has no effect`);
      return { ...envelope, type: "effect_applied", payload: { rollSeq: work.rollSeq, source: "table", effect: entry.effect } };
    }
    case "move": {
      const roll = rollFor(state, work.rollSeq);
      const entry = entryOf(state, roll);
      if (entry.kind !== "move_entity") throw new Error(`Table roll ${work.rollSeq} moves nothing`);
      const entity = state.sceneWorld!.atlas.entities.get(entry.entityId)!;
      return {
        ...envelope, type: "entity_moved",
        payload: { entityId: entry.entityId, fromLocationId: entity.locationId, toLocationId: entry.toLocationId,
          cause: { kind: "table", tableId: roll.tableId, rollSeq: roll.seq } },
      };
    }
    case "expire":
      return { ...envelope, type: "effect_ended", payload: { effectId: work.effectId, cause: { kind: "expired" } } };
    case "fire":
      return triggerFiredEvent(state, envelope, work);
    case "reaction_roll":
      return proposeTableRoll(state, { ...context, seq: envelope.seq }, table(state, work.tableId),
        { kind: "reaction", triggerId: work.triggerId, firedSeq: work.firedSeq });
    case "ambush":
      return ambushEvent(state, envelope, work);
  }
}

export function takeOwed(state: Projection, seq: number, matches: (work: OwedTableWork) => boolean) {
  const tables = book(state);
  const [work] = tables.owed;
  if (!work || !matches(work)) throw new Error(`Event ${seq} is not the consequence the engine owed`);
  tables.owed.shift();
}

/** Refuses any event other than the engine's owed consequences until they are all committed. */
export function guardOwedTableWork(state: Projection, event: CanonEvent) {
  const owed = state.sceneWorld?.tables.owed;
  if (!owed?.length) return;
  const following = event.type === "kit_table_rolled" && event.payload.cause.kind !== "request"
    || event.type === "trigger_fired" || event.type === "npc_ambushed"
    || event.type === "effect_applied" && event.payload.source === "table"
    || event.type === "effect_ended" && event.payload.cause.kind === "expired"
    || event.type === "entity_moved" && event.payload.cause.kind === "table";
  if (!following) throw new Error(`Event ${event.seq} skips the engine's owed table consequences`);
}

function owe(state: Projection, sessionId: string, on: TableTriggerKind, eventSeq: number, accepts: (table: KitTable) => boolean,
  actorId?: string, minute?: number) {
  const tables = book(state);
  for (const candidate of tablesInScope(state, sessionId)) {
    if (!candidate.triggers?.some((trigger) => trigger.on === on && accepts(candidate))) continue;
    if (!rollableFaces(state, candidate).length) continue;
    tables.owed.push({
      kind: "roll", tableId: candidate.id, on, eventSeq, sessionId, ...(actorId && { actorId }), ...(minute !== undefined && { minute }),
    });
  }
}

export function applyTableRoll(state: Projection, event: Event<"kit_table_rolled">) {
  const tables = book(state);
  const { tableId, face, entryIndex, cause, actorId } = event.payload;
  const rolled = table(state, tableId);
  let minute = tables.minute;
  if (cause.kind === "trigger") {
    const work = tables.owed[0];
    takeOwed(state, event.seq, (owed) => owed.kind === "roll" && owed.tableId === tableId && owed.on === cause.on
      && owed.eventSeq === cause.eventSeq && owed.sessionId === event.sessionId && owed.actorId === actorId);
    if (work.kind === "roll" && work.minute !== undefined) minute = work.minute;
  } else if (cause.kind === "reaction") {
    takeOwed(state, event.seq, (owed) => owed.kind === "reaction_roll" && owed.tableId === tableId
      && owed.triggerId === cause.triggerId && owed.firedSeq === cause.firedSeq);
  } else {
    if (!tableInScope(state, event.sessionId, rolled)) throw new Error(`Table ${tableId} cannot be rolled where the party is`);
    if (cause.occasion && !rolled.triggers?.some(({ on }) => on === cause.occasion)) {
      throw new Error(`Table ${tableId} is not rolled on ${cause.occasion}`);
    }
  }
  const expected = rollTable(state, rolled);
  if (event.rng.length !== 1 || !isDeepStrictEqual(event.rng[0], expected.rng)) {
    throw new Error(`RNG replay mismatch at event ${event.seq}, draw ${state.nextDrawIndex}`);
  }
  if (face !== expected.face || entryIndex !== expected.entryIndex) throw new Error(`Table replay mismatch: ${tableId}`);
  state.nextDrawIndex += 1;
  tables.rolls.set(event.seq, {
    seq: event.seq, sessionId: event.sessionId, tableId, face, entryIndex, cause, minute, ...(actorId && { actorId }),
    ...(rolled.reveal === "on_roll" && { revealedSeq: event.seq }),
  });
  dropExhaustedRolls(state, tableId);
  const entry = rolled.entries[entryIndex];
  if (entry.kind === "effect") tables.owed.unshift({ kind: "effect", rollSeq: event.seq });
  if (entry.kind === "move_entity" && state.sceneWorld!.atlas.entities.get(entry.entityId)?.locationId !== entry.toLocationId) {
    tables.owed.unshift({ kind: "move", rollSeq: event.seq });
  }
  state.seq = event.seq;
}

/** A rumor table that runs dry mid-queue (several dawns in one jump, or reactions in one beat) owes no further rolls. */
function dropExhaustedRolls(state: Projection, tableId: string) {
  const tables = book(state);
  const rolled = table(state, tableId);
  if (!rolled.skipHeard || rollableFaces(state, rolled).length) return;
  tables.owed = tables.owed.filter((work) => (work.kind !== "roll" && work.kind !== "reaction_roll") || work.tableId !== tableId);
}

/** Validates the table half of a table-caused entity move; the atlas reducer applies the move itself. */
export function acceptTableMove(state: Projection, event: Event<"entity_moved">) {
  const { cause } = event.payload;
  if (cause.kind !== "table") return;
  takeOwed(state, event.seq, (work) => work.kind === "move" && work.rollSeq === cause.rollSeq);
  const roll = rollFor(state, cause.rollSeq);
  const entry = entryOf(state, roll);
  if (roll.tableId !== cause.tableId || entry.kind !== "move_entity" || entry.entityId !== event.payload.entityId
    || entry.toLocationId !== event.payload.toLocationId) {
    throw new Error(`Table roll ${cause.rollSeq} does not move ${event.payload.entityId} to ${event.payload.toLocationId}`);
  }
}

function agentEffectTarget(state: Projection, sessionId: string, target: Extract<ActiveEffect, { source: "agent" }>["effect"]["target"]): EffectTargetRef {
  if (target.kind === "party") return { kind: "party", sessionId };
  const { kind, id } = target;
  switch (kind) {
    case "hero":
      if (state.party.has(id)) return { kind, heroId: id };
      break;
    case "npc":
      if (state.sceneWorld?.npcs.has(id)) return { kind, npcId: id };
      break;
    case "entity":
      if (state.sceneWorld?.atlas.entities.has(id)) return { kind, entityId: id };
      break;
    case "location":
      if (state.sceneWorld?.atlas.locations.has(id)) return { kind, locationId: id };
      break;
  }
  throw new Error(`Unknown effect target: ${kind} ${id}`);
}

export function applyEffect(state: Projection, event: Event<"effect_applied">) {
  const tables = book(state);
  const { source, effect } = event.payload;
  const id = `effect-${event.seq}`;
  if (source === "agent") {
    if (!state.sessions.has(event.sessionId)) throw new Error(`Unknown session: ${event.sessionId}`);
    const target = agentEffectTarget(state, event.sessionId, effect.target);
    const endsAtMinute = tables.minute + effect.durationMinutes;
    if (!Number.isSafeInteger(endsAtMinute)) throw new Error("Effect end exceeds the game clock range");
    tables.effects.set(id, {
      id, source, sessionId: event.sessionId, effect, target, appliedSeq: event.seq, endsAtMinute,
    });
    state.seq = event.seq;
    return;
  }
  const { rollSeq } = event.payload;
  const roll = rollFor(state, rollSeq);
  const entry = entryOf(state, roll);
  if (source === "table") {
    takeOwed(state, event.seq, (work) => work.kind === "effect" && work.rollSeq === rollSeq);
    if (entry.kind !== "effect" || !isDeepStrictEqual(entry.effect, effect)) {
      throw new Error(`Table roll ${rollSeq} does not apply that effect`);
    }
  } else {
    if (entry.kind !== "invention") throw new Error(`Table roll ${rollSeq} is not a DM's invention`);
    if (roll.inventedSeq !== undefined) throw new Error(`Table roll ${rollSeq} already has its invention`);
    roll.inventedSeq = event.seq;
  }
  const startsAt = source === "table" ? roll.minute : tables.minute;
  const endsAtMinute = effect.durationMinutes ? startsAt + effect.durationMinutes : undefined;
  tables.effects.set(id, {
    id, rollSeq, effect, target: effectTarget(state, roll, effect), appliedSeq: event.seq,
    ...(endsAtMinute !== undefined && { endsAtMinute }),
  });
  if (endsAtMinute !== undefined && endsAtMinute <= tables.minute) tables.owed.unshift({ kind: "expire", effectId: id });
  state.seq = event.seq;
}

export function activeEffects(state: Projection): ActiveEffect[] {
  return [...state.sceneWorld?.tables.effects.values() ?? []].filter(({ endedSeq }) => endedSeq === undefined);
}

export function applyEffectEnd(state: Projection, event: Event<"effect_ended">) {
  const { effectId, cause } = event.payload;
  const effect = book(state).effects.get(effectId);
  if (!effect || effect.endedSeq !== undefined) throw new Error(`No active effect ${effectId}`);
  if (cause.kind === "expired") takeOwed(state, event.seq, (work) => work.kind === "expire" && work.effectId === effectId);
  effect.endedSeq = event.seq;
  state.seq = event.seq;
}

export function applyTableReveal(state: Projection, event: Event<"table_result_revealed">) {
  const roll = rollFor(state, event.payload.rollSeq);
  if (roll.revealedSeq !== undefined) throw new Error(`Table roll ${roll.seq} is already known to the party`);
  if (entryOf(state, roll).kind === "none") throw new Error(`Table roll ${roll.seq} has nothing to reveal`);
  roll.revealedSeq = event.seq;
  state.seq = event.seq;
}

/** Advances the clock; effects whose time ran out end, and every dawn crossed rolls the party's new-day tables. */
export function applyTimePassed(state: Projection, event: Event<"time_passed">) {
  const tables = book(state);
  const before = tables.minute;
  tables.minute += event.payload.minutes;
  const expired = activeEffects(state).filter(({ endsAtMinute }) => endsAtMinute !== undefined && endsAtMinute <= tables.minute)
    .sort((a, b) => a.endsAtMinute! - b.endsAtMinute! || a.appliedSeq - b.appliedSeq);
  tables.owed.push(...expired.map(({ id }) => ({ kind: "expire" as const, effectId: id })));
  for (let day = Math.floor(before / MINUTES_PER_DAY) + 1; day <= Math.floor(tables.minute / MINUTES_PER_DAY); day++) {
    owe(state, event.sessionId, "new_day", event.seq, () => true, undefined, day * MINUTES_PER_DAY);
  }
  state.seq = event.seq;
}

/** Spell level of a d20 job skill, or undefined when it is not a spell: mago and sanador skills are, by their tier. */
function spellLevel(skillId: string): number | undefined {
  const skill = JOB_SKILLS[skillId];
  return skill && (skill.job === "mago" || skill.job === "sanador") ? skill.tier : undefined;
}

/** The caster and spell level of a resolved d20 rule, when it cast a spell (a canonical act or a legacy skill use). */
function castSpell(outcome: unknown): { casterId: string; level: number } | undefined {
  const resolved = outcome as {
    kind?: unknown; skillId?: unknown; preset?: { id?: unknown }; actor?: { id?: unknown; sheet?: { id?: unknown } };
  } | null;
  const skillId = resolved?.kind === "acted" ? resolved.preset?.id : resolved?.kind === "skill_used" ? resolved.skillId : undefined;
  const casterId = resolved?.kind === "acted" ? resolved.actor?.sheet?.id : resolved?.actor?.id;
  if (typeof skillId !== "string" || typeof casterId !== "string") return undefined;
  const level = spellLevel(skillId);
  return level === undefined ? undefined : { casterId, level };
}

/** Owes the trigger rolls an event earns: the party arriving at a location, or a hero casting a spell. */
export function oweTriggeredRolls(state: Projection, event: CanonEvent, locationBefore: string | undefined, ruleset?: Ruleset) {
  const tables = state.sceneWorld?.tables;
  if (!tables?.tables.size || !state.sessions.has(event.sessionId)) return;
  const { locationId } = partyPlace(state, event.sessionId);
  if (locationId && locationId !== locationBefore) owe(state, event.sessionId, "enter_location", event.seq, () => true);
  if (event.type !== "rule_resolved") return;
  const cast = ruleset?.system ? ruleset.system.spellCast?.(event) : castSpell(event.payload.outcome);
  if (!cast) return;
  owe(state, event.sessionId, "spell_cast", event.seq, ({ triggers }) =>
    triggers!.some((trigger) => trigger.on === "spell_cast" && cast.level >= trigger.minLevel), cast.casterId);
}
