import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { CampaignPackageV2, KitTrigger } from "@astarion/package-schema";
import { openAction, projectDirector, projectScene, propose, routeBlocker, replay, resumeRule, rngDice, startRun } from "../src/index.js";
import { clueProp, DEFAULT_CHECK_OPTIONS, inspirationBalance, pinnedCheckOptions } from "../src/index.js";
import type { CanonEvent, CheckOptions, Command, NpcDialogueCommand, SceneCommand } from "../src/index.js";
import { createMonster, d20Ruleset } from "../src/rulesets/d20/index.js";
import type { CharacterSheet } from "../src/rulesets/d20/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const context = { sessionId: "first", actor: "dm" };
const cause = { sourceId: "fixture" };
type WithoutScope<T> = T extends SceneCommand ? Omit<T, "cause" | "sceneId"> & { sceneId?: string } : never;

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "sluice_kit", title: "The Sluice",
    ruleset: { id: "astarion-d20", version: "0.3.0" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "South" }],
      topologies: [{
        id: "sluice", entrySceneId: "yard",
        scenes: [
          { id: "yard", name: "Yard", regionId: "south", x: 0, y: 0, question: "How do we get in?",
            npcIds: ["guard"],
            features: [{ id: "door", name: "Door", initialState: "locked", states: ["locked", "forced", "open"],
              transitions: [{ id: "force", from: "locked", to: "forced", action: "Force it" },
                { id: "open", from: "forced", to: "open", action: "Push it open" }] }],
            clocks: [{ id: "alarm", name: "Alarm", segments: 2, signal: "Footsteps echo", onFillComplicationId: "bell" }],
          },
          { id: "inside", name: "Inside", regionId: "south", x: 0, y: -1, question: "What changed?",
            npcIds: ["guard"], features: [{ id: "door", name: "Inner door", initialState: "locked", states: ["locked"] }] },
          { id: "end", name: "End", regionId: "south", x: 0, y: -2, question: "What now?",
            terminal: true, npcIds: [], features: [] },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "talk", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
          { id: "back", from: "inside", to: "yard", method: "travel", requires: [] },
          { id: "walk", from: "inside", to: "end", method: "travel", requires: [] },
          { id: "shortcut", from: "yard", to: "end", method: "travel", requires: ["search"] },
        ],
      }],
      npcs: [{ id: "guard", name: "Guard", archetype: "Sentry", want: "Keep the sluice safe",
        fear: "Flooding", boundary: "No open breach", voice: "Blunt",
        offers: [{ id: "proof", terms: "Prove the sluice is safe", cost: "Wait for inspection" }],
      }],
      clues: [{ id: "latch", fact: "The hidden latch opens the door",
        discoveries: [
          { topologyId: "sluice", sceneId: "yard", featureId: "door", method: "inspect" },
          { topologyId: "sluice", sceneId: "yard", npcId: "guard", method: "ask" },
        ],
      }],
      objectives: [{ id: "entry", topologyId: "sluice", goal: "Get inside", routeIds: ["fight", "talk", "search"] }],
      complications: [{ id: "bell", topologyId: "sluice", sceneId: "yard", cue: "A bell rings" }],
      twists: [], bosses: [], palettes: [],
    },
  };
}

function stakesFixture(t: TestContext, dc = 30,
  options?: "success" | "failure" | "natural20" | "success_and_natural20" | { segments: number; failureAmount: number; clockOnSuccess?: boolean },
  run: { secondCheck?: boolean; checks?: Partial<CheckOptions>; prop?: true; triggers?: KitTrigger[] } = {}) {
  const sideEffect = typeof options === "string" ? options : undefined;
  const pressure = typeof options === "object" ? options : undefined;
  const door = { type: "feature", featureId: "door" };
  const release = { type: "feature", featureId: "brace", transitionId: "release" };
  const clock = { type: "clock", clockId: "alarm", amount: 1 };
  const forceDoor = { ...door, transitionId: "force" };
  const authored = kit();
  const yard = authored.kit.topologies[0].scenes[0];
  if (run.triggers) authored.kit.topologies[0].triggers = run.triggers;
  if (run.prop) authored.kit.clues[0].prop = {
    name: "the latch", holderNpcId: "guard", releases: [{ topologyId: "sluice", sceneId: "yard" }],
  };
  yard.features[0].transitions!.push({
    id: "unlatch", from: "locked", to: "open", action: "Release the latch",
  });
  if (sideEffect) yard.features.push({
    id: "brace", name: "Brace", initialState: "set", states: ["set", "loose"],
    transitions: [{ id: "release", from: "set", to: "loose", action: "Release the brace" }],
  });
  if (pressure) {
    yard.clocks![0].segments = pressure.segments;
    yard.pressureMoves = [
      { id: "footsteps", kind: "advance_clock", clockId: "alarm" },
      { id: "approach", kind: "advance_clock", clockId: "alarm" },
    ];
  }
  const forceDoorCheck = {
      id: "force_door", target: door, stat: "FUE", dc, reason: "Force the jammed door",
      help: "I brace the door",
      success: pressure?.clockOnSuccess ? [clock] : [forceDoor,
        ...(sideEffect === "success" || sideEffect === "success_and_natural20" ? [release] : [])],
      failure: pressure?.clockOnSuccess ? [forceDoor] : sideEffect === "failure" ? [release] : [{ ...clock, amount: pressure?.failureAmount ?? 1 }],
      natural20: sideEffect === "natural20" || sideEffect === "success_and_natural20" ? [release]
        : [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }],
      natural1: [clock],
  };
  Object.assign(yard, {
    checks: run.secondCheck ? [forceDoorCheck, { ...forceDoorCheck, id: "shove_door", reason: "Shove the jammed door" }]
      : [forceDoorCheck],
  });
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, actor = context.actor, sessionId = context.sessionId) =>
    log.record(command as Command, { actor, sessionId });
  log.initialize(authored, 12, context, run.checks && { checks: run.checks });
  record({ type: "enter_scene", sceneId: "yard", cause });
  for (const id of ["ana", "bea"]) {
    const sheet: CharacterSheet = {
      id, name: id, job: "guerrero", weapon: "mandoble", armor: "ninguna",
      stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
      trainedSkills: [], jobSkills: [], level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
      inventory: { weapons: [], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
      conditions: [], caido: false, zone: "cerca",
      deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
    };
    record({ type: "set_sheet", playerId: id, sheet });
  }
  const check = (extra: Record<string, unknown> = {}) => record({
    type: "resolve_stakes_check", checkId: "force_door", playerId: "ana", manual: true, ...extra,
  });
  const help = (actor = "bea") => record({
    type: "declare_check_help", checkId: "force_door", playerId: "ana", participation: "I brace the door",
  }, actor);
  const reply = (roll: ReturnType<typeof check>, faces: number[]) => {
    assert.equal(roll.type, "roll_requested");
    const { rollId } = roll.payload;
    record({ type: "answer_roll", rollId, answer: { faces } }, "ana");
    return record(resumeRule(log.project(), rollId));
  };
  return { log, record, check, help, reply, scene: () => projectScene(log.project(), context.sessionId)! };
}

test("a check-gated Feature transition cannot be committed directly", (t) => {
  const { log, record, check, reply, scene } = stakesFixture(t);
  record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" });
  const scope = { sceneId: "yard", transitionId: "force", cause };
  const before = log.read();
  assert.throws(() => record({ ...scope, type: "stunt", actorId: "ana", source: { kind: "feature", id: "door" } }),
    /requires authored check force_door/);
  assert.throws(() => record({ ...scope, type: "transition_feature", featureId: "door" }),
    /requires authored check force_door/);
  assert.deepEqual(log.read(), before);
  assert.equal(scene().features.get("door")?.state, "locked");
  reply(check(), [20]);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.throws(() => record({ ...scope, type: "stunt", actorId: "ana", source: { kind: "feature", id: "door" } }),
    /requires authored check force_door/);
  assert.throws(() => check(), /already succeeded/);
});

test("a kit trigger watching a Feature fires when an authored check moves it", (t) => {
  const { log, record, check, reply, scene } = stakesFixture(t, 30, undefined, { triggers: [{ id: "door_alarm",
    when: { on: "feature_transitioned", sceneId: "yard", featureId: "door" }, then: [{ do: "ambush", npcId: "guard" }] }] });
  record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" });
  const resolved = reply(check(), [20]);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.deepEqual(log.read().filter(({ seq }) => seq > resolved.seq).map(({ type }) => type), ["trigger_fired", "npc_ambushed"]);
  assert.deepEqual(replay(log.read()), log.project());
});

test("a Feature transition that is an exploration check side effect remains a combat stunt", (t) => {
  const { check, log, record, reply, scene } = stakesFixture(t, 30, "success");
  record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }] });
  record({ type: "next_turn" });
  log.record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } }, context, d20Ruleset);
  record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" });
  assert.throws(() => check(), /not an active combat/);
  const stunt = { type: "stunt", sceneId: "yard", cause, actorId: "ana",
    source: { kind: "feature", id: "brace" }, transitionId: "release" };
  const moved = record(stunt);
  assert.equal(moved.type, "feature_transitioned");
  assert.throws(() => record(stunt), /state loose/);
  assert.equal(scene().features.get("brace")?.state, "loose");
  assert.equal(scene().features.get("door")?.state, "locked");
  record({ type: "end_combat", reason: "ended" });
  const resolved = reply(check(), [20]);
  assert.equal(resolved.type, "rule_resolved");
  assert.ok(resolved.payload.outcome && typeof resolved.payload.outcome === "object" && !Array.isArray(resolved.payload.outcome));
  assert.deepEqual(resolved.payload.outcome.effects, [
    { type: "feature", featureId: "door", transitionId: "force" },
    { type: "clue", clueId: "latch", method: "inspect", sourceId: "door" },
  ]);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(scene().features.get("brace")?.changedBy?.seq, moved.seq);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("an authored check applies a side effect that has not happened yet", (t) => {
  const { check, reply, scene } = stakesFixture(t, 10, "success");
  const resolved = reply(check(), [7]);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(scene().features.get("brace")?.state, "loose");
  assert.equal(scene().features.get("brace")?.changedBy?.seq, resolved.seq);
});

test("an already-satisfied natural 20 side effect does not invalidate a check", (t) => {
  const { check, record, reply, scene } = stakesFixture(t, 30, "natural20");
  const released = record({ type: "transition_feature", sceneId: "yard", cause, featureId: "brace", transitionId: "release" });
  reply(check(), [20]);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(scene().features.get("brace")?.changedBy?.seq, released.seq);
});

test("a side effect already satisfied before rolling cannot be the sole consequence of failure", (t) => {
  const { check, log, record } = stakesFixture(t, 30, "failure");
  record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" });
  record({ type: "stunt", sceneId: "yard", cause, actorId: "ana",
    source: { kind: "feature", id: "brace" }, transitionId: "release" });
  const before = log.read();
  assert.throws(() => check(), /no meaningful stakes/);
  assert.deepEqual(log.read(), before);
});

