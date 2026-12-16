import assert from "node:assert/strict";
import { test } from "node:test";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { eventSchemaV2 } from "../src/events.js";
import { projectScene, propose, replay, resumeRule, rngDice, startRun } from "../src/index.js";
import type { CanonEvent, Command } from "../src/index.js";
import { resolveRule } from "../src/rolls.js";
import { createMonster, d20Ruleset } from "../src/rulesets/d20/index.js";
import type { CharacterSheet, D20Outcome, MonsterSheet } from "../src/rulesets/d20/index.js";

const ctx = { sessionId: "escape", actor: "table" };
const kit: CampaignPackageV2 = {
  schemaVersion: 2, id: "escape_kit", title: "The Yard", language: "es",
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version }, toneNotes: [], contentToAvoid: [],
  kit: {
    regions: [{ id: "south", name: "Sur" }],
    topologies: [{
      id: "yard", entrySceneId: "yard",
      scenes: [
        { id: "yard", name: "Patio", regionId: "south", x: 0, y: 0, question: "¿Quién sale?",
          npcIds: ["keeper"], features: [{ id: "wall", name: "Muro", initialState: "intacto", states: ["intacto"] }] },
        { id: "porch", name: "Galería", regionId: "south", x: 0, y: 2, question: "¿Qué hay?",
          npcIds: [], features: [] },
        { id: "road", name: "Camino", regionId: "south", x: 0, y: 1, question: "¿Adónde van?",
          terminal: true, npcIds: [], features: [] },
      ],
      routes: [
        { id: "gate", from: "yard", to: "road", method: "travel", requires: [] },
        { id: "walk_to_porch", from: "yard", to: "porch", method: "travel", requires: [] },
        { id: "shortcut", from: "yard", to: "road", method: "travel", requires: ["gate"] },
        { id: "return", from: "porch", to: "yard", method: "travel", requires: [] },
        { id: "fight", from: "yard", to: "porch", method: "combat", npcId: "keeper", requires: [] },
        { id: "talk", from: "yard", to: "porch", method: "social", npcId: "keeper", offerId: "deal", requires: [] },
        { id: "sneak", from: "yard", to: "porch", method: "stealth", featureId: "wall", requires: [] },
      ],
    }],
    objectives: [{ id: "get_out", topologyId: "yard", goal: "Cruzar la galería", routeIds: ["fight", "talk", "sneak"] }],
    npcs: [{ id: "keeper", name: "Vigía", archetype: "Guardia", want: "Quietud", fear: "Lluvia",
      boundary: "Silencio", voice: "Grave", offers: [{ id: "deal", terms: "Esperar", cost: "Tiempo" }] }],
    clues: [], complications: [], twists: [], bosses: [], palettes: [],
  },
};

