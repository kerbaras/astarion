import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { propose, replay, startRun } from "../src/index.js";
import type { CanonEvent, Command } from "../src/index.js";

const campaign = JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8"));

const context = { sessionId: "table", actor: "dm" };

function run() {
  const log: CanonEvent[] = startRun(campaign, 7, context);
  const record = (command: Command) => {
    const event = propose(log, command, context);
    log.push(event);
    return event;
  };
  const turn = () => {
    const event = record({ type: "next_turn" });
    assert.equal(event.type, "turn_started");
    return `${event.payload.round}:${event.payload.actor}`;
  };
  return { log, record, turn };
}

const order = [{ id: "ana", initiative: 17 }, { id: "goblin", initiative: 12 }, { id: "beto", initiative: 9 }];

test("turns follow initiative and a new round starts after the last combatant", () => {
  const { log, record, turn } = run();
  record({ type: "start_combat", order });
  assert.deepEqual([turn(), turn(), turn(), turn()], ["1:ana", "1:goblin", "1:beto", "2:ana"]);
  const combat = replay(log).sessions.get("table")?.combat;
  assert.deepEqual({ actor: combat?.actor, round: combat?.round }, { actor: "ana", round: 2 });
});

test("a combatant who leaves is skipped, even when they leave on their own turn", () => {
  const { record, turn } = run();
  record({ type: "start_combat", order });
  assert.equal(turn(), "1:ana");
  assert.equal(turn(), "1:goblin");
  record({ type: "leave_combat", id: "goblin", reason: "dead" });
  assert.deepEqual([turn(), turn(), turn()], ["1:beto", "2:ana", "2:beto"]);
  assert.throws(() => record({ type: "leave_combat", id: "goblin", reason: "dead" }), /Not in combat/);
});

test("a joining combatant takes their initiative slot and acts this round only if it is still ahead", () => {
  const { log, record, turn } = run();
  record({ type: "start_combat", order });
  assert.equal(turn(), "1:ana");
  record({ type: "join_combat", id: "wolf", initiative: 10 });
  record({ type: "join_combat", id: "crow", initiative: 20 });
  assert.deepEqual([turn(), turn(), turn(), turn()], ["1:goblin", "1:wolf", "1:beto", "2:crow"]);
  assert.deepEqual(replay(log).sessions.get("table")?.initiative, ["crow", "ana", "goblin", "wolf", "beto"]);
  assert.throws(() => record({ type: "join_combat", id: "wolf", initiative: 3 }), /Already in combat/);
});

test("combat must be started before turns and ended before the next one", () => {
  const { log, record, turn } = run();
  assert.throws(() => record({ type: "next_turn" }), /No combat in progress/);
  assert.throws(() => record({ type: "start_combat", order: [order[2], order[0]] }), /highest initiative down/);
  record({ type: "start_combat", order });
  assert.throws(() => record({ type: "start_combat", order }), /already in progress/);
  turn();
  record({ type: "end_combat", reason: "party_won" });
  const session = replay(log).sessions.get("table");
  assert.deepEqual(session, { sceneId: null, initiative: [] });
  record({ type: "start_combat", order });
  assert.equal(turn(), "1:ana");
  for (const id of ["ana", "goblin", "beto"]) record({ type: "leave_combat", id, reason: "fled" });
  assert.throws(() => turn(), /No combatant can take a turn/);
});

test("a combat resumed mid-fight continues from its actor and round", () => {
  const { record, turn } = run();
  assert.throws(() => record({ type: "start_combat", order, resume: { actor: "wolf", round: 3 } }), /wolf is not in the combat order/);
  record({ type: "start_combat", order, resume: { actor: "goblin", round: 3 } });
  assert.deepEqual([turn(), turn()], ["3:beto", "4:ana"]);
});

test("replay rejects a turn that skips the combatant whose turn it is", () => {
  const { log, record, turn } = run();
  record({ type: "start_combat", order });
  turn();
  const tampered = log.map((event) => event.type === "turn_started"
    ? { ...event, payload: { actor: "goblin", round: 1 } } : event);
  assert.throws(() => replay(tampered), /Turn replay mismatch .* expected ana in round 1/);
});