test("a side effect reached during ordinary success cannot satisfy the same roll's critical transition", (t) => {
  const { check, log } = stakesFixture(t, 30, "success_and_natural20");
  const before = log.read();
  assert.throws(() => check(), /Cannot apply transition release from Feature state loose/);
  assert.deepEqual(log.read(), before);
});

test("stakes check commits a failed consequence and disallows an unchanged retry", (t) => {
  const { log, check, reply, scene } = stakesFixture(t);
  const resolved = reply(check(), [7]);
  assert.equal(resolved.type, "rule_resolved");
  assert.equal(scene().features.get("door")?.state, "locked");
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.equal(scene().clocks.get("alarm")?.advancedBy?.seq, resolved.seq);
  const before = log.read();
  assert.throws(() => check(), /unchanged/);
  assert.deepEqual(log.read(), before);
});

test("kept natural 20 passes below DC with its bonus and only declared Ayuda", (t) => {
  const { log, check, help, reply, scene, record } = stakesFixture(t);
  assert.throws(() => help("ana"), /help/);
  assert.throws(() => help("absent"), /help/);
  assert.throws(() => check({ helpSeq: 999 }), /help/);
  const declared = help();
  const offer = check({ helpSeq: declared.seq });
  assert.equal(offer.type, "roll_requested");
  assert.equal(offer.payload.request.count, 2);
  assert.throws(() => record({ type: "answer_roll", rollId: offer.payload.rollId, answer: { faces: [8, 20] } }, "bea"), /owner/);
  const resolved = reply(offer, [8, 20]);
  assert.equal(resolved.type, "rule_resolved");
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(scene().features.get("door")?.changedBy?.seq, resolved.seq);
  assert.deepEqual(scene().clues.get("latch")?.discoveries[0].recipients, ["ana", "bea"]);
  assert.equal(scene().clocks.get("alarm")?.progress, 0);
  const { outcome } = resolved.payload;
  assert.ok(outcome && typeof outcome === "object" && !Array.isArray(outcome));
  assert.equal(outcome.helpedBy, "bea");
  assert.equal(outcome.success, true);
  const tampered = [...log.read().slice(0, -1), {
    ...resolved, payload: { ...resolved.payload, outcome: { ...outcome, success: false } },
  }];
  assert.throws(() => replay(tampered), /replay mismatch/);
});

test("natural 1 commits both the failure and its authorized complication", (t) => {
  const { check, reply, scene } = stakesFixture(t);
  const resolved = reply(check(), [1]);
  assert.equal(scene().features.get("door")?.state, "locked");
  assert.equal(scene().clocks.get("alarm")?.progress, 2);
  assert.equal(scene().consequences[0]?.triggeredBy.seq, resolved.seq);
});

function runStalledTurns(record: ReturnType<typeof stakesFixture>["record"]) {
  for (let turn = 1; turn <= 4; turn++) {
    const event = record({ type: "complete_exploration_turn", sceneId: "yard", turn,
      seatIds: ["ana"], actedIds: ["ana"], passedIds: [] });
    assert.equal(event.rng.length, turn % 2 === 0 ? 1 : 0);
  }
}

for (const scenario of [
  { name: "a full clock leaves the success branch playable", segments: 2, failureAmount: 1, dc: 10, die: 12 },
  { name: "a near-full clock clamps only the overflowing failure effects", segments: 3, failureAmount: 2, dc: 30, die: 1 },
]) {
  test(`Director pressure: ${scenario.name}`, (t) => {
    const { log, record, scene, check, reply } = stakesFixture(t, scenario.dc, scenario);
    runStalledTurns(record);
    assert.equal(scene().clocks.get("alarm")?.progress, 2);
    const priorFill = scene().clocks.get("alarm")?.filledBy?.seq;
    const resolved = reply(check(), [scenario.die]);
    assert.equal(resolved.type, "rule_resolved");
    const passed = scenario.die > 1;
    assert.equal(scene().features.get("door")?.state, passed ? "forced" : "locked");
    assert.deepEqual((resolved.payload.outcome as { effects: unknown[] }).effects, passed
      ? [{ type: "feature", featureId: "door", transitionId: "force" }]
      : [{ type: "clock", clockId: "alarm", amount: 1 }]);
    assert.equal(scene().clocks.get("alarm")?.progress, scenario.segments);
    assert.equal(scene().consequences.length, 1);
    assert.equal(scene().consequences[0]?.triggeredBy.seq, priorFill ?? resolved.seq);
    assert.deepEqual(replay(log.read(), "pinned"), log.project());
  });
}

test("Director pressure: a full clock cannot be the only success effect of a check", (t) => {
  const { log, record, scene, check } = stakesFixture(t, 10, { segments: 2, failureAmount: 1, clockOnSuccess: true });
  runStalledTurns(record);
  assert.equal(scene().clocks.get("alarm")?.progress, 2);
  const before = log.read();
  assert.throws(() => check(), /no meaningful success stakes/);
  assert.deepEqual(log.read(), before);
});

for (const { face, success } of [{ face: 12, success: true }, { face: 2, success: false }]) {
  test(`Director defers a clock reserved by an authored check (${success ? "success" : "failure"})`, (t) => {
    const { log, record, scene, check } = stakesFixture(t, 10, { segments: 2, failureAmount: 1, clockOnSuccess: true });
    const complete = (turn: number) => record({ type: "complete_exploration_turn", sceneId: "yard", turn,
      seatIds: ["ana"], actedIds: ["ana"], passedIds: [] });
    complete(1);
    assert.equal(complete(2).rng.length, 1);
    const requested = check();
    assert.equal(requested.type, "roll_requested");
    const { rollId } = requested.payload;
    complete(3);
    assert.deepEqual(complete(4).rng, []);
    assert.equal(scene().clocks.get("alarm")?.progress, 1);
    record({ type: "answer_roll", rollId, answer: { faces: [face] } }, "ana");
    assert.deepEqual(complete(5).rng, []);

    const resolved = record(resumeRule(log.project(), rollId));
    assert.equal(resolved.type, "rule_resolved");
    assert.equal((resolved.payload.outcome as { success: boolean }).success, success);
    assert.equal(log.project().rolls.get(rollId)?.status, "consumed");
    assert.equal(scene().features.get("door")?.state, success ? "locked" : "forced");
    assert.equal(scene().clocks.get("alarm")?.progress, success ? 2 : 1);
    complete(6);
    complete(7);
    const resumed = complete(8);
    assert.equal(resumed.type, "exploration_turn_completed");
    assert.equal(resumed.payload.pressureMoveId, success ? undefined : "footsteps");
    assert.equal(scene().clocks.get("alarm")?.progress, 2);
    assert.equal(scene().consequences.length, 1);
    assert.equal(scene().clocks.get("alarm")?.filledBy?.seq, success ? resolved.seq : resumed.seq);
    assert.deepEqual(replay(log.read(), "pinned"), log.project());
  });
}

test("Director pressure resumes when an open check's target changes", (t) => {
  const { log, record, scene, check } = stakesFixture(t, 10, { segments: 2, failureAmount: 1 });
  const requested = check();
  assert.equal(requested.type, "roll_requested");
  const { rollId } = requested.payload;
  const complete = (turn: number) => record({ type: "complete_exploration_turn", sceneId: "yard", turn,
    seatIds: ["ana"], actedIds: ["ana"], passedIds: [] });
  complete(1);
  assert.deepEqual(complete(2).rng, []);
  record({ type: "transition_feature", sceneId: "yard", featureId: "door", transitionId: "unlatch", cause });
  complete(3);
  complete(4);
  const pressure = complete(5);
  assert.equal(pressure.type, "exploration_turn_completed");
  assert.equal(pressure.payload.pressureMoveId, "approach");
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.equal(log.project().rolls.get(rollId)?.status, "pending");
  record({ type: "answer_roll", rollId, answer: { faces: [12] } }, "ana");
  assert.throws(() => record(resumeRule(log.project(), rollId)), /its target has changed/);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("Director pressure respects another session's open check during combat", (t) => {
  const { log, record, scene, check, reply } = stakesFixture(t, 10, { segments: 2, failureAmount: 1, clockOnSuccess: true });
  const turn = (turn: number) => record({ type: "complete_exploration_turn", sceneId: "yard", turn,
    seatIds: ["bea"], actedIds: ["bea"], passedIds: [] }, context.actor, "second");
  record({ type: "enter_scene", sceneId: "yard", cause }, context.actor, "second");
  assert.deepEqual(turn(1).rng, []);
  assert.equal(turn(2).rng.length, 1);
  const requested = check();
  assert.equal(requested.type, "roll_requested");
  record({ type: "start_combat", order: [{ id: "ana", initiative: 14 }, { id: "guard", initiative: 9 }] });
  assert.ok(log.project().sessions.get(context.sessionId)?.combat);
  assert.equal(log.project().rolls.get(requested.payload.rollId)?.status, "pending");
  assert.deepEqual(turn(3).rng, []);
  assert.deepEqual(turn(4).rng, []);
  assert.equal(scene().clocks.get("alarm")?.progress, 1);

  record({ type: "end_combat", reason: "party_won" });
  const resolved = reply(requested, [12]);
  assert.equal(resolved.type, "rule_resolved");
  assert.equal((resolved.payload.outcome as { success: boolean }).success, true);
  assert.equal(scene().clocks.get("alarm")?.filledBy?.seq, resolved.seq);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("a prop handoff does not reopen an unchanged check or reset Director pressure", (t) => {
  const { log, record, check, reply } = stakesFixture(t, 30, { segments: 4, failureAmount: 1 }, { prop: true });
  const turn = (n: number) => record({
    type: "complete_exploration_turn", sceneId: "yard", turn: n,
    seatIds: ["ana", "bea"], actedIds: ["ana"], passedIds: ["bea"],
  });
  reply(check(), [6]);
  assert.throws(() => check(), /unchanged/);
  assert.deepEqual(turn(1).rng, []);
  record({ type: "handoff_clue", sceneId: "yard", cause, clueId: "latch", playerId: "ana", fromId: "guard", toId: "ana" });
  assert.equal(clueProp(log.project().sceneWorld!, context.sessionId, "yard", "latch")?.holderId, "ana");
  assert.throws(() => check(), /unchanged/);
  const pressure = turn(2);
  assert.equal(pressure.type, "exploration_turn_completed");
  assert.ok(pressure.payload.pressureMoveId);
});

test("unbound or impossible checks are rejected without offering dice", (t) => {
  const { log, record, check } = stakesFixture(t);
  assert.throws(() => check({ checkId: "tie_moss" }), /authored check/);
  assert.throws(() => record({ type: "resolve_rule", action: "check", args: {} }), /authored check/);
  record({ type: "transition_feature", sceneId: "yard", featureId: "door", transitionId: "unlatch", cause });
  const before = log.read();
  assert.throws(() => check(), /Cannot apply transition/);
  assert.deepEqual(log.read(), before);
});

test("ordinary success commits only its base edge and Ayuda cancels Desventaja", (t) => {
  const { check, help, log, reply, scene, record } = stakesFixture(t, 10);
  const sheet = log.project().party.get("ana")!.sheet;
  record({ type: "set_sheet", playerId: "ana", sheet: { ...sheet,
    conditions: [{ kind: "asustado", sourceId: null }] } });
  assert.throws(() => record({ type: "declare_check_help", checkId: "force_door", playerId: "ana",
    participation: "I stand nearby" }, "bea"), /Invalid help/);
  const roll = check({ helpSeq: help().seq });
  assert.equal(roll.type, "roll_requested");
  assert.equal(roll.payload.request.count, 1);
  const result = reply(roll, [7]);
  assert.equal(result.type, "rule_resolved");
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(scene().clues.size, 0);
  assert.equal(scene().clocks.get("alarm")?.progress, 0);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("cancelling an answered roll cannot be used to fish for new dice", (t) => {
  const { check, log, record, scene } = stakesFixture(t);
  const roll = check();
  assert.equal(roll.type, "roll_requested");
  const { rollId } = roll.payload;
  assert.throws(() => record({ type: "answer_roll", rollId, answer: { faces: [6] } }, "ana", "second"), /another session/);
  record({ type: "answer_roll", rollId, answer: { faces: [6] } }, "ana");
  assert.throws(() => record({ type: "cancel_roll", rollId }), /must commit/);
  const result = record(resumeRule(log.project(), rollId));
  assert.equal(result.type, "rule_resolved");
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.throws(() => check(), /unchanged/);
  assert.equal(log.project().nextDrawIndex, 0);
});

function legalityFixture(attackRange?: "cerca", job: "mago" | "asesino" = "mago") {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  log.initialize(kit(), 12, context);
  const record = (command: Record<string, unknown>) => log.record(command as Command, context);
  record({ type: "enter_scene", sceneId: "yard", cause });
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job,
    stats: { FUE: 3, INT: 2, VIT: 1, AGI: 0, PER: -1 },
    trainedSkills: ["medicina", "sigilo", "percibir"], startingWeapon: job === "mago" ? "baston" : "daga",
    consumables: { pocion_vida: 0, pocion_mana: 1 },
  }, rngDice(() => 1));
  assert.equal(created.kind, "character_created");
  const hero = { ...created.character, zone: "cerca", mp: 0 };
  const monster = createMonster("E", { id: "guard", name: "Guard", zone: "cerca", attackRange });
  record({ type: "set_sheet", playerId: "ana", sheet: hero });
  record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "guard", agi: monster.agi, isPlayer: false, monster },
  ] } });
  return { log, record, hero, monster };
}

