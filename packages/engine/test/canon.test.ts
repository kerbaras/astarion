import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { propose, replay, startRun } from "../src/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const campaign: unknown = JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
));
const first = { sessionId: "first", actor: "party" };
const second = { sessionId: "second", actor: "party" };

function pathFor(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "astarion-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "canon.sqlite");
}

test("SQLite records a command once, returns its original event after reopen, and rejects ID collisions", (t) => {
  const path = pathFor(t);
  const command = { type: "kill_npc", npcId: "queen" } as const;
  const identity = { id: "kill-queen", expectedSeq: 2 };
  const writer = new SqliteCanonLog(path);
  writer.initialize(campaign, 42, first);
  identity.expectedSeq = writer.project().seq;
  assert.throws(() => writer.transaction((record) => {
    record(command, first, undefined, identity);
    throw new Error("batch aborted");
  }), /batch aborted/);
  assert.equal(writer.project().seq, identity.expectedSeq);
  assert.throws(() => writer.record(command, first, undefined, { ...identity, expectedSeq: 0 }), /head changed/i);
  const original = writer.record(command, first, undefined, identity);
  writer.close();
  const reopened = new SqliteCanonLog(path);
  t.after(() => reopened.close());
  const retry = reopened.record.bind(reopened);
  assert.deepEqual(retry(command, first, undefined, identity), original);
  assert.throws(() => retry(command, { ...first, actor: "other" }, undefined, identity), /collision/i);
  assert.throws(() => retry({ type: "kill_npc", npcId: "druid" }, first, undefined, identity), /collision/i);
  assert.equal(reopened.read().at(-1)?.seq, original.seq);
});

test("new runs pin the full campaign by content and explicitly identify the engine runtime", () => {
  const original = campaign as Record<string, unknown>;
  const state = replay(startRun(original, 42, first));
  const same = replay(startRun(Object.fromEntries(Object.entries(original).reverse()), 19, second));
  const changed = replay(startRun({ ...original, title: "Una campaña distinta" }, 42, first));
  assert.equal(state.run.runtimeVersion, 1);
  assert.match(state.run.packageHash!, /^[a-f0-9]{64}$/);
  assert.equal(state.run.packageHash, same.run.packageHash);
  assert.notEqual(state.run.packageHash, changed.run.packageHash);
});

test("replay rejects a pinned package whose content does not match its hash", () => {
  const [header, ...events] = startRun(campaign, 42, first);
  assert.equal(header.type, "run_started");
  assert.throws(() => replay([
    { ...header, payload: { ...header.payload, campaignPackage: { title: "Otro paquete" } } }, ...events,
  ]), /Campaign package hash mismatch/);
});

test("replay rejects an unknown runtime instead of falling back to the current reducer", () => {
  const [header, ...events] = startRun(campaign, 42, first);
  assert.throws(() => replay([
    { ...header, payload: { ...header.payload, runtimeVersion: 999 } }, ...events,
  ]), /Unsupported engine runtime version: 999/);
});

test("the dungeon in the south stays put after visits, later draws and a restart", (t) => {
  const path = pathFor(t);
  const writer = new SqliteCanonLog(path);
  const original = (() => {
    try {
      writer.initialize(campaign, 42, first);
      const dungeon = writer.project().world.locations.get("southern_dungeon")!;
      assert.deepEqual([dungeon.regionId, dungeon.x, dungeon.y, dungeon.visited], ["south", 0, -8, false]);
      writer.record({ type: "move_party", locationId: "crossroads" }, first);
      writer.record({ type: "move_party", locationId: "southern_dungeon" }, first);
      writer.record({ type: "move_party", locationId: "crossroads" }, first);
      return dungeon;
    } finally {
      writer.close();
    }
  })();
  const reopened = new SqliteCanonLog(path);
  try {
    reopened.record({ type: "roll_table", tableId: "dungeons" }, second);
    reopened.record({ type: "move_party", locationId: "southern_dungeon" }, second);
    const state = reopened.project();
    assert.deepEqual(state.world.locations.get("southern_dungeon"), { ...original, visited: true });
    assert.equal(state.world.partyLocationId, "southern_dungeon");
    assert.equal(reopened.read().filter(({ type }) => type === "location_instantiated").length, 1);
    assert.throws(() => reopened.initialize(campaign, 123, second), /already initialized/);
  } finally {
    reopened.close();
  }
});