function hero(id: string, afraid = false): CharacterSheet {
  const made = d20Ruleset.resolve({
    kind: "create_character", id, name: id, job: "guerrero",
    startingWeapon: "espada", stats: { AGI: 2, FUE: 3, VIT: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo", "intimidar", "supervivencia"],
  }, rngDice(() => assert.fail("Unexpected character creation roll")));
  assert.equal(made.kind, "character_created");
  return { ...made.character, zone: "cuerpo_a_cuerpo",
    conditions: afraid ? [{ kind: "asustado", sourceId: null }] : [] };
}

function enemy(id: string, agi: number, def: number, changes?: Partial<MonsterSheet>): MonsterSheet {
  return { ...createMonster("E", { id, name: id, zone: "cuerpo_a_cuerpo" }), agi, def, ...changes };
}

function fight(options: {
  twoHeroes?: boolean; engaged?: MonsterSheet[]; afraid?: boolean; seed?: number; runtime2?: boolean; stunEnemy?: string;
} = {}) {
  const { engaged = [], afraid = false, seed = 17, runtime2 = false, stunEnemy } = options;
  const twoHeroes = options.twoHeroes || Boolean(stunEnemy);
  const log: CanonEvent[] = startRun(kit, seed, ctx);
  if (runtime2) {
    const [run] = log;
    assert.equal(run.type, "run_started");
    const { checkOptions: _, ...payload } = run.payload as typeof run.payload & { checkOptions?: unknown };
    log.splice(0, log.length, eventSchemaV2.parse({
      ...run, payload: { ...payload, runtimeVersion: 2, topologyId: "yard" },
    }));
  }
  const project = () => replay(log, "pinned");
  const record = (command: Command) => {
    const e = propose(log, command, ctx, d20Ruleset);
    log.push(e);
    return e;
  };
  const ana = hero("ana", afraid);
  const bea = { ...hero("bea"),
    ...(engaged.length && !stunEnemy && { zone: "cerca" as const }),
    ...(stunEnemy && { jobSkills: ["tajo_aturdidor"], mp: 3, maxMp: 3 }),
  };
  const monsters = engaged.length ? engaged : [enemy("guard", 1, 12)];
  record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "opening" } });
  for (const sheet of twoHeroes ? [ana, bea] : [ana]) record({ type: "set_sheet", playerId: sheet.id, sheet });
  record({ type: "resolve_rule", action: "roll_initiative", args: {
    combatants: [
      { id: "ana", agi: ana.stats.AGI, isPlayer: true },
      ...(twoHeroes ? [{ id: "bea", agi: bea.stats.AGI, isPlayer: true }] : []),
      ...monsters.map((monster) => ({ id: monster.id, agi: monster.agi, isPlayer: false, monster })),
    ],
  } });
  record({ type: "start_combat", order: [
    { id: "ana", initiative: 30 },
    ...(twoHeroes && !stunEnemy ? [{ id: "bea", initiative: 29 }] : []),
    ...monsters.map(({ id }, i) => ({ id, initiative: 20 - i })),
    ...(stunEnemy ? [{ id: "bea", initiative: 1 }] : []),
  ] });
  const answer = (rollId: string, faces: number[]) => {
    record({ type: "answer_roll", rollId, answer: { faces } });
    return record(resumeRule(project(), rollId));
  };
  const next = () => {
    const turn = record({ type: "next_turn" });
    assert.equal(turn.type, "turn_started");
    return record({ type: "resolve_rule", action: "start_turn", args: { actorId: turn.payload.actor } });
  };
  next();
  if (engaged.length) {
    if (twoHeroes && !stunEnemy) {
      next();
      record({ type: "move_local", sceneId: "yard", cause: { sourceId: "opening" }, actorId: "bea",
        action: "step", targetZone: "cuerpo_a_cuerpo" });
    }
    for (const sheet of engaged) {
      next();
      record({ type: "move_local", sceneId: "yard", cause: { sourceId: "opening" }, actorId: sheet.id,
        action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" });
    }
    if (stunEnemy) {
      next();
      let stun = record({ type: "resolve_rule", action: "act", args: { actorId: "bea",
        targetId: stunEnemy, presetId: "tajo_aturdidor" }, manual: ["bea"] });
      while (stun.type === "roll_requested") {
        const { rollId, request } = stun.payload;
        stun = answer(rollId, Array.from({ length: request.count }, () => request.sides === 20 ? 20 : 1));
      }
      assert.equal(stun.type, "rule_resolved");
    }
    next();
  }

  const flee = (actorId = "ana", exitId = "gate", helpedBy?: string, manual = false) =>
    record({ type: "resolve_rule", action: "flee", args: { actorId, exitId, ...(helpedBy && { helpedBy }) },
      ...(manual && { manual: [actorId] }) });
  return { log, record, project, flee, answer, next, ana, bea, monsters };
}

type FleeResult = {
  kind: string; escaped: boolean; enemyId: string | null;
  check: { dc: number; helpedBy: string | null } | null;
  retaliation: { attackerId: string; target: { sheet: { hp: number } } } | null;
};

function outcome(event: CanonEvent): FleeResult {
  assert.ok("outcome" in event.payload);
  return event.payload.outcome as FleeResult;
}

function attack(actorId: string, targetId: string): Command {
  return { type: "resolve_rule", action: "act", args: { actorId, targetId, presetId: "atacar" },
    manual: [actorId] };
}

test("rejects a zone, disconnected exit or blocked route without spending an action or drawing", () => {
  const game = fight();
  const before = game.project();
  for (const exitId of ["cerca", "return", "shortcut", "fight"]) {
    assert.throws(() => game.flee("ana", exitId), /salida/i);
    assert.deepEqual(game.project(), before);
  }
  assert.equal(game.flee().type, "combat_fled");
});

test("only a boss with a telegraphed stat-block restriction can block the exit", () => {
  const restriction = { exitIds: ["gate"], cue: "Las raíces del guardián cierran el arco." };
  const boss = fight({ engaged: [enemy("boss", 2, 15, { isBoss: true, escapeRestriction: restriction })] });
  const before = boss.project();
  assert.throws(() => boss.flee("ana", "gate", undefined, true), /Las raíces del guardián/);
  assert.deepEqual(boss.project(), before);
  const ordinary = fight({ engaged: [enemy("guard", 2, 15, { escapeRestriction: restriction })] });
  assert.equal(ordinary.flee("ana", "gate", undefined, true).type, "roll_requested");
});

test("uncontested heroes escape independently without rolling, then retreat without rewards", () => {
  const game = fight({ twoHeroes: true });
  game.record({ type: "move_local", sceneId: "yard", cause: { sourceId: "opening" }, actorId: "ana",
    action: "step", targetZone: "cerca" });
  const before = game.project();
  assert.equal(projectScene(before, ctx.sessionId)?.positions.get("ana"), "cerca");
  const first = game.flee("ana", "gate", undefined, true);
  assert.equal(first.type, "rule_resolved");
  assert.deepEqual(first.rng, []);
  assert.equal(outcome(first).check, null);
  assert.equal(outcome(first).escaped, true);
  const fled = game.project().sessions.get(ctx.sessionId)!;
  assert.equal(fled.sceneId, "yard");
  assert.deepEqual(fled.escapePositions?.get("ana"), { sceneId: "yard", exitId: "gate", destinationId: "road" });
  assert.equal(projectScene(game.project(), ctx.sessionId)?.positions.has("ana"), false);
  assert.equal(fled.escapePositions?.has("bea"), false);
  assert.equal(fled.combat?.order.find(({ id }) => id === "ana")?.active, false);
  assert.equal(fled.combat?.order.find(({ id }) => id === "bea")?.active, true);
  assert.deepEqual(fled.initiative, ["bea", "guard"]);
  assert.throws(() => game.flee("ana"), /turno|combate/i);
  game.record({ type: "next_turn" });
  const last = game.flee("bea");
  assert.deepEqual(last.rng, []);
  assert.equal(last.type, "combat_fled");
  const after = game.project();
  assert.equal(after.sessions.get(ctx.sessionId)?.combat, undefined);
  assert.equal(after.sessions.get(ctx.sessionId)?.sceneId, "yard");
  assert.equal(after.nextDrawIndex, before.nextDrawIndex);
  assert.deepEqual(after.party, before.party);
  assert.deepEqual(after.sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard"), game.monsters[0]);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(game.log)), "pinned"), after);
});

test("a hero can escape with a downed ally, but not with a standing one", () => {
  const { record, project, bea } = fight({ twoHeroes: true });
  const fleeCarrying = () => record({ type: "resolve_rule", action: "flee", args: { actorId: "ana", exitId: "gate", carryId: "bea" } });
  assert.throws(fleeCarrying, /aliado caído/);
  record({ type: "set_sheet", playerId: "bea", sheet: { ...bea, hp: 0, caido: true } });
  assert.equal(fleeCarrying().type, "combat_fled");
  const session = project().sessions.get(ctx.sessionId)!;
  assert.equal(session.combat, undefined);
  assert.deepEqual([...session.escapePositions!.keys()], ["ana", "bea"]);
  assert.deepEqual(session.escapePositions!.get("bea"), session.escapePositions!.get("ana"));
});

test("a failed contested escape does not move a downed ally", () => {
  const { record, project, answer, bea } = fight({ twoHeroes: true, engaged: [enemy("guard", 2, 15)] });
  record({ type: "set_sheet", playerId: "bea", sheet: { ...bea, hp: 0, caido: true } });
  const ask = record({ type: "resolve_rule", action: "flee",
    args: { actorId: "ana", exitId: "gate", carryId: "bea" }, manual: ["ana"] });
  assert.equal(ask.type, "roll_requested");
  assert.equal(outcome(answer(ask.payload.rollId, [1])).escaped, false);
  const session = project().sessions.get(ctx.sessionId)!;
  assert.equal(session.escapePositions, undefined);
  assert.equal(session.combat?.order.find(({ id }) => id === "bea")?.active, true);
});

test("a still-downed ally can be carried again after traveling to a new fight", () => {
  const { record, project, next, ana, bea, monsters: [monster] } = fight({ twoHeroes: true, runtime2: true });
  const carry = (exitId: string) => record({
    type: "resolve_rule", action: "flee", args: { actorId: "ana", exitId, carryId: "bea" },
  });
  record({ type: "set_sheet", playerId: "bea", sheet: { ...bea, hp: 0, caido: true } });
  assert.equal(carry("walk_to_porch").type, "combat_fled");
  assert.equal(project().sessions.get(ctx.sessionId)?.escapePositions?.get("bea")?.destinationId, "porch");
  record({ type: "travel", sceneId: "yard", routeId: "walk_to_porch", actorIds: ["ana", "bea"], cause: { sourceId: "ana" } });

  record({ type: "resolve_rule", action: "roll_initiative", args: {
    combatants: [{ id: "ana", agi: ana.stats.AGI, isPlayer: true }, { id: monster.id, agi: monster.agi, isPlayer: false, monster }],
  } });
  record({ type: "start_combat", order: [{ id: "ana", initiative: 30 }, { id: monster.id, initiative: 20 }] });
  next();

  const before = project().sessions.get(ctx.sessionId);
  assert.equal(before?.combat?.order.some(({ id }) => id === "bea"), false);
  assert.equal(carry("return").type, "combat_fled");
  const after = project().sessions.get(ctx.sessionId);
  assert.deepEqual(after?.escapePositions?.get("bea"), { sceneId: "porch", exitId: "return", destinationId: "yard" });
  assert.deepEqual(after?.escapePositions?.get("ana"), after?.escapePositions?.get("bea"));
});

test("scene exits still resolve and replay on a runtime-2 run", () => {
  const game = fight({ runtime2: true });
  assert.equal(game.flee().type, "combat_fled");
  const after = game.project();
  const session = after.sessions.get(ctx.sessionId);
  assert.equal(session?.combat, undefined);
  assert.equal(session?.escapePositions?.get("ana")?.destinationId, "road");
  assert.deepEqual(replay(JSON.parse(JSON.stringify(game.log)), "pinned"), after);
});

test("editing the remaining combat roster does not put an escaped hero back in initiative", () => {
  const game = fight({ twoHeroes: true });
  game.flee();
  game.record({ type: "join_combat", id: "newcomer", initiative: 20 });
  assert.ok(!game.project().sessions.get(ctx.sessionId)?.initiative.includes("ana"));
  game.record({ type: "leave_combat", id: "newcomer", reason: "removed" });
  assert.ok(!game.project().sessions.get(ctx.sessionId)?.initiative.includes("ana"));
});

test("a hero already removed from combat does not prevent the last active hero from retreating", () => {
  const game = fight({ twoHeroes: true });
  game.record({ type: "leave_combat", id: "bea", reason: "removed" });
  const departed = game.project().sessions.get(ctx.sessionId)!;
  assert.equal(departed.combat?.order.find(({ id }) => id === "bea")?.active, false);
  assert.equal(departed.escapePositions?.has("bea") ?? false, false);
  assert.equal(game.flee().type, "combat_fled");
  assert.equal(game.project().sessions.get(ctx.sessionId)?.combat, undefined);
});

test("assisted escape uses AGI and selected enemy DEF, and consumes the helper's action", () => {
  const game = fight({ twoHeroes: true, engaged: [enemy("guard", 2, 15)] });
  const before = game.project();
  assert.equal(before.party.get("bea")?.sheet.zone, "cerca");
  assert.equal(projectScene(before, ctx.sessionId)?.positions.get("bea"), "cuerpo_a_cuerpo");
  assert.throws(() => game.flee("ana", "gate", "ana", true), /ayud/i);
  const ask = game.flee("ana", "gate", "bea", true);
  assert.equal(ask.type, "roll_requested");
  assert.equal(ask.payload.request.keep, "highest");
  assert.equal(ask.payload.request.count, 2);
  assert.deepEqual(ask.payload.request.terms, [{ label: "AGI", value: 2 }]);
  const result = outcome(game.answer(ask.payload.rollId, [2, 15]));
  assert.equal(result.escaped, true);
  assert.deepEqual([result.check?.dc, result.check?.helpedBy], [15, "bea"]);
  assert.deepEqual([...game.project().sceneWorld!.actions.get(ctx.sessionId)!.engagements], []);
  game.next();
  assert.throws(() => game.flee("bea"), /acci[oó]n/i);
  assert.throws(() => game.record(attack("bea", "guard")), /No combat actions remaining/);
});

test("a stun costs the escape helper a separate action on their next available turn", () => {
  const game = fight({ twoHeroes: true, engaged: [enemy("guard", 2, 15)] });
  const ask = game.flee("ana", "gate", "bea", true);
  assert.equal(ask.type, "roll_requested");
  assert.equal(outcome(game.answer(ask.payload.rollId, [2, 15])).escaped, true);
  game.record({ type: "set_sheet", playerId: "bea", sheet: { ...game.bea,
    conditions: [{ kind: "aturdido", sourceId: "guard" }],
  } });

  const startHelperTurn = () => {
    const turn = game.record({ type: "next_turn" });
    assert.equal(turn.type, "turn_started");
    assert.equal(turn.payload.actor, "bea");
    const start = game.record({ type: "resolve_rule", action: "start_turn", args: { actorId: "bea" } });
    assert.equal(start.type, "rule_resolved");
    return start.payload.outcome as Extract<D20Outcome, { kind: "turn_started" }>;
  };

  assert.equal(startHelperTurn().losesAction, true);
  assert.throws(() => game.flee("bea"), /acci[oó]n/i);
  game.next(); // Guard's turn.
  assert.equal(startHelperTurn().losesAction, false);
  assert.throws(() => game.flee("bea"), /acci[oó]n/i);
  assert.throws(() => game.record(attack("bea", "guard")), /No combat actions remaining/);
  game.next(); // Guard's next turn.
  startHelperTurn();
  assert.equal(game.flee("bea").type, "combat_fled");
});

test("Ayuda cancels the normal Asustado disadvantage instead of granting a second die", () => {
  const game = fight({ twoHeroes: true, afraid: true, engaged: [enemy("guard", 2, 15)] });
  const ask = game.flee("ana", "gate", "bea", true);
  assert.equal(ask.type, "roll_requested");
  assert.equal(ask.payload.request.count, 1);
});

test("failure spends the action, keeps engagement and grants one ordinary attack to the fastest foe", () => {
  const game = fight({ engaged: [
    enemy("slow", 1, 12), enemy("z_fast", 3, 17, { attackBonus: 50 }), enemy("a_fast", 3, 14),
  ] });
  const ask = game.flee("ana", "gate", undefined, true);
  assert.equal(ask.type, "roll_requested");
  assert.equal(ask.payload.request.count, 1);
  const resultEvent = game.answer(ask.payload.rollId, [1]);
  assert.equal(resultEvent.type, "rule_resolved");
  const result = outcome(resultEvent);
  assert.equal(result.escaped, false);
  assert.equal(result.check?.dc, 17);
  assert.equal(result.enemyId, "z_fast");
  assert.equal(result.retaliation?.attackerId, "z_fast");
  const state = game.project();
  assert.deepEqual([...state.sceneWorld!.actions.get(ctx.sessionId)!.engagements],
    [["slow", "ana"], ["z_fast", "ana"], ["a_fast", "ana"]]);
  assert.equal(state.sessions.get(ctx.sessionId)?.escapePositions?.has("ana") ?? false, false);
  assert.equal(state.party.get("ana")?.sheet.hp, result.retaliation?.target.sheet.hp);
  assert.throws(() => game.flee(), /acci[oó]n/i);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(game.log)), "pinned"), state);
});