test("redesign action authorization uses canonical ownership, cost and range before dice", () => {
  const { log, record, hero } = legalityFixture();
  try {
    record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    const before = log.project();
    const request = (action: string, args: object) => record({ type: "resolve_rule", action, args, manual: ["ana"] });
    assert.throws(() => request("stunt", { actorId: "ana", targetId: "guard", source: { kind: "skill", id: hero.jobSkills[0] } }), /Not enough MP/);
    assert.throws(() => request("stunt", { actorId: "ana", targetId: "ana", source: { kind: "skill", id: "curar" } }), /source/i);
    assert.throws(() => request("stunt", { actorId: "ana", targetId: "ana", source: { kind: "item", id: "pocion_vida" } }), /no 'pocion_vida' left/);
    assert.throws(() => request("act", { actorId: "ana", targetId: "guard", presetId: "atacar" }), /out of range/);
    assert.throws(() => request("act", { actorId: "ana", targetId: "guard", presetId: "atacar", ranged: true }), /ranged/);
    assert.throws(() => request("improvise", {}), /actorId/);
    assert.throws(() => request("check", { kind: "improvise" }), /override/);
    assert.equal(log.project().seq, before.seq);
    assert.equal(log.project().nextDrawIndex, before.nextDrawIndex);
    assert.equal(log.project().rolls.size, 0);
    record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" });
    const roll = request("act", { actorId: "ana", targetId: "guard", presetId: "atacar" });
    assert.equal(roll.type, "roll_requested");
    record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces: [1] } });
    record({ type: "resolve_rule", action: "act", args: roll.payload.pending.args, manual: ["ana"], rolls: [roll.payload.rollId] });
    assert.throws(() => request("stunt", { actorId: "ana", targetId: "guard", source: { kind: "weapon", id: "baston" } }), /No combat actions/);
    assert.equal(replay(log.read(), "pinned").rolls.get(roll.payload.rollId)?.status, "consumed");
  } finally { log.close(); }
});

test("scene-world improvisation uses canonical sheets, range, costs and the combat action budget", () => {
  const { log, record, hero } = legalityFixture();
  try {
    const improvisation = {
      id: "trabar_con_baston", name: "Trabar con bastón", target: "enemy", range: "cuerpo_a_cuerpo",
      roll: { kind: "check", stat: "FUE", difficulty: "media" },
      effects: [{ kind: "condition", condition: "derribado" }],
    };
    const request = (args: object = {}) => record({
      type: "resolve_rule", action: "improvise", args: { actorId: "ana", targetId: "guard", improvisation, ...args },
      manual: ["ana"],
    });
    assert.throws(() => request(), /active combat/);
    record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] });
    record({ type: "next_turn" });
    assert.throws(() => request(), /turn start/);
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    const before = log.project();
    assert.throws(() => request({ actor: { actorKind: "character", sheet: hero } }), /unrecognized_keys[\s\S]*"actor"/);
    assert.throws(() => request({ targetId: "absent" }), /Unknown combatant/);
    assert.throws(() => request(), /out of range/);
    assert.equal(log.project().seq, before.seq);
    assert.equal(log.project().nextDrawIndex, before.nextDrawIndex);
    record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" });
    assert.throws(() => request({ improvisation: { ...improvisation, consumedItemIds: ["pocion_vida"] } }), /no 'pocion_vida' left/);
    const roll = request();
    assert.equal(roll.type, "roll_requested");
    record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces: [20] } });
    const resolved = record(resumeRule(log.project(), roll.payload.rollId));
    assert.equal(resolved.type, "rule_resolved");
    const projected = replay(log.read(), "pinned");
    assert.equal(projected.sceneWorld?.actions.get(context.sessionId)?.monsters.get("guard")?.conditions[0]?.kind, "derribado");
    assert.throws(() => request(), /No combat actions remaining/);
  } finally { log.close(); }
});

test("an untargeted narrative improvisation is the actor's own check, while one with effects still needs a target", () => {
  const { log, record } = legalityFixture();
  try {
    const look = { id: "mirar_alrededor", name: "Mirar alrededor", target: "any",
      roll: { kind: "check", stat: "PER", skill: "percibir", difficulty: "media" }, effects: [] };
    const request = (improvisation: object) => record({ type: "resolve_rule", action: "improvise", args: { actorId: "ana", improvisation } });
    const resolved = request(look);
    assert.ok(resolved.type === "rule_resolved");
    const outcome = resolved.payload.outcome as { target: { sheet: { id: string } }; check: unknown };
    assert.equal(outcome.target.sheet.id, "ana");
    assert.ok(outcome.check);
    assert.throws(() => request({ ...look, effects: [{ kind: "condition", condition: "derribado" }] }), /requires a target/);
  } finally { log.close(); }
});

test("retry reuses canonical movement without sealing the submission or spending its attack", () => {
  const { log, record } = legalityFixture();
  try {
    const actionId = "attack_guard";
    record({ type: "accept_action", actionId, turn: 1, playerId: "ana", input: "a".repeat(64) });
    record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    const move = { type: "move_local", sceneId: "yard", cause, actorId: "ana",
      action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" } as const;
    const moved = log.record(move, context, d20Ruleset, {
      id: "first_move", step: { turn: 1, id: "first_attempt" },
    });
    const afterMove = log.project();
    assert.equal(openAction(afterMove, "ana")?.actionId, actionId);
    assert.deepEqual(log.record(move, context, d20Ruleset, {
      id: "retry_move", expectedSeq: afterMove.seq, step: { turn: 1, id: "retry" },
      resumes: { steps: ["first_attempt"], after: 0 },
    }), moved);
    assert.deepEqual(log.project(), afterMove);
    assert.throws(() => record({ ...move, targetZone: "cerca", targetId: undefined }), /Already moved/);

    const attack = { type: "resolve_rule", action: "act",
      args: { actorId: "ana", targetId: "guard", presetId: "atacar" } } as const;
    log.transaction((append) => {
      assert.equal(append(attack, context).type, "rule_resolved");
      assert.equal(append({ type: "resolve_action", actionId }, context).type, "action_resolved");
    });
    assert.throws(() => record(attack), /No combat actions remaining/);
    assert.throws(() => record({ type: "resolve_action", actionId }), /not open/);
    const after = replay(log.read(), "pinned");
    assert.equal(after.actions.get(actionId)?.status, "resolved");
    assert.equal(projectScene(after, context.sessionId)?.id, "yard");
    assert.equal(log.read().filter(({ type }) => type === "local_moved").length, 1);
  } finally { log.close(); }
});

test("monster attacks use recorded stat-block range, not a proposed exemption", () => {
  for (const attackRange of [undefined, "cerca"] as const) {
    const { log, record } = legalityFixture(attackRange);
    try {
      record({ type: "start_combat", order: [{ id: "guard", initiative: 12 }, { id: "ana", initiative: 10 }] });
      record({ type: "next_turn" });
      record({ type: "resolve_rule", action: "start_turn", args: { actorId: "guard" } });
      const attack = () => record({ type: "resolve_rule", action: "stunt",
        args: { actorId: "guard", targetId: "ana", source: { kind: "monster", id: "guard" } } });
      if (attackRange) assert.equal(attack().type, "rule_resolved");
      else assert.throws(attack, /out of range/);
    } finally { log.close(); }
  }
});

test("a combat turn must resolve its start effects before actions, movement or advancing", () => {
  const { log, record, hero } = legalityFixture();
  try {
    record({ type: "set_sheet", playerId: "ana", sheet: { ...hero,
      conditions: [{ kind: "envenenado", sourceId: "guard" }, { kind: "aturdido", sourceId: "guard" }] } });
    record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] });
    record({ type: "next_turn" });
    const before = log.project();
    const action = { type: "resolve_rule", action: "act", args: { actorId: "ana", presetId: "pocion_mana", targetId: "ana" } };
    const move = { type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "lejos" };
    for (const command of [action, move, { type: "next_turn" }]) assert.throws(() => record(command), /Resolve turn start/);
    assert.equal(log.project().seq, before.seq);
    const started = record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    assert.equal(started.rng.length, 1);
    assert.throws(() => record(action), /No combat actions remaining/);
    record(move);
    record({ type: "next_turn" });
  } finally { log.close(); }
});

test("scene entry and exit cannot detach a running combat from its roster", () => {
  const { log, record } = legalityFixture();
  try {
    record({ type: "start_combat", order: [{ id: "guard", initiative: 12 }, { id: "ana", initiative: 10 }] });
    const enter = { type: "enter_scene", sceneId: "inside", cause, routeId: "fight" };
    assert.throws(() => record(enter), /change scenes during combat/);
    assert.throws(() => record({ type: "exit_scene", sceneId: "yard", cause }), /change scenes during combat/);
    assert.equal(projectScene(log.project(), context.sessionId)?.id, "yard");
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "guard" } });
    record({ type: "end_combat", reason: "ended" });
    record(enter);
    assert.equal(projectScene(log.project(), context.sessionId)?.id, "inside");
  } finally { log.close(); }
});