test("druids stay hostile after the queen dies, including in later sessions", (t) => {
  const path = pathFor(t);
  const writer = new SqliteCanonLog(path);
  try {
    writer.initialize(campaign, 42, first);
    assert.equal(writer.project().world.factions.get("druids")?.attitude, "neutral");
    writer.record({ type: "kill_npc", npcId: "queen" }, first);
    assert.equal(writer.project().world.factions.get("druids")?.attitude, "hostile");
  } finally {
    writer.close();
  }
  const reopened = new SqliteCanonLog(path);
  try {
    reopened.record({ type: "set_scene", sceneId: "second_encounter" }, second);
    reopened.record({ type: "roll_table", tableId: "dungeons" }, second);
    assert.throws(() => reopened.record({ type: "kill_npc", npcId: "queen" }, second), /already dead/);
    const state = reopened.project();
    assert.equal(state.world.npcs.get("queen")?.alive, false);
    assert.equal(state.world.factions.get("druids")?.attitude, "hostile");
    assert.equal(reopened.read().filter(({ type }) => type === "npc_killed").length, 1);
  } finally {
    reopened.close();
  }
});

test("a threat can arrive along a legal route or appear at its current location, but not twice", () => {
  const initial = startRun(campaign, 42, first);
  const atCrossroads = [...initial, propose(initial, { type: "move_party", locationId: "crossroads" }, first)];
  assert.throws(() => propose(atCrossroads, {
    type: "bring_npc_to_party", npcId: "queen", path: ["crossroads"],
  }, first), /Invalid arrival route/);
  const arrival = propose(atCrossroads, {
    type: "bring_npc_to_party", npcId: "queen", path: ["southern_dungeon", "crossroads"],
  }, first);
  assert.equal(arrival.type, "npc_arrived");
  const state = replay([...atCrossroads, arrival]);
  assert.equal(state.world.npcs.get("queen")?.locationId, state.world.partyLocationId);
  assert.equal(state.world.npcs.get("queen")?.appeared, true);
  assert.deepEqual(state.sessions.get(first.sessionId)?.initiative, []);

  const atDungeon = [...initial, propose(initial, { type: "move_party", locationId: "southern_dungeon" }, first)];
  const reveal = { type: "bring_npc_to_party", npcId: "queen", path: ["southern_dungeon"] } as const;
  const command = { ...reveal, path: [...reveal.path] };
  const revealed = [...atDungeon, propose(atDungeon, command, first)];
  assert.equal(replay(revealed).world.npcs.get("queen")?.appeared, true);
  assert.throws(() => propose(revealed, command, first), /Invalid arrival route/);
});

test("replay preserves the package's ruleset identity without loading a module", () => {
  const log = startRun(campaign, 42, first);
  assert.deepEqual(replay(log).run.ruleset, { id: "undecided", version: "0" });
});

test("recorded dice replay from the stored seed and indexes; corrupted dice or sequence are rejected", () => {
  const log = startRun(campaign, 42, first);
  const dice = propose(log, { type: "roll_dice", count: 2, sides: 20 }, first);
  assert.deepEqual(dice.rng.map(({ index }) => index), [1, 2]);
  assert.deepEqual(dice, propose(log, { type: "roll_dice", count: 2, sides: 20 }, first));
  const state = replay([...log, dice]);
  assert.deepEqual(state.dice, [{
    seq: dice.seq, count: 2, sides: 20, faces: [dice.rng[0].value, dice.rng[1].value],
    total: dice.rng[0].value + dice.rng[1].value,
  }]);
  const bad = structuredClone(dice);
  bad.rng[0].value = (bad.rng[0].value % 20) + 1;
  assert.throws(() => replay([...log, bad]), /RNG replay mismatch/);
  assert.throws(() => replay([...log, { ...dice, seq: dice.seq + 1 }]), /Unexpected event or sequence/);
});