test("failure cannot hand retaliation to a different enemy when the selected enemy cannot attack", () => {
  const game = fight({ stunEnemy: "fast", engaged: [
    enemy("fast", 3, 17, { hp: 100, maxHp: 100 }),
    enemy("slow", 1, 12),
  ] });
  const ask = game.flee("ana", "gate", undefined, true);
  assert.equal(ask.type, "roll_requested");
  const resolved = game.answer(ask.payload.rollId, [1]);
  const result = outcome(resolved);
  assert.equal(result.enemyId, "fast");
  assert.equal(result.escaped, false);
  assert.equal(result.retaliation, null);
  assert.deepEqual(resolved.rng, []);
  assert.throws(() => game.record(attack("ana", "fast")), /No combat actions remaining/);
});

test("a returning enemy uses its new initiative sheet for Huir in the same scene", () => {
  const game = fight({ engaged: [enemy("guard", 2, 15)] });
  game.record({ type: "end_combat", reason: "ended" });
  const guard = enemy("guard", 2, 23);
  game.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "guard", agi: guard.agi, isPlayer: false, monster: guard },
    { id: "ana", agi: game.ana.stats.AGI, isPlayer: true },
  ] } });
  game.record({ type: "start_combat", order: [{ id: "guard", initiative: 20 }, { id: "ana", initiative: 12 }] });
  game.next();
  game.record({ type: "move_local", sceneId: "yard", cause: { sourceId: "opening" }, actorId: "guard",
    action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" });
  game.next();
  const ask = game.flee("ana", "gate", undefined, true);
  assert.equal(ask.type, "roll_requested");
  const result = outcome(game.answer(ask.payload.rollId, [20]));
  assert.equal(result.check?.dc, 23);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(game.log)), "pinned"), game.project());
});