test("a defender engaged at Cerca can spend a local move to break engagement without changing zones", () => {
  const { log, record } = legalityFixture();
  try {
    const move = { type: "move_local", sceneId: "yard", cause, action: "step" };
    record({ type: "start_combat", order: [{ id: "guard", initiative: 12 }, { id: "ana", initiative: 10 }] });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "guard" } });
    record({ ...move, actorId: "guard", targetZone: "cuerpo_a_cuerpo", targetId: "ana" });
    assert.equal(log.project().sceneWorld?.actions.get(context.sessionId)?.engagements.get("guard"), "ana");
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    record({ ...move, actorId: "ana", targetZone: "cerca" });
    const state = log.project();
    assert.equal(state.sceneWorld?.actions.get(context.sessionId)?.engagements.size, 0);
    assert.equal(projectScene(state, context.sessionId)?.positions.get("ana"), "cerca");
    assert.throws(() => record({ ...move, actorId: "ana", targetZone: "lejos" }), /Already moved/);
  } finally { log.close(); }
});

test("a downed ally in initiative does not qualify as a flanker", () => {
  const { log, record, hero } = legalityFixture(undefined, "asesino");
  try {
    const ally = { ...hero, id: "bea", name: "Bea" };
    record({ type: "set_sheet", playerId: "ana", sheet: { ...hero, mp: hero.maxMp } });
    record({ type: "set_sheet", playerId: "bea", sheet: ally });
    const move = { type: "move_local", sceneId: "yard", cause, action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" };
    record({ type: "start_combat", order: [
      { id: "bea", initiative: 14 }, { id: "guard", initiative: 12 }, { id: "ana", initiative: 10 },
    ] });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "bea" } });
    record({ ...move, actorId: "bea" });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "guard" } });
    record({ type: "set_sheet", playerId: "bea", sheet: { ...ally, hp: 0, caido: true } });
    record({ type: "next_turn" });
    record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
    record({ ...move, actorId: "ana" });
    const strike = () => record({ type: "resolve_rule", action: "act", manual: ["ana"],
      args: { actorId: "ana", targetId: "guard", presetId: "golpe_en_las_sombras" } });
    assert.throws(strike, /needs a target that has not acted yet or is engaged with an ally/);
    record({ type: "set_sheet", playerId: "bea", sheet: ally });
    assert.equal(strike().type, "roll_requested");
  } finally { log.close(); }
});

test("movement is local to one actor or explicit route travel, and Feature stunts use reachable authored transitions", () => {
  const { log, record, hero } = legalityFixture();
  try {
    record({ type: "set_sheet", playerId: "bea", sheet: { ...hero, id: "bea", name: "Bea" } });
    const move = { type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step" };
    const stunt = { type: "stunt", sceneId: "yard", cause, actorId: "ana", source: { kind: "feature", id: "door" }, transitionId: "force" };
    const potion = { type: "resolve_rule", action: "stunt", args: { actorId: "ana", targetId: "ana",
      source: { kind: "item", id: "pocion_mana" } } };
    assert.equal(record(potion).type, "rule_resolved");
    assert.throws(() => record(potion), /no 'pocion_mana' left/);
    assert.throws(() => record(stunt), /out of range/);
    record({ ...move, targetZone: "cuerpo_a_cuerpo" });
    const view = projectScene(log.project(), context.sessionId)!;
    assert.equal(view.id, "yard");
    assert.deepEqual([...view.positions], [["ana", "cuerpo_a_cuerpo"]]);
    assert.equal(log.project().world.partyLocationId, null);
    assert.equal(record(stunt).type, "feature_transitioned");
    assert.equal(projectScene(log.project(), context.sessionId)!.features.get("door")?.state, "forced");
    assert.throws(() => record(stunt), /forced/);
    record({ type: "enter_scene", sceneId: "inside", routeId: "search", cause });
    const travel = { type: "travel", sceneId: "inside", cause, routeId: "back" };
    assert.throws(() => record({ ...travel, actorIds: ["ana"] }), /every hero present/);
    record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }] });
    assert.throws(() => record({ ...travel, actorIds: ["ana", "bea"] }), /during combat/);
    record({ type: "end_combat", reason: "ended" });
    record({ ...travel, actorIds: ["ana", "bea"] });
    assert.equal(projectScene(replay(log.read(), "pinned"), context.sessionId)?.id, "yard");
  } finally { log.close(); }
});

function directorFixture() {
  const campaign = kit();
  campaign.kit.topologies[0].scenes[0].pressureMoves = [
    { id: "footsteps", kind: "advance_clock", clockId: "alarm" },
    { id: "approach", kind: "advance_clock", clockId: "alarm" },
  ];
  campaign.kit.topologies[0].scenes[1].pressureMoves = [
    { id: "water", kind: "cue", cue: "Water laps against the steps" },
  ];
  const log = new SqliteCanonLog(":memory:");
  const record = (command: Command, eventContext = context) => log.record(command, eventContext);
  return {
    log,
    start: () => {
      log.initialize(campaign, 12, context);
      record({ type: "enter_scene", sceneId: "yard", cause });
    },
    record,
    scene: () => projectScene(log.project(), context.sessionId)!,
    turn: (turn: number, actedIds = ["ana"], passedIds: string[] = []) => {
      const result = record({ type: "complete_exploration_turn", sceneId: "yard", turn,
        seatIds: ["ana", "bea", "caro"], actedIds, passedIds });
      assert.equal(result.type, "exploration_turn_completed");
      return result;
    },
  };
}

test("Director draws once after two engaged turns, fills the seeded clock, and never repeats a move", (t) => {
  const { log, start, scene, turn } = directorFixture();
  t.after(() => log.close());
  start();
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  assert.deepEqual(turn(1).rng, []);
  t.mock.timers.tick(90_000);
  assert.equal(scene().clocks.get("alarm")?.progress, 0);
  assert.deepEqual(turn(2, [], ["bea"]).rng, []);
  const first = turn(3);
  assert.deepEqual(first.rng, [{ index: 0, bound: 2, value: 2 }]);
  assert.equal(first.payload.pressureMoveId, "approach");
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  const beforeRetry = log.read();
  assert.throws(() => turn(3), /already completed/);
  assert.deepEqual(log.read(), beforeRetry);
  assert.deepEqual(turn(4).rng, []);
  const second = turn(5);
  assert.deepEqual(second.rng, [{ index: 1, bound: 1, value: 1 }]);
  assert.equal(second.payload.pressureMoveId, "footsteps");
  assert.equal(scene().clocks.get("alarm")?.progress, 2);
  assert.equal(scene().clocks.get("alarm")?.filledBy?.seq, second.seq);
  assert.deepEqual(scene().consequences.map(({ cue }) => cue), ["A bell rings"]);
  assert.deepEqual(turn(6).rng, []);
  assert.deepEqual(turn(7).rng, []);
  assert.equal(scene().consequences.length, 1);
  assert.throws(() => replay([...beforeRetry.slice(0, -1),
    { ...first, rng: [{ index: 0, bound: 2, value: 1 }] }]), /RNG/);
});

test("Director pause, real progress and spotlight decline survive replay without consuming a turn", (t) => {
  const { log, start, record, scene, turn } = directorFixture();
  t.after(() => log.close());
  start();
  const first = turn(1);
  assert.equal(first.payload.invitedId, "bea");
  record({ type: "decline_spotlight", sceneId: "yard", playerId: "bea" });
  record({ type: "set_pressure_paused", paused: true });
  assert.equal(projectDirector(log.project(), context.sessionId)?.paused, true);
  assert.equal(turn(2).payload.invitedId, "caro");
  assert.deepEqual(turn(3).rng, []);
  record({ type: "set_pressure_paused", paused: false });
  record({ type: "reveal_clue", sceneId: "yard", cause, clueId: "latch",
    sourceId: "door", method: "inspect", recipients: ["ana"] });
  assert.deepEqual(turn(4).rng, []);
  record({ type: "reveal_clue", sceneId: "yard", cause, clueId: "latch",
    sourceId: "door", method: "inspect", recipients: ["ana"] });
  assert.deepEqual(turn(5).rng, []);
  assert.equal(turn(6).rng.length, 1);
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(log.read()))), log.project());
  assert.equal(log.project().sessions.get(context.sessionId)?.combat, undefined);
});

test("Director counts first clue disclosure per session, even for the same seat", (t) => {
  const { log, start, record } = directorFixture();
  t.after(() => log.close());
  start();
  const second = { ...context, sessionId: "second" };
  const reveal: Command = { type: "reveal_clue", sceneId: "yard", cause, clueId: "latch",
    sourceId: "door", method: "inspect", recipients: ["ana"] };
  const turn = (id: number) => record({ type: "complete_exploration_turn", sceneId: "yard", turn: id,
    seatIds: ["ana"], actedIds: ["ana"], passedIds: [] }, second);
  record(reveal);
  record({ type: "enter_scene", sceneId: "yard", cause }, second);
  assert.equal(projectScene(log.project(), second.sessionId)?.clues.size, 0);
  assert.equal(turn(1).rng.length, 0);
  record(reveal, second);
  assert.equal(projectScene(log.project(), second.sessionId)?.clues.size, 1);
  assert.equal(turn(2).rng.length, 0);
  assert.equal(turn(3).rng.length, 0);
  assert.equal(turn(4).rng.length, 1);
});

test("Director counts both stalled turns after taking a new route into a scene", (t) => {
  const { log, start, record, turn } = directorFixture();
  t.after(() => log.close());
  start();
  turn(1);
  record({ type: "enter_scene", sceneId: "inside", routeId: "talk", cause });
  const insideTurn = (id: number) => record({ type: "complete_exploration_turn", sceneId: "inside", turn: id,
    seatIds: ["ana"], actedIds: ["ana"], passedIds: [] });
  assert.deepEqual(insideTurn(2).rng, []);
  assert.deepEqual(insideTurn(3).rng, [{ index: 0, bound: 1, value: 1 }]);
  assert.deepEqual(projectScene(log.project(), context.sessionId)?.pressureCues.map(({ cue }) => cue),
    ["Water laps against the steps"]);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "mago",
    stats: { FUE: 3, INT: 2, VIT: 1, AGI: 0, PER: -1 },
    trainedSkills: ["medicina", "sigilo", "percibir"], startingWeapon: "baston",
    consumables: { pocion_vida: 0, pocion_mana: 1 },
  }, rngDice(() => 1));
  assert.equal(created.kind, "character_created");
  record({ type: "set_sheet", playerId: "ana", sheet: created.character });
  record({ type: "travel", sceneId: "inside", routeId: "back", actorIds: ["ana"], cause });
  assert.deepEqual(turn(4).rng, []);
  assert.equal(turn(5).rng.length, 1);
});

