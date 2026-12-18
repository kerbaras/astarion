import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { acceptAnswer, formatRoll, openAction, openRoll, propose, replay, resumeRule, rngDice, startRun } from "../src/index.js";
import type { CanonEvent, Command, RollRequest } from "../src/index.js";
import { createMonster, d20Ruleset } from "../src/rulesets/d20/index.js";
import type { CharacterSheet, D20Outcome } from "../src/rulesets/d20/index.js";

const ctx = { sessionId: "s1", actor: "dm" };
const campaign = {
  ...JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8")),
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
};

const valen = (() => {
  const outcome = d20Ruleset.resolve({
    kind: "create_character", id: "valen", name: "Valen", job: "guerrero",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo", "intimidar", "supervivencia"], startingWeapon: "espada",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(outcome.kind, "character_created");
  return { ...outcome.character, zone: "cuerpo_a_cuerpo" } as CharacterSheet;
})();

const climb = { character: valen, stat: "FUE", skill: "atletismo", difficulty: "media" };

function run(seed = 7) {
  const log: CanonEvent[] = startRun(campaign, seed, ctx);
  const record = (command: Command) => {
    const event = propose(log, command, ctx, d20Ruleset);
    log.push(event);
    return event;
  };
  return { log, record };
}

test("roll requests format their expression and accept only dice that fit it", () => {
  const damage: RollRequest = {
    roller: "valen", label: "daño", count: 2, sides: 4, terms: [{ label: "FUE", value: 3 }],
  };
  assert.equal(formatRoll(damage), "2d4 + 3 (FUE)");
  assert.deepEqual(acceptAnswer(damage, { faces: [1, 4] }), { faces: [1, 4], total: 5 });
  assert.deepEqual(acceptAnswer(damage, { total: 5 }), { faces: null, total: 5 });
  assert.throws(() => acceptAnswer(damage, { faces: [5, 1] }), /between 1 and 4/);
  assert.throws(() => acceptAnswer(damage, { faces: [2] }), /Expected 2 dice/);
  assert.throws(() => acceptAnswer(damage, { total: 9 }), /sum between 2 and 8/);

  const advantage: RollRequest = { roller: "valen", label: "ataque", count: 2, sides: 20, keep: "highest", terms: [] };
  assert.equal(formatRoll(advantage), "2d20 (la más alta)");
  assert.throws(() => acceptAnswer(advantage, { total: 30 }), /Report each die/);
});

test("a player-owned check waits for the player's die and resolves with the number they rolled", () => {
  const { log, record } = run();
  const requested = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(requested.type, "roll_requested");
  assert.deepEqual(requested.rng, []);
  const { rollId, request } = requested.payload;
  assert.deepEqual(request, {
    roller: "valen", label: "prueba de Atletismo", count: 1, sides: 20,
    terms: [{ label: "FUE", value: 3 }, { label: "rango", value: 1 }],
  });
  assert.equal(formatRoll(request), "1d20 + 3 (FUE) + 1 (rango)");
  assert.equal(openRoll(replay(log, d20Ruleset), "valen")?.[0], rollId);

  assert.throws(() => record({ type: "answer_roll", rollId, answer: { faces: [21] } }), /between 1 and 20/);
  record({ type: "answer_roll", rollId, answer: { faces: [8] } });
  assert.throws(() => record({ type: "answer_roll", rollId, answer: { faces: [9] } }), /not waiting/);

  const resolved = record(resumeRule(replay(log, d20Ruleset), rollId));
  assert.equal(resolved.type, "rule_resolved");
  assert.deepEqual(resolved.rng, []);
  const outcome = resolved.payload.outcome as D20Outcome;
  assert.equal(outcome.kind, "check_resolved");
  assert.deepEqual(outcome.roll.rolls, [8]);
  assert.equal(outcome.total, 12);
  assert.equal(outcome.success, true);

  assert.equal(replay(log, d20Ruleset).rolls.get(rollId)?.status, "consumed");
  assert.equal(replay(log).seq, log.length);
  assert.throws(() => record(resumeRule(replay(log, d20Ruleset), rollId)), /not answered/);
});

test("an attack asks for each of the player's rolls in turn while monster dice stay with the engine", () => {
  const { log, record } = run();
  const goblin = createMonster("E", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" });
  const attack = {
    attacker: { actorKind: "character", sheet: valen },
    target: { actorKind: "monster", sheet: goblin },
  };
  const toHit = record({ type: "resolve_rule", action: "attack", args: attack, manual: ["valen"] });
  assert.equal(toHit.type, "roll_requested");
  assert.equal(formatRoll(toHit.payload.request), "1d20 + 3 (FUE) + 1 (rango)");
  record({ type: "answer_roll", rollId: toHit.payload.rollId, answer: { faces: [15] } });

  const damage = record(resumeRule(replay(log, d20Ruleset), toHit.payload.rollId));
  assert.equal(damage.type, "roll_requested");
  assert.equal(formatRoll(damage.payload.request), "1d8 + 3 (FUE)");
  assert.deepEqual(damage.payload.pending.rolls, [toHit.payload.rollId]);
  record({ type: "answer_roll", rollId: damage.payload.rollId, answer: { total: 5 } });

  const resolved = record(resumeRule(replay(log, d20Ruleset), damage.payload.rollId));
  assert.equal(resolved.type, "rule_resolved");
  const outcome = resolved.payload.outcome as D20Outcome;
  assert.equal(outcome.kind, "attack_resolved");
  assert.equal(outcome.hit, true);
  assert.equal(outcome.damage, 8);

  const monster = record({
    type: "resolve_rule", action: "attack", manual: ["valen"],
    args: { attacker: attack.target, target: attack.attacker },
  });
  assert.equal(monster.type, "rule_resolved");
  assert.ok(monster.rng.length > 0);
});

test("a player can let the engine roll for them, and the engine's faces are replay-checked", () => {
  const { log, record } = run(99);
  const requested = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(requested.type, "roll_requested");
  const answered = record({ type: "answer_roll", rollId: requested.payload.rollId });
  assert.equal(answered.type, "roll_answered");
  assert.equal(answered.payload.by, "engine");
  assert.equal(answered.rng.length, 1);
  assert.deepEqual(answered.payload.answer, { faces: [answered.rng[0].value] });

  const tampered = structuredClone(log);
  const forged = tampered.at(-1) as Extract<CanonEvent, { type: "roll_answered" }>;
  forged.payload.answer = { faces: [answered.rng[0].value === 20 ? 1 : 20] };
  assert.throws(() => replay(tampered, d20Ruleset), /Engine roll replay mismatch/);
});

test("old improvised potion rolls replay, but new commands enforce stock", () => {
  const oldRuleset = {
    ...d20Ruleset, revisionFor: undefined,
    resolve: (input: Parameters<typeof d20Ruleset.resolve>[0], dice: Parameters<typeof d20Ruleset.resolve>[1]) =>
      d20Ruleset.resolve(input, dice, 0),
  };
  const { log, record } = run(44);
  const improvisation = {
    id: "asistir", name: "Dar la poción de vida", target: "ally",
    effects: [{ kind: "healing", to: "target", tier: "leve" }],
  };
  const potion: Extract<Command, { type: "resolve_rule" }> = {
    type: "resolve_rule", action: "improvise", manual: ["valen"],
    args: {
      actor: { actorKind: "character", sheet: valen },
      target: { actorKind: "character", sheet: { ...valen, id: "rolo", hp: 0, caido: true } },
      improvisation,
    },
  };
  const previous = propose(log, potion, ctx, oldRuleset);
  assert.equal(previous.type, "roll_requested");
  assert.equal(previous.payload.pending.revision, undefined);
  log.push(previous);
  record({ type: "answer_roll", rollId: previous.payload.rollId, answer: { faces: [3] } });
  const oldResult = record(resumeRule(replay(log, d20Ruleset), previous.payload.rollId));
  assert.equal(oldResult.type, "rule_resolved");
  const outcome = oldResult.payload.outcome as D20Outcome;
  assert.equal(outcome.kind, "acted");
  assert.equal(outcome.target.sheet.hp, 1);
  assert.deepEqual(outcome.itemsSpent, {});
  assert.equal(replay(log, d20Ruleset).seq, log.length);
  assert.throws(() => record(potion), /no 'pocion_vida' left/);
  const stocked = {
    ...valen, inventory: { ...valen.inventory, consumables: { ...valen.inventory.consumables, pocion_vida: 1 } },
  };
  const current = record({ ...potion, args: { ...potion.args, actor: { actorKind: "character", sheet: stocked },
    improvisation: { ...improvisation, consumedItemIds: ["pocion_vida"] } } });
  assert.equal(current.type, "roll_requested");
  assert.equal(current.payload.pending.revision, 7);
  record({ type: "answer_roll", rollId: current.payload.rollId, answer: { faces: [3] } });
  const currentResult = record(resumeRule(replay(log, d20Ruleset), current.payload.rollId));
  assert.equal(currentResult.type, "rule_resolved");
  const currentOutcome = currentResult.payload.outcome as D20Outcome;
  assert.equal(currentOutcome.kind, "acted");
  assert.deepEqual(currentOutcome.itemsSpent, { pocion_vida: 1 });
});

test("one open roll per player, and cancelling it frees them for a new action", () => {
  const { log, record } = run();
  const first = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(first.type, "roll_requested");
  assert.throws(
    () => record({ type: "resolve_rule", action: "check", args: { ...climb, skill: "intimidar" }, manual: ["valen"] }),
    /still has roll/,
  );
  record({ type: "cancel_roll", rollId: first.payload.rollId });
  assert.throws(() => record({ type: "answer_roll", rollId: first.payload.rollId, answer: { faces: [3] } }), /not waiting/);
  const second = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(second.type, "roll_requested");
  assert.equal(replay(log, d20Ruleset).rolls.get(first.payload.rollId)?.status, "cancelled");
});

test("replay rejects a resolution that does not follow from the answered rolls", () => {
  const { log, record } = run();
  const requested = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(requested.type, "roll_requested");
  record({ type: "answer_roll", rollId: requested.payload.rollId, answer: { faces: [2] } });
  record(resumeRule(replay(log, d20Ruleset), requested.payload.rollId));

  const edited = structuredClone(log);
  const answer = edited.at(-2) as Extract<CanonEvent, { type: "roll_answered" }>;
  answer.payload.answer = { faces: [19] };
  assert.throws(() => replay(edited, d20Ruleset), /Rule replay mismatch/);

  const reused = structuredClone(log);
  reused.push({ ...structuredClone(log.at(-1)!), seq: log.length + 1 });
  assert.throws(() => replay(reused, d20Ruleset), /not answered/);

  const stray = structuredClone(log);
  const request = stray.at(-3) as Extract<CanonEvent, { type: "roll_requested" }>;
  request.payload.request.terms[0].value = 6;
  assert.throws(() => replay(stray, d20Ruleset), /Roll request replay mismatch/);
});

test("cancelling any roll of a multi-player action closes the whole action", () => {
  const { log, record } = run();
  const initiative = {
    combatants: [{ id: "valen", agi: 1, isPlayer: true }, { id: "ana", agi: 2, isPlayer: true }],
  };
  const first = record({ type: "resolve_rule", action: "roll_initiative", args: initiative, manual: ["valen", "ana"] });
  assert.equal(first.type, "roll_requested");
  assert.equal(first.payload.request.roller, "valen");
  record({ type: "answer_roll", rollId: first.payload.rollId, answer: { faces: [12] } });
  const second = record(resumeRule(replay(log, d20Ruleset), first.payload.rollId));
  assert.equal(second.type, "roll_requested");
  assert.equal(second.payload.request.roller, "ana");

  record({ type: "cancel_roll", rollId: first.payload.rollId });
  const state = replay(log, d20Ruleset);
  assert.equal(state.rolls.get(first.payload.rollId)?.status, "cancelled");
  assert.equal(state.rolls.get(second.payload.rollId)?.status, "cancelled");
  assert.equal(openRoll(state, "ana"), undefined);
  const again = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen", "ana"] });
  assert.equal(again.type, "roll_requested");
});

test("cancelling an attack after both its rolls are answered closes the damage roll too", () => {
  const { log, record } = run();
  const goblin = createMonster("E", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" });
  const attack = {
    attacker: { actorKind: "character", sheet: valen },
    target: { actorKind: "monster", sheet: goblin },
  };
  const toHit = record({ type: "resolve_rule", action: "attack", args: attack, manual: ["valen"] });
  assert.equal(toHit.type, "roll_requested");
  record({ type: "answer_roll", rollId: toHit.payload.rollId, answer: { faces: [15] } });
  const damage = record(resumeRule(replay(log, d20Ruleset), toHit.payload.rollId));
  assert.equal(damage.type, "roll_requested");
  record({ type: "answer_roll", rollId: damage.payload.rollId, answer: { total: 5 } });

  record({ type: "cancel_roll", rollId: toHit.payload.rollId });
  const state = replay(log, d20Ruleset);
  assert.equal(state.rolls.get(damage.payload.rollId)?.status, "cancelled");
  assert.equal(openRoll(state, "valen"), undefined);
  const again = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(again.type, "roll_requested");
});

test("an accepted action stays open through its pending roll and takes exactly one terminal record", () => {
  const { log, record } = run();
  record({ type: "set_sheet", playerId: "valen", sheet: valen });
  const input = "a".repeat(64);
  const accept = { type: "accept_action", actionId: "turn-1-valen", turn: 1, playerId: "valen", input } as const;
  record(accept);
  assert.throws(() => record(accept), /already accepted/);
  assert.throws(() => record({ ...accept, actionId: "turn-1-valen-again" }), /already has an open action/);
  assert.throws(() => record({ ...accept, actionId: "turn-1-nadie", playerId: "nadie" }), /Unknown player/);
  const requested = record({ type: "resolve_rule", action: "check", args: climb, manual: ["valen"] });
  assert.equal(requested.type, "roll_requested");
  assert.equal(openAction(replay(log, d20Ruleset), "valen")?.status, "accepted");
  record({ type: "answer_roll", rollId: requested.payload.rollId, answer: { faces: [15] } });
  record({ type: "resolve_action", actionId: accept.actionId });
  for (const terminal of [
    { type: "resolve_action", actionId: accept.actionId },
    { type: "reject_action", actionId: accept.actionId, reason: "turn_advanced" },
  ] as const) assert.throws(() => record(terminal), /is not open/);
  const state = replay(log, d20Ruleset);
  assert.equal(openAction(state, "valen"), undefined);
  assert.equal(state.actions.get(accept.actionId)?.status, "resolved");
  record({ ...accept, actionId: "turn-2-valen", turn: 2 });
  record({ type: "reject_action", actionId: "turn-2-valen", reason: "roll_cancelled" });
  assert.equal(replay(log, d20Ruleset).actions.get("turn-2-valen")?.status, "rejected");
});