test("re-engaging keeps enemy wounds and position and replays retaliation after initiative clears stun", () => {
  const guard = enemy("guard", 2, 15, { hp: 100, maxHp: 100, zone: "cerca" });
  const game = fight({ engaged: [guard], stunEnemy: guard.id });
  game.record({ type: "leave_combat", id: "bea", reason: "removed" });
  const ask = game.flee("ana", "gate", undefined, true);
  assert.equal(ask.type, "roll_requested");
  assert.equal(game.answer(ask.payload.rollId, [20]).type, "combat_fled");
  const before = game.project().sceneWorld!.actions.get(ctx.sessionId)!;
  const wounded = before.monsters.get(guard.id)!;
  assert.ok(wounded.hp < guard.hp);
  assert.ok(wounded.conditions.some(({ kind }) => kind === "aturdido"));
  assert.equal(before.positions.get(guard.id), "cuerpo_a_cuerpo");
  assert.equal(before.engagements.size, 0);

  game.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: guard.id, agi: guard.agi, isPlayer: false, monster: guard },
    { id: "ana", agi: game.ana.stats.AGI, isPlayer: true },
  ] } });
  game.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "guard", initiative: 12 }] });
  game.next();
  game.record({ type: "move_local", sceneId: "yard", cause: { sourceId: "opening" }, actorId: "ana",
    action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" });
  const retry = game.flee("ana", "gate", undefined, true);
  assert.equal(retry.type, "roll_requested");
  game.record({ type: "answer_roll", rollId: retry.payload.rollId, answer: { faces: [1] } });
  const atEscape = game.project();
  const roster = atEscape.sceneWorld!.actions.get(ctx.sessionId)!.monsters;
  roster.set(guard.id, { ...roster.get(guard.id)!, conditions: guard.conditions });
  const { type: _, ...rule } = resumeRule(atEscape, retry.payload.rollId);
  const recorded = resolveRule(atEscape, d20Ruleset, rule, ctx.sessionId);
  assert.equal(recorded.kind, "resolved");
  const event = eventSchemaV2.parse({ ...ctx, seq: atEscape.seq + 1, type: "rule_resolved",
    payload: { ...rule, outcome: recorded.outcome }, rng: recorded.rng });
  assert.equal(outcome(event).escaped, false);
  assert.equal(outcome(event).retaliation?.attackerId, guard.id);
  game.log.push(event);
  const after = game.project();
  const local = after.sceneWorld!.actions.get(ctx.sessionId)!;
  assert.equal(local.monsters.get(guard.id)?.hp, wounded.hp);
  assert.deepEqual(local.monsters.get(guard.id)?.conditions, guard.conditions);
  assert.equal(local.positions.get(guard.id), "cuerpo_a_cuerpo");
  assert.deepEqual(replay(JSON.parse(JSON.stringify(game.log)), "pinned"), after);
});