test("scene state, discoveries, scoped dialogue and clock consequences survive a SQLite restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-scenes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "run.sqlite");
  let log = new SqliteCanonLog(path);
  const record = (command: WithoutScope<SceneCommand>) => log.record({ ...command, sceneId: command.sceneId ?? "yard", cause }, context);
  const scene = () => projectScene(log.project(), context.sessionId)!;
  try {
    log.initialize(kit(), 12, context);
    assert.equal(log.project().run.runtimeVersion, 3);
    assert.equal(scene(), undefined);
    assert.throws(() => record({ type: "enter_scene", sceneId: "inside" }), /entry scene/);
    record({ type: "enter_scene", sceneId: "yard" });
    assert.deepEqual(scene().reachableExits.map(({ id }) => id), ["fight", "talk", "search"]);
    assert.equal(scene().features.get("door")?.state, "locked");
    assert.throws(() => record({ type: "transition_feature", featureId: "door", transitionId: "open" }), /locked/);
    const forced = record({ type: "transition_feature", featureId: "door", transitionId: "force" });
    assert.throws(() => record({ type: "transition_feature", featureId: "door", transitionId: "force" }), /forced/);
    log.record({ type: "transition_feature", sceneId: "yard", featureId: "door", transitionId: "open",
      cause: { ...cause, eventSeq: forced.seq } }, context);
    assert.throws(() => record({ type: "reveal_clue", clueId: "latch", method: "trigger", sourceId: "door",
      recipients: ["ana"] }), /discovery/);
    record({ type: "reveal_clue", clueId: "latch", method: "inspect", sourceId: "door", recipients: ["ana"] });
    record({ type: "change_npc_disposition", npcId: "guard", disposition: "friendly" });
    record({ type: "record_npc_utterance", npcId: "guard", gist: "Try the latch.", disclosures: ["latch"],
      recipients: ["bea"] });
    record({ type: "advance_clock", clockId: "alarm", amount: 1 });
    assert.equal(scene().clocks.get("alarm")?.filledBy, undefined);
    assert.throws(() => record({ type: "advance_clock", clockId: "alarm", amount: 2 }), /remaining/);
    const fill = record({ type: "advance_clock", clockId: "alarm", amount: 1 });
    assert.throws(() => record({ type: "advance_clock", clockId: "alarm", amount: 1 }), /remaining/);
    const state = log.project();
    log.close();
    log = new SqliteCanonLog(path);
    assert.deepEqual(log.project(), state);
    assert.equal(scene().features.get("door")?.state, "open");
    assert.equal(scene().features.get("door")?.changedBy?.cause.eventSeq, forced.seq);
    assert.equal(scene().npcs.get("guard")?.disposition, "friendly");
    assert.deepEqual(scene().npcs.get("guard")?.utterances[0].recipients, ["bea"]);
    assert.equal(scene().clues.get("latch")?.fact, "The hidden latch opens the door");
    assert.deepEqual(scene().clues.get("latch")?.discoveries.map(({ recipients }) => recipients),
      [["ana"], ["bea"]]);
    assert.equal(scene().clocks.get("alarm")?.filledBy?.seq, fill.seq);
    assert.deepEqual(scene().consequences.map(({ id, cue }) => [id, cue]),
      [["bell", "A bell rings"]]);
    assert.throws(() => replay([...log.read().slice(0, -1), { ...fill, rng: [{ index: 0, bound: 6, value: 1 }] }]),
      /RNG draw count/);
    assert.throws(() => record({ type: "enter_scene", sceneId: "end", routeId: "shortcut" }), /reachable exit/);
    const inside = record({ type: "enter_scene", sceneId: "inside", routeId: "search" });
    assert.equal(scene().features.get("door")?.state, "locked");
    assert.equal(scene().npcs.get("guard")?.disposition, "friendly");
    assert.deepEqual(scene().npcs.get("guard")?.utterances, []);
    assert.throws(() => record({ type: "transition_feature", featureId: "door", transitionId: "force" }), /active scene/);
    assert.throws(() => record({ type: "record_npc_utterance", sceneId: "inside", npcId: "guard", gist: "Try the latch.",
      disclosures: ["latch"], recipients: ["ana"] }), /discovery/);
    record({ type: "enter_scene", sceneId: "yard", routeId: "back" });
    assert.equal(scene().features.get("door")?.state, "open");
    assert.ok(scene().reachableExits.some(({ id }) => id === "shortcut"));
    const exit = record({ type: "exit_scene", sceneId: "yard" });
    assert.equal(scene(), undefined);
    assert.throws(() => record({ type: "advance_clock", clockId: "alarm", amount: 1 }), /active scene/);
    record({ type: "enter_scene", sceneId: "end", routeId: "shortcut" });
    assert.deepEqual(scene().reachableExits, []);
    const visits = log.project().sceneWorld?.visits.get(context.sessionId);
    assert.equal(visits?.[0].exited?.seq, inside.seq);
    assert.equal(visits?.[2].exited?.seq, exit.seq);
    const second = { ...context, sessionId: "second" };
    log.record({ type: "enter_scene", sceneId: "yard", cause }, second);
    const newSession = projectScene(log.project(), second.sessionId);
    assert.equal(newSession?.features.get("door")?.state, "open");
    assert.equal(newSession?.clues.size, 0);
    assert.deepEqual(newSession?.npcs.get("guard")?.utterances, []);
    assert.deepEqual(newSession?.reachableExits.map(({ id }) => id), ["fight", "talk", "search"]);
  } finally {
    log.close();
  }
});

const dialogue = {
  type: "npc_dialogue", sceneId: "yard", npcId: "guard", recipients: ["ana"], cause,
} as const satisfies Omit<NpcDialogueCommand, "response">;
const answer = { ...dialogue, response: { kind: "answer", clueId: "latch" } } satisfies NpcDialogueCommand;
const refusal = { ...dialogue, response: { kind: "refusal", reason: "boundary" } } satisfies NpcDialogueCommand;
const gatedRefusal = {
  ...dialogue, response: { kind: "refusal", reason: "gated", clueId: "latch" },
} satisfies NpcDialogueCommand;

function dialogueLog(input = kit()) {
  const log = new SqliteCanonLog(":memory:");
  log.initialize(input, 12, context);
  log.record({ type: "set_sheet", playerId: "ana", sheet: {} }, context);
  log.record({ type: "enter_scene", sceneId: "yard", cause }, context);
  return log;
}

function speak(log: SqliteCanonLog, fixture: NpcDialogueCommand, gist: string, disclosures: string[]) {
  const event = log.record(fixture, context);
  assert.equal(event.type, "npc_utterance");
  assert.equal(event.payload.gist, gist);
  assert.deepEqual(event.payload.disclosures, disclosures);
  assert.deepEqual(event.payload.response, fixture.response);
  const projected = projectScene(log.project(), context.sessionId);
  const heard = projected?.npcs.get("guard")?.utterances.at(-1);
  assert.equal(heard?.gist, gist);
  assert.deepEqual(heard?.recipients, ["ana"]);
  assert.deepEqual(heard?.disclosures, disclosures);
  assert.deepEqual(heard?.response, fixture.response);
  assert.equal(heard?.seq, event.seq);
  assert.deepEqual([...projected!.clues.keys()], disclosures);
  return event;
}

test("NPC dialogue commits a known answer and its recipient-scoped discovery", (t) => {
  const log = dialogueLog();
  t.after(() => log.close());
  const event = speak(log, answer, "The hidden latch opens the door", ["latch"]);
  t.diagnostic(JSON.stringify(event.payload));
  assert.throws(() => replay([...log.read().slice(0, -1), {
    ...event, payload: { ...event.payload, gist: "I promise you'll be safe." },
  }]), /authored dialogue/);
});

test("NPC dialogue commits a public boundary refusal without a discovery", (t) => {
  const log = dialogueLog();
  t.after(() => log.close());
  const event = speak(log, refusal, "En eso no puedo ceder.", []);
  t.diagnostic(JSON.stringify(event.payload));
  const historical = [...log.read().slice(0, -1), { ...event, payload: { ...event.payload, gist: "No open breach" } }];
  assert.equal(replay(historical).sceneWorld?.npcs.get("guard")?.utterances.at(-1)?.gist, "No open breach");
});

test("NPC dialogue keeps the agenda private and proposes an offer without sealing it", (t) => {
  const log = dialogueLog();
  t.after(() => log.close());
  const event = speak(log, { ...dialogue, response: { kind: "agenda" } }, "Prefiero guardarme eso.", []);
  const historical = [...log.read().slice(0, -1), { ...event, payload: { ...event.payload, gist: "Keep the sluice safe" } }];
  assert.equal(replay(historical).sceneWorld?.npcs.get("guard")?.utterances.at(-1)?.gist, "Keep the sluice safe");
  speak(log, { ...dialogue, response: { kind: "offer", offerId: "proof" } }, "Prove the sluice is safe", []);
  assert.throws(() => log.record({ ...dialogue, response: { kind: "offer", offerId: "unknown" } }, context), /no offer/);
  speak(log, { ...dialogue, response: { kind: "deal", offerId: "proof" } }, "Prove the sluice is safe", []);
  assert.throws(() => log.record({ ...dialogue, response: { kind: "offer", offerId: "proof" } }, context), /already struck/);
});

test("NPC dialogue can acknowledge a sealed deal but cannot acknowledge an open offer", (t) => {
  const log = dialogueLog();
  t.after(() => log.close());
  const acknowledgment = { ...dialogue, response: { kind: "acknowledge", offerId: "proof" } } satisfies NpcDialogueCommand;
  assert.throws(() => log.record(acknowledgment, context), /has not been struck/);
  speak(log, { ...dialogue, response: { kind: "deal", offerId: "proof" } }, "Prove the sluice is safe", []);
  speak(log, acknowledgment, "Prove the sluice is safe", []);
});

test("NPC dialogue withholds a gated clue until the current Feature state allows its reveal", (t) => {
  const input = kit();
  const ask = {
    topologyId: "sluice", sceneId: "yard", npcId: "guard", method: "ask",
    answer: "Use the latch, quick.",
    gate: { featureId: "door", state: "forced", refusal: "Make that door safe first." },
  } as const;
  input.kit.clues[0].discoveries[1] = { ...ask, gate: { ...ask.gate, featureId: "unknown" } };
  assert.throws(() => startRun(input, 12, context), /unknown reveal gate Feature unknown/);
  input.kit.clues[0].discoveries[1] = { ...ask, gate: { ...ask.gate, state: "unknown" } };
  assert.throws(() => startRun(input, 12, context), /unknown reveal gate state unknown/);
  input.kit.clues[0].discoveries[1] = ask;
  const log = dialogueLog(input);
  t.after(() => log.close());
  const before = log.read();
  assert.throws(() => log.record(answer, context), /reveal gate/);
  assert.throws(() => log.record({
    type: "record_npc_utterance", sceneId: "yard", npcId: "guard", cause, gist: "Use the latch",
    disclosures: ["latch"], recipients: ["ana"],
  }, context), /reveal gate/);
  assert.throws(() => log.record({
    type: "reveal_clue", sceneId: "yard", cause, method: "ask", clueId: "latch", sourceId: "guard",
    recipients: ["ana"],
  }, context), /reveal gate/);
  assert.deepEqual(log.read(), before);
  const refused = speak(log, gatedRefusal, ask.gate.refusal, []);
  log.record({ type: "transition_feature", sceneId: "yard", cause, featureId: "door", transitionId: "force" }, context);
  assert.throws(() => log.record(gatedRefusal, context), /gate is open/);
  const revealed = speak(log, answer, ask.answer, ["latch"]);
  t.diagnostic(JSON.stringify({ refused: refused.payload, revealed: revealed.payload }));
});