test("new runs can roll a different dungeon, but different seeds never move the slot", () => {
  const variants = new Set<string>();
  for (let seed = 0; seed < 32; seed++) {
    const dungeon = replay(startRun(campaign, seed, first)).world.locations.get("southern_dungeon")!;
    variants.add(dungeon.name);
    assert.deepEqual([dungeon.x, dungeon.y], [0, -8]);
  }
  assert.deepEqual(variants, new Set(["Puerta del Musgo", "Bóveda de Raíces"]));
});

test("replays world flags, party sheets, inventory, XP and session-scoped scene and initiative", () => {
  const log = startRun(campaign, 42, first);
  log.push(propose(log, { type: "set_sheet", playerId: "ana", sheet: { name: "Ana" } }, first));
  log.push(propose(log, { type: "set_inventory", playerId: "ana", itemId: "torch", quantity: 2 }, first));
  log.push(propose(log, { type: "grant_xp", playerId: "ana", amount: 10 }, first));
  log.push(propose(log, { type: "set_sheet", playerId: "ana", sheet: { name: "Ana", ready: true } }, second));
  log.push(propose(log, { type: "set_scene", sceneId: "first_scene" }, first));
  log.push(propose(log, { type: "start_combat", order: [{ id: "ana", initiative: 14 }, { id: "queen", initiative: 9 }] }, first));
  log.push(propose(log, { type: "set_scene", sceneId: "second_scene" }, second));
  log.push(propose(log, { type: "set_quest", questId: "find_gate", flag: "open" }, second));
  const state = replay(log);
  assert.deepEqual(state.party.get("ana"), {
    sheet: { name: "Ana", ready: true }, inventory: new Map([["torch", 2]]), xp: 10,
  });
  assert.equal(state.world.quests.get("find_gate"), "open");
  assert.deepEqual(state.sessions.get("first"), {
    sceneId: "first_scene", initiative: ["ana", "queen"],
    combat: { round: 1, actor: null, order: [{ id: "ana", initiative: 14, active: true }, { id: "queen", initiative: 9, active: true }] },
  });
  assert.deepEqual(state.sessions.get("second"), { sceneId: "second_scene", initiative: [] });
});

test("sheets with a top-level or nested __proto__ key are rejected before parsing can drop it", () => {
  const log = startRun(campaign, 42, first);
  const playerId = "ana";
  const validEvent = propose(log, { type: "set_sheet", playerId, sheet: {} }, first);
  for (const raw of ['{"__proto__": null}', '{"nested": [{"__proto__": null}]}']) {
    const sheet = JSON.parse(raw);
    assert.throws(
      () => propose(log, { type: "set_sheet", playerId, sheet }, first),
      /Sheet must not contain a __proto__ key/,
    );
    assert.throws(
      () => replay([...log, { ...validEvent, payload: { playerId, sheet } }]),
      /Sheet must not contain a __proto__ key/,
    );
  }
});

test("SQLite blocks edits; rejected commands consume neither sequences nor draws", (t) => {
  const path = pathFor(t);
  const canon = new SqliteCanonLog(path);
  try {
    canon.initialize(campaign, 42, first);
    const before = canon.read();
    assert.throws(() => canon.record({ type: "move_party", locationId: "unknown" }, first), /Unknown location/);
    assert.throws(() => canon.record({ type: "roll_table", tableId: "unknown" }, first), /Unknown table/);
    assert.deepEqual(canon.read(), before);
    const accepted = canon.record({ type: "roll_dice", count: 1, sides: 6 }, first);
    assert.equal(accepted.seq, before.length + 1);
    assert.equal(accepted.rng[0].index, replay(before).nextDrawIndex);
    const db = new DatabaseSync(path);
    try {
      assert.throws(() => db.exec("DELETE FROM canon_events WHERE seq = 1"), /append-only/);
      assert.throws(() => db.exec("UPDATE canon_events SET event_json = '{}' WHERE seq = 1"), /append-only/);
      assert.throws(() => db.exec("REPLACE INTO canon_events VALUES (1, '{}')"), /next sequence/);
    } finally {
      db.close();
    }
  } finally {
    canon.close();
  }
});
