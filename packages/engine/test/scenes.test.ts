import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { projectScene, replay, resumeRule, startRun } from "../src/index.js";
import type { Command, SceneCommand } from "../src/index.js";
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

function stakesFixture(t: TestContext, dc = 30) {
  const door = { type: "feature", featureId: "door" };
  const failure = [{ type: "clock", clockId: "alarm", amount: 1 }];
  const authored = kit();
  Object.assign(authored.kit.topologies[0].scenes[0], {
    checks: [{
      id: "force_door", target: door, stat: "FUE", dc, reason: "Force the jammed door",
      help: "I brace the door",
      success: [{ ...door, transitionId: "force" }], failure,
      natural20: [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }],
      natural1: failure,
    }],
  });
  const log = new SqliteCanonLog(":memory:");
  t.after(() => log.close());
  const record = (command: unknown, actor = context.actor, sessionId = context.sessionId) =>
    log.record(command as Command, { actor, sessionId });
  log.initialize(authored, 12, context);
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

test("stakes check commits a failed consequence and disallows an unchanged retry", (t) => {
  const { log, check, reply, scene } = stakesFixture(t);
  const resolved = reply(check(), [7]);
  assert.equal(resolved.type, "rule_resolved");
  assert.equal(scene().features.get("door")?.state, "locked");
  assert.equal(scene().clocks.get("alarm")?.progress, 1);
  assert.equal(scene().clocks.get("alarm")?.advancedBy?.seq, resolved.seq);
  const before = log.read();
  assert.throws(() => check({ playerId: "bea" }), /unchanged/);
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

test("unbound or impossible checks are rejected without offering dice", (t) => {
  const { log, record, check } = stakesFixture(t);
  assert.throws(() => check({ checkId: "tie_moss" }), /authored check/);
  assert.throws(() => record({ type: "resolve_rule", action: "check", args: {} }), /authored check/);
  record({ type: "transition_feature", sceneId: "yard", featureId: "door", transitionId: "force", cause });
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

test("scene state, discoveries, scoped dialogue and clock consequences survive a SQLite restart", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-scenes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "run.sqlite");
  let log = new SqliteCanonLog(path);
  const record = (command: WithoutScope<SceneCommand>) => log.record({ ...command, sceneId: command.sceneId ?? "yard", cause }, context);
  const scene = () => projectScene(log.project(), context.sessionId)!;
  try {
    log.initialize(kit(), 12, context);
    assert.equal(log.project().run.runtimeVersion, 2);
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

test("pins the chosen topology without selecting a generated world", () => {
  const input = kit();
  const other = structuredClone(input.kit.topologies[0]);
  other.id = "other";
  other.scenes[0].clocks = [];
  input.kit.topologies.push(other);
  input.kit.clues[0].discoveries.push({ topologyId: "other", sceneId: "yard", featureId: "door", method: "inspect" });
  input.kit.objectives.push({ id: "other_entry", topologyId: "other", goal: "Get inside", routeIds: ["fight", "talk", "search"] });
  assert.throws(() => startRun(input, 12, context), /Choose a topology/);
  assert.throws(() => startRun(input, 12, context, { topologyId: "missing" }), /Unknown topology/);
  const [run] = startRun(input, 12, context, { topologyId: "other" });
  assert.equal(run.type, "run_started");
  assert.equal(run.payload.runtimeVersion, 2);
  assert.equal(run.payload.topologyId, "other");
  assert.equal(replay([run]).sceneWorld?.topology.id, "other");
  assert.throws(() => replay([{ ...run, payload: { ...run.payload, topologyId: "missing" } }]), /Unknown topology/);
});