test("NPC dialogue rejects unknown knowledge, absent speakers and invalid audiences atomically", (t) => {
  const log = dialogueLog();
  t.after(() => log.close());
  const before = log.read();
  assert.throws(() => log.record({ ...answer, response: { kind: "answer", clueId: "unknown" } }, context), /discovery/);
  assert.throws(() => log.record({ ...answer, npcId: "stranger" }, context), /not present/);
  assert.throws(() => log.record({ ...answer, recipients: ["ana", "stranger"] }, context), /Unknown dialogue recipient/);
  assert.throws(() => log.record({ ...answer, sceneId: "inside" }, context), /active scene/);
  assert.deepEqual(log.read(), before);
});

function seededKit() {
  const input = kit();
  const other = structuredClone(input.kit.topologies[0]);
  other.id = "ridge";
  other.scenes[0].clocks = [];
  other.scenes[0].npcIds = ["courier"];
  other.scenes[0].features.push({ id: "ledge", name: "Ledge", initialState: "clear", states: ["clear"] });
  other.routes = [
    { id: "challenge", from: "yard", to: "inside", method: "combat", npcId: "courier", requires: [] },
    { id: "escort", from: "yard", to: "inside", method: "social", npcId: "courier", offerId: "passage", requires: [] },
    { id: "climb", from: "yard", to: "inside", method: "stealth", featureId: "ledge", requires: [] },
    ...other.routes.filter(({ id }) => id === "walk" || id === "back"),
  ];
  input.kit.topologies.push(other);
  input.kit.npcs.push({ id: "courier", name: "Courier", archetype: "Messenger", want: "Deliver a warning",
    fear: "Being followed", boundary: "No fighting on the ridge", voice: "Hushed",
    offers: [{ id: "passage", terms: "Escort me past the ridge", cost: "Travel together" }] });
  input.kit.objectives.push(
    { id: "seal_breach", topologyId: "sluice", goal: "Seal the breach before the water rises", routeIds: ["fight", "talk", "search"] },
    { id: "warning", topologyId: "ridge", goal: "Deliver the warning", routeIds: ["challenge", "escort", "climb"] },
    { id: "rescue_lookout", topologyId: "ridge", goal: "Bring back the missing lookout", routeIds: ["challenge", "escort", "climb"] },
  );
  input.kit.clues.push({ id: "tracks", fact: "Boot prints lead back from the ridge",
    discoveries: [{ topologyId: "ridge", sceneId: "yard", featureId: "ledge", method: "inspect" }] });
  input.kit.twists.push(
    { id: "hidden_entrance", topologyId: "sluice", clueId: "latch", description: "The guard uses the latch" },
    { id: "inside_job", topologyId: "sluice", clueId: "latch", description: "Someone opened the latch from inside" },
    { id: "double_back", topologyId: "ridge", clueId: "tracks", description: "The lookout doubled back to warn the village" },
    { id: "false_trail", topologyId: "ridge", clueId: "tracks", description: "The tracks were left to lure pursuers away" },
  );
  input.kit.complications.push(
    { id: "rising_water", topologyId: "sluice", sceneId: "yard", cue: "Water reaches the first step" },
    { id: "jammed_winch", topologyId: "sluice", sceneId: "yard", cue: "The winch stops halfway" },
    { id: "rockfall", topologyId: "ridge", sceneId: "yard", cue: "Loose stones tumble down the slope" },
    { id: "approaching_patrol", topologyId: "ridge", sceneId: "yard", cue: "Lanterns appear above the ledge" },
  );
  input.kit.bosses.push({ id: "ridge_boss", npcId: "courier", motive: "Keep the warning secret",
    tactics: [{ cue: "Backs away", tactic: "Withdraws along the ridge" }] });
  input.kit.palettes.push({ id: "rain", regionId: "south", details: ["Rain on stone"] },
    { id: "wind", regionId: "south", details: ["Wind through reeds"] },
    { id: "fog", regionId: "south", details: ["Fog pooling around the rocks"] });
  return input;
}

test("explicit topology selection still works and legacy kit headers still replay", () => {
  const input = seededKit();
  assert.throws(() => startRun(input, 12, context, { topologyId: "missing" }), /Unknown topology/);
  const events = startRun(input, 12, context, { topologyId: "ridge" });
  const [run] = events;
  assert.equal(run.type, "run_started");
  assert.equal(run.payload.runtimeVersion, 3);
  assert.equal(replay(events).sceneWorld?.topology.id, "ridge");
  const { checkOptions: _, ...payload } = run.payload as typeof run.payload & { checkOptions?: unknown };
  const legacy = { ...run, payload: { ...payload, runtimeVersion: 2, topologyId: "ridge" } };
  assert.equal(replay([legacy]).sceneWorld?.topology.id, "ridge");
  assert.equal(propose([legacy], { type: "enter_scene", sceneId: "yard", cause }, context).seq, 2);
  assert.throws(() => replay([{ ...legacy, payload: { ...legacy.payload, topologyId: "missing" } }]), /Unknown topology/);
});

test("seed matrix: pinned decision graphs vary and same-seed canon replays byte-identically", (t) => {
  const kit = seededKit();
  const matrix = [0, 1, 2, 3, 4, 5, 6, 7].map((seed) => {
    const [header, world, ...rest] = startRun(kit, seed, context);
    const events = [header, world];
    assert.deepEqual(events.map(({ type }) => type), ["run_started", "world_generated"]);
    assert.deepEqual(rest, []);
    assert.equal(world.type, "world_generated");
    const same = startRun(structuredClone(kit), seed, context);
    assert.equal(JSON.stringify(events), JSON.stringify(same));
    const state = replay(JSON.parse(JSON.stringify(events)));
    assert.deepEqual(state, replay(same));
    const topology = state.sceneWorld!.topology;
    const enter = propose(events, { type: "enter_scene", sceneId: topology.entrySceneId, cause }, context);
    const scene = projectScene(replay([...events, enter]), context.sessionId)!;
    const noncombat = scene.reachableExits.filter(({ method }) => method === "social" || method === "investigation" || method === "stealth");
    assert.equal(noncombat.length, 2);
    const travel = propose([...events, enter], { type: "enter_scene", sceneId: noncombat[0].to,
      routeId: noncombat[0].id, cause }, context);
    assert.equal(projectScene(replay([...events, enter, travel]), context.sessionId)?.id, noncombat[0].to);
    const roll = propose(events, { type: "roll_dice", count: 1, sides: 6 }, context);
    assert.equal(roll.rng[0].index, events[1].rng.length);
    const { objectiveId, twistId, bossId, paletteIds, complicationIds } = world.payload;
    assert.equal(kit.kit.objectives.find(({ id }) => id === objectiveId)?.topologyId, topology.id);
    assert.equal(kit.kit.twists.find(({ id }) => id === twistId)?.topologyId, topology.id);
    assert.deepEqual(state.generatedWorld, world.payload);
    assert.deepEqual([...state.sceneWorld!.npcs.keys()].sort(), [...world.payload.npcIds].sort());
    assert.equal(bossId, topology.id === "ridge" ? "ridge_boss" : undefined);
    assert.equal(complicationIds.includes("bell"), topology.id === "sluice");
    const optionalComplications = complicationIds.filter((id) => id !== "bell");
    assert.equal(optionalComplications.length, 1);
    const [complication] = optionalComplications;
    assert.equal(kit.kit.complications.find(({ id }) => id === complication)?.topologyId, topology.id);
    assert.equal(paletteIds.length, 1);
    return { seed, runtime: state.run.runtimeVersion, hash: state.run.packageHash, topology: topology.id,
      objective: objectiveId, twist: twistId, complication, exits: scene.reachableExits.map(({ id }) => id),
      npcs: [...scene.npcs.keys()], boss: bossId ?? null, palette: paletteIds[0],
      draws: world.rng.length, replay: "byte-identical" };
  });
  assert.equal(new Set(matrix.map(({ topology }) => topology)).size, 2);
  const signatures = matrix.map(({ topology, objective, twist, complication, palette }) =>
    JSON.stringify([topology, objective, twist, complication, palette]));
  assert.equal(new Set(signatures).size, matrix.length);
  const choices = ["objective", "twist", "complication", "palette"] as const;
  for (const topology of ["sluice", "ridge"]) {
    const rows = matrix.filter((row) => row.topology === topology);
    for (const key of choices) assert.ok(new Set(rows.map((row) => row[key])).size >= 2, `${topology}: ${key} varies`);
  }
  for (const row of matrix) t.diagnostic(JSON.stringify(row));
});

test("replay rejects missing, duplicated or tampered world generation", () => {
  const [run, world] = startRun(seededKit(), 1, context);
  assert.equal(world.type, "world_generated");
  assert.throws(() => replay([run]), /missing world_generated/);
  assert.throws(() => replay([run, world, { ...world, seq: 3 }]), /must be the second event/);
  assert.throws(() => replay([run, { ...world, payload: { ...world.payload, objectiveId: "other" } }]), /pinned kit and draws/);
  const [first, ...remaining] = world.rng;
  assert.throws(() => replay([run, { ...world, rng: [{ ...first, value: first.value + 1 }, ...remaining] }]), /RNG replay mismatch/);
});

test("invalid kit combinations fail deterministically without initializing canon", () => {
  const input = seededKit();
  const ridge = input.kit.topologies[1];
  ridge.routes.find(({ id }) => id === "escort")!.requires = ["challenge"];
  const log = new SqliteCanonLog(":memory:");
  try {
    const errors = [1, 1].map((seed) => {
      let message = "";
      assert.throws(() => log.initialize(input, seed, context), (error: Error) => {
        message = error.message;
        return /seed 1/.test(message) && /Objective warning needs a playable social path without combat/.test(message);
      });
      assert.deepEqual(log.read(), []);
      return message;
    });
    assert.equal(errors[0], errors[1]);
    assert.equal(log.initialize(seededKit(), 1, context).length, 2);
  } finally {
    log.close();
  }
});

function loadCanonDemoKit(): CampaignPackageV2 {
  return JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url), "utf8"));
}

test("canon-demo v2 kit seed matrix varies viable routes, objectives, alliances and palettes while keeping the dungeon south", (t) => {
  const authored = loadCanonDemoKit();
  const matrix = [0, 1, 2, 3, 4, 5, 6, 7].map((seed) => {
    const events = startRun(authored, seed, context);
    const [header, world] = events;
    assert.equal(header.type, "run_started");
    assert.equal(world.type, "world_generated");
    const same = startRun(structuredClone(authored), seed, context);
    assert.equal(JSON.stringify(events), JSON.stringify(same));
    const state = replay(JSON.parse(JSON.stringify(events)));
    assert.deepEqual(state, replay(same));

    const topology = state.sceneWorld!.topology;
    const boveda = topology.scenes.find(({ id }) => id === "boveda_de_raices");
    assert.ok(boveda && boveda.y === -8, `seed ${seed}: southern dungeon must stay at y = -8`);

    const enter = propose(events, { type: "enter_scene", sceneId: topology.entrySceneId, cause }, context);
    const entryScene = projectScene(replay([...events, enter]), context.sessionId)!;
    const noncombatEntry = entryScene.reachableExits.filter(({ method }) => method !== "combat" && method !== "travel");
    assert.ok(noncombatEntry.length >= 2, `seed ${seed}: expected >= 2 noncombat approaches from crossroads`);

    const toBoveda = propose([...events, enter], {
      type: "enter_scene", sceneId: noncombatEntry[0].to, routeId: noncombatEntry[0].id, cause,
    }, context);
    const bovedaScene = projectScene(replay([...events, enter, toBoveda]), context.sessionId)!;
    assert.equal(bovedaScene.id, "boveda_de_raices");
    const noncombatVault = bovedaScene.reachableExits.filter(({ to, method }) =>
      to === "camara_del_portal" && method !== "combat" && method !== "fail_forward");
    assert.ok(noncombatVault.length >= 2, `seed ${seed}: expected >= 2 noncombat paths through Bóveda`);

    const toChamber = propose([...events, enter, toBoveda], {
      type: "enter_scene", sceneId: noncombatVault[0].to, routeId: noncombatVault[0].id, cause,
    }, context);
    const chamberScene = projectScene(replay([...events, enter, toBoveda, toChamber]), context.sessionId)!;
    const peacefulEnd = chamberScene.reachableExits.find(({ to, method }) => to === "portal_del_sur" && method !== "combat");
    assert.ok(peacefulEnd, `seed ${seed}: expected a noncombat resolution to El Portal del Sur`);

    const toEnd = propose([...events, enter, toBoveda, toChamber], {
      type: "enter_scene", sceneId: peacefulEnd.to, routeId: peacefulEnd.id, cause,
    }, context);
    assert.equal(projectScene(replay([...events, enter, toBoveda, toChamber, toEnd]), context.sessionId)?.terminal, true);

    return {
      seed,
      topology: topology.id,
      objective: world.payload.objectiveId,
      twist: world.payload.twistId ?? null,
      boss: world.payload.bossId ?? null,
      palettes: world.payload.paletteIds,
      entryNpcs: [...entryScene.npcs.keys()],
      entryRoutes: entryScene.reachableExits.map(({ id }) => id),
      draws: world.rng.length,
    };
  });

  const topologies = new Set(matrix.map(({ topology }) => topology));
  assert.ok(topologies.size >= 2, "expected at least two distinct topologies across seeds 0..7");
  const pairA = matrix.find(({ topology }) => topology === "compuerta_seca");
  const pairB = matrix.find(({ topology }) => topology === "compuerta_inundada");
  assert.ok(pairA && pairB, "expected a seed pair covering both topologies");
  assert.notDeepEqual(pairA.entryRoutes, pairB.entryRoutes, "seed pair must expose different viable routes");
  assert.notEqual(pairA.objective, pairB.objective, "seed pair must have distinct objectives");
  assert.notDeepEqual(pairA.entryNpcs, pairB.entryNpcs, "seed pair must have distinct opening alliances");
  for (const row of matrix) t.diagnostic(JSON.stringify(row));
});

test("canon-demo v2 kit Bóveda Feature puzzle resolves stakes checks with Ayuda, clock failure and replay", (t) => {
  const authored = loadCanonDemoKit();
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, actor = context.actor) => log.record(command as Command, { ...context, actor });
  log.initialize(authored, 12, context, { topologyId: "compuerta_seca" });
  record({ type: "enter_scene", sceneId: "crossroads", cause });
  record({ type: "enter_scene", sceneId: "boveda_de_raices", routeId: "bajar_al_umbral", cause });

  for (const id of ["ana", "bea"]) {
    const sheet: CharacterSheet = {
      id, name: id, job: "guerrero", weapon: "mandoble", armor: "ninguna",
      stats: { FUE: 2, VIT: 2, AGI: 2, PER: 2, INT: 1 },
      trainedSkills: ["investigar", "sigilo"], jobSkills: [], level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
      inventory: { weapons: [], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
      conditions: [], caido: false, zone: "cerca",
      deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
    };
    record({ type: "set_sheet", playerId: id, sheet });
  }

  const answer = (roll: ReturnType<typeof record>, faces: number[]) => {
    assert.equal(roll.type, "roll_requested");
    record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces } }, "ana");
    return record(resumeRule(log.project(), roll.payload.rollId));
  };

  const scene = () => projectScene(log.project(), context.sessionId)!;
  assert.equal(scene().features.get("baldosa_umbral")?.state, "oculta");
  assert.equal(scene().features.get("reja_boveda")?.state, "cerrada");

  assert.throws(() => record({ type: "resolve_stakes_check", checkId: "forzar_reja_boveda", playerId: "ana", manual: true }),
    /Feature is out of range/);
  assert.equal(log.project().rolls.size, 0);
  record({ type: "move_local", sceneId: "boveda_de_raices", actorId: "ana", action: "step",
    targetZone: "cuerpo_a_cuerpo", cause: { sourceId: "ana" } });

  const gateHelp = { type: "declare_check_help", checkId: "forzar_reja_boveda", playerId: "ana",
    participation: "Hago palanca en el otro barrote al mismo tiempo" };
  const gateCheck = { type: "resolve_stakes_check", checkId: "forzar_reja_boveda", playerId: "ana", manual: true };
  const moveHelper = (targetZone: CharacterSheet["zone"]) => record({
    type: "move_local", sceneId: "boveda_de_raices", actorId: "bea", action: "step", targetZone, cause: { sourceId: "bea" },
  }, "bea");
  assert.throws(() => record(gateHelp, "bea"), /Feature is out of range/);
  moveHelper("cuerpo_a_cuerpo");
  const firstHelp = record(gateHelp, "bea");
  moveHelper("cerca");
  const unaided = record({ ...gateCheck, helpSeq: firstHelp.seq });
  assert.equal(unaided.type, "roll_requested");
  assert.equal(unaided.payload.request.count, 1);
  assert.equal(unaided.payload.pending.args.helpSeq, undefined);
  record({ type: "cancel_roll", rollId: unaided.payload.rollId });
  moveHelper("cuerpo_a_cuerpo");
  const renewedHelp = record(gateHelp, "bea");
  const aided = record({ ...gateCheck, helpSeq: renewedHelp.seq });
  assert.equal(aided.type, "roll_requested");
  assert.equal(aided.payload.request.count, 2);
  record({ type: "cancel_roll", rollId: aided.payload.rollId });

  // A natural 1 forcing the gate ticks the alarm twice (2/4), disallows the same hero's unchanged retry, and still leaves room for tile checks.
  const miss = answer(record({ type: "resolve_stakes_check", checkId: "forzar_reja_boveda", playerId: "ana", manual: true }), [1]);
  assert.equal(miss.type, "rule_resolved");
  assert.equal(scene().features.get("reja_boveda")?.state, "cerrada");
  assert.equal(scene().clocks.get("la_reina_se_entera")?.progress, 2);
  assert.throws(() => record({ type: "resolve_stakes_check", checkId: "forzar_reja_boveda", playerId: "ana", manual: true }), /unchanged/);

  // Even after Mireya reveals mecanismo_baldosa, finding and disarming baldosa_umbral still work.
  record({
    type: "npc_dialogue", sceneId: "boveda_de_raices", npcId: "vigia",
    response: { kind: "answer", clueId: "mecanismo_baldosa" }, recipients: ["ana"], cause,
  });
  assert.ok(scene().clues.has("mecanismo_baldosa"));

  const help = record({
    type: "declare_check_help", checkId: "buscar_baldosa", playerId: "ana",
    participation: "Alumbro la junta de la piedra mientras revisás el umbral",
  }, "bea");
  const found = answer(record({
    type: "resolve_stakes_check", checkId: "buscar_baldosa", playerId: "ana", helpSeq: help.seq, manual: true,
  }), [4, 15]);
  assert.equal(found.type, "rule_resolved");
  assert.equal(scene().features.get("baldosa_umbral")?.state, "encontrada");

  const disarmed = answer(record({ type: "resolve_stakes_check", checkId: "desactivar_pasador", playerId: "ana", manual: true }), [16]);
  assert.equal(disarmed.type, "rule_resolved");
  assert.equal(scene().features.get("baldosa_umbral")?.state, "desactivada");
  assert.deepEqual(replay(JSON.parse(JSON.stringify(log.read()))), log.project());
});

test("compuerta_inundada fails forward after a missed check: another hero, new Ayuda or Mireya's clue may try, an unchanged retry may not", (t) => {
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, actor = context.actor) => log.record(command as Command, { ...context, actor });
  log.initialize(loadCanonDemoKit(), 1, context, { topologyId: "compuerta_inundada" });
  record({ type: "enter_scene", sceneId: "crossroads", cause });
  record({ type: "enter_scene", sceneId: "boveda_de_raices", routeId: "cruzar_pasarela", cause });
  for (const id of ["ana", "bea", "caro"]) {
    record({ type: "set_sheet", playerId: id, sheet: {
      id, name: id, job: "guerrero", weapon: "mandoble", armor: "ninguna",
      stats: { FUE: 2, VIT: 2, AGI: 2, PER: 0, INT: 1 },
      trainedSkills: [], jobSkills: [], level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
      inventory: { weapons: [], armors: [], coins: 0, consumables: { pocion_vida: 0, pocion_mana: 0 } },
      conditions: [], caido: false, zone: "cerca",
      deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
    } satisfies CharacterSheet });
  }
  const examine = (playerId: string, faces: number[], helpSeq?: number) => {
    const roll = record({ type: "resolve_stakes_check", checkId: "examinar_baldosa_inundada", playerId, manual: true,
      ...(helpSeq !== undefined && { helpSeq }) });
    assert.equal(roll.type, "roll_requested");
    record({ type: "answer_roll", rollId: roll.payload.rollId, answer: { faces } }, playerId);
    return stakesOutcome(record(resumeRule(log.project(), roll.payload.rollId)));
  };
  const help = (actor: string) => record({
    type: "declare_check_help", checkId: "examinar_baldosa_inundada", playerId: "ana",
    participation: "Desvío el hilo de agua con la capa para ver la junta",
  }, actor).seq;
  const tile = () => projectScene(log.project(), context.sessionId)!.features.get("baldosa_umbral")?.state;

  assert.equal(examine("ana", [2]).success, false);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  const before = log.read();
  assert.throws(() => examine("ana", [15]), /unchanged/);
  assert.deepEqual(log.read(), before);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);

  assert.equal(examine("ana", [2, 3], help("caro")).success, false);
  assert.throws(() => examine("ana", [15, 15], help("bea")), /unchanged/);
  assert.equal(examine("bea", [3]).success, false);
  assert.equal(tile(), "oculta");

  record({
    type: "npc_dialogue", sceneId: "boveda_de_raices", npcId: "vigia",
    response: { kind: "answer", clueId: "mecanismo_baldosa" }, recipients: ["ana", "bea", "caro"], cause,
  });
  const route = log.project().sceneWorld!.topology.routes.find(({ id }) => id === "descifrar_baldosa_inundada")!;
  assert.equal(routeBlocker(log.project().sceneWorld!, context.sessionId, route), undefined);
  assert.equal(examine("ana", [15]).success, true);
  assert.equal(tile(), "encontrada");
  assert.throws(() => examine("caro", [15]), /already succeeded/);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(log.read()))), log.project());
});

test("canon-demo v2 kit Director advances authored pressureMoves, fills clocks and offers spotlight on stalled turns", (t) => {
  const authored = loadCanonDemoKit();
  for (const scenario of [
    { topologyId: "compuerta_seca", clockId: "alerta_bosque", complicationId: "patrulla_al_umbral", seed: 12 },
    { topologyId: "compuerta_inundada", clockId: "crecida_del_sur", complicationId: "paso_cortado_por_agua", seed: 1 },
  ]) {
    const log = new SqliteCanonLog(":memory:");
    t.after(() => log.close());
    const record = (command: unknown) => log.record(command as Command, context);
    log.initialize(authored, scenario.seed, context, { topologyId: scenario.topologyId });
    record({ type: "enter_scene", sceneId: "crossroads", cause });
    const scene = () => projectScene(log.project(), context.sessionId)!;
    const segments = scene().clocks.get(scenario.clockId)!.segments;
    const moves: Array<{ turn: number; moveId: string; rng: unknown[] }> = [];

    for (let turn = 1; turn <= segments * 2 + 2; turn++) {
      const completed = record({
        type: "complete_exploration_turn", sceneId: "crossroads", turn,
        seatIds: ["ana", "bea", "caro"], actedIds: ["ana"], passedIds: ["bea"],
      });
      assert.equal(completed.type, "exploration_turn_completed");
      if (turn === 1) {
        assert.equal(completed.rng.length, 0);
        assert.equal(projectDirector(log.project(), context.sessionId)?.invitation?.playerId, "caro");
      }
      if (completed.payload.pressureMoveId) {
        assert.equal(completed.rng.length, 1);
        moves.push({ turn, moveId: completed.payload.pressureMoveId, rng: completed.rng });
      }
      if (scene().clocks.get(scenario.clockId)?.filledBy) break;
    }

    assert.ok(moves.length >= segments, `${scenario.topologyId}: expected seeded pressureMoves to fill ${scenario.clockId}`);
    assert.equal(scene().clocks.get(scenario.clockId)?.progress, segments);
    assert.equal(scene().consequences.length, 1);
    assert.equal(scene().consequences[0]?.id, scenario.complicationId);
    assert.equal(log.project().sessions.get(context.sessionId)?.combat, undefined);

    const replayed = replay(JSON.parse(JSON.stringify(log.read())));
    assert.deepEqual(replayed, log.project());
    assert.deepEqual(projectDirector(replayed, context.sessionId), projectDirector(log.project(), context.sessionId));
    t.diagnostic(JSON.stringify({ topologyId: scenario.topologyId, seed: scenario.seed, moves }));
  }
});

function stakesOutcome(event: { type: string; payload: unknown }) {
  assert.equal(event.type, "rule_resolved");
  const { outcome } = event.payload as { outcome: { success: boolean; inspirationGranted?: boolean; roll: { mode: string } } };
  return outcome;
}

test("new runs pin Inspiración and natural 20 defaults while older runs keep neither token nor option", (t) => {
  const { log } = stakesFixture(t);
  assert.deepEqual(pinnedCheckOptions(log.project().run), DEFAULT_CHECK_OPTIONS);
  assert.deepEqual(DEFAULT_CHECK_OPTIONS, { natural20Passes: true, inspirationCap: 1 });
  const [started, generated] = log.read();
  const unpinned = { ...started, payload: { ...started.payload, checkOptions: undefined } };
  assert.deepEqual(pinnedCheckOptions(replay([unpinned, generated]).run), { natural20Passes: true, inspirationCap: 0 });
});

test("a failed stakes check earns visible Inspiración, keeps its consequence, and respects the cap", (t) => {
  const { log, check, reply, scene } = stakesFixture(t, 30, undefined, { secondCheck: true });
  const missed = stakesOutcome(reply(check(), [5]));
  assert.equal(missed.success, false);
  assert.equal(missed.inspirationGranted, true);
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  const capped = stakesOutcome(reply(check({ checkId: "shove_door" }), [5]));
  assert.equal(capped.inspirationGranted, false);
  assert.equal(scene().clocks.get("alarm")?.progress, 2);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("a spent Inspiración grants Ventaja on a later check only once and never on a rejected action", (t) => {
  const { log, check, help, reply, scene } = stakesFixture(t, 30, undefined, { secondCheck: true });
  assert.throws(() => check({ inspiration: true }), /no Inspiración/);
  reply(check({ checkId: "shove_door" }), [5]);
  const before = log.read().length;
  assert.throws(() => check({ checkId: "missing", inspiration: true }), /check/i);
  assert.equal(log.read().length, before);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  const offer = check({ inspiration: true, helpSeq: help().seq });
  assert.equal(offer.type, "roll_requested");
  assert.equal(offer.payload.request.count, 2);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  const resolved = stakesOutcome(reply(offer, [4, 20]));
  assert.equal(resolved.success, true);
  assert.equal(resolved.roll.mode, "ventaja");
  assert.equal(resolved.inspirationGranted, false);
  assert.equal(scene().features.get("door")?.state, "forced");
  assert.equal(inspirationBalance(log.project(), "ana"), 0);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("a spent token that misses can be earned back, but replays and forged grants cannot farm more", (t) => {
  const { log, check, reply } = stakesFixture(t, 30, undefined, { secondCheck: true });
  reply(check(), [5]);
  assert.throws(() => check(), /unchanged check/);
  const missed = reply(check({ checkId: "shove_door", inspiration: true }), [2, 6]);
  assert.equal(stakesOutcome(missed).inspirationGranted, true);
  assert.equal(inspirationBalance(log.project(), "ana"), 1);
  const events = log.read();
  assert.equal(inspirationBalance(replay(JSON.parse(JSON.stringify(events))), "ana"), 1);
  assert.throws(() => replay([...events, { ...missed, seq: missed.seq + 1 }]), /unchanged check/);
  const [first] = events.filter((event) => event.type === "rule_resolved");
  const forged = events.map((event) => event === first ? {
    ...first, payload: { ...first.payload, outcome: { ...stakesOutcome(first), inspirationGranted: false } },
  } : event);
  assert.throws(() => replay(forged), /replay mismatch/);
});

test("a successful or disabled check never earns Inspiración", (t) => {
  const passed = stakesFixture(t, 10);
  assert.equal(stakesOutcome(passed.reply(passed.check(), [9])).inspirationGranted, false);
  const disabled = stakesFixture(t, 30, undefined, { checks: { inspirationCap: 0 } });
  assert.throws(() => disabled.check({ inspiration: true }), /disabled/);
  assert.equal(stakesOutcome(disabled.reply(disabled.check(), [5])).inspirationGranted, undefined);
  assert.equal(inspirationBalance(disabled.log.project(), "ana"), 0);
});

test("natural 20 passes every legal check unless the run pinned that option off", (t) => {
  const pinnedOff = stakesFixture(t, 30, undefined, { checks: { natural20Passes: false } });
  const outcome = stakesOutcome(pinnedOff.reply(pinnedOff.check(), [20]));
  assert.equal(outcome.success, false);
  assert.equal(pinnedOff.scene().features.get("door")?.state, "locked");
  assert.equal(pinnedOff.scene().clocks.get("alarm")?.progress, 1);
  assert.deepEqual(replay(pinnedOff.log.read(), "pinned"), pinnedOff.log.project());
  const pinnedOn = stakesFixture(t, 30);
  assert.equal(stakesOutcome(pinnedOn.reply(pinnedOn.check(), [20])).success, true);
});

test("a spent Inspiración grants Ventaja on a later hero attack", (t) => {
  const { log, check, record, reply } = stakesFixture(t);
  reply(check(), [5]);
  const rule = (command: object) => log.record(command as Command, context, d20Ruleset);
  const monster = createMonster("E", { id: "guard", name: "Guard", zone: "cerca" });
  rule({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "guard", agi: monster.agi, isPlayer: false, monster },
  ] } });
  record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] });
  record({ type: "next_turn" });
  rule({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } });
  record({ type: "move_local", sceneId: "yard", cause, actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "guard" });
  const offer = rule({ type: "resolve_rule", action: "act", args: { actorId: "ana", targetId: "guard", presetId: "atacar" },
    manual: ["ana"], inspiration: true });
  assert.equal(offer.type, "roll_requested");
  assert.equal(offer.payload.request.count, 2);
  let resolved: CanonEvent = offer;
  for (const faces of [[3, 19], [4]]) {
    assert.equal(resolved.type, "roll_requested");
    record({ type: "answer_roll", rollId: resolved.payload.rollId, answer: { faces } }, "ana");
    resolved = rule(resumeRule(log.project(), resolved.payload.rollId));
  }
  assert.equal(resolved.type, "rule_resolved");
  assert.equal(inspirationBalance(log.project(), "ana"), 0);
  assert.deepEqual(replay(log.read(), "pinned"), log.project());
});

test("a defeated body's authored loot moves into the looter's inventory once per session", (t) => {
  const authored = kit();
  authored.kit.npcs[0].loot = [{ kind: "coins", amount: 7 }, { kind: "item", id: "sluice_key", name: "Sluice key", quantity: 1 }];
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, sessionId = context.sessionId) => log.record(command as Command, { ...context, sessionId });
  log.initialize(authored, 12, context);
  record({ type: "enter_scene", sceneId: "yard", cause });
  record({ type: "set_sheet", playerId: "ana", sheet: { id: "ana", name: "Ana" } });
  const loot = { type: "loot_body", sceneId: "yard", npcId: "guard", playerId: "ana", cause };
  assert.throws(() => record(loot), /Body guard has no loot to take/);

  record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated", cause });
  const looted = record(loot);
  assert.equal(looted.type, "body_looted");
  assert.deepEqual(looted.payload.loot, authored.kit.npcs[0].loot);
  assert.deepEqual([...log.project().party.get("ana")!.inventory], [["coins", 7], ["sluice_key", 1]]);
  assert.throws(() => record(loot), /Body guard has no loot to take/);

  const tampered = log.read().map((event) => event.seq === looted.seq
    ? { ...event, payload: { ...looted.payload, loot: [{ kind: "coins", amount: 70 }] } } : event);
  assert.throws(() => replay(tampered), /Invalid loot of body guard/);
  assert.deepEqual(replay(log.read()).party.get("ana")?.inventory.get("coins"), 7);
});
