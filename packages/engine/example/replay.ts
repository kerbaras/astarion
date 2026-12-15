import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replay } from "../src/index.js";
import type { Command } from "../src/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const campaign: unknown = JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
));
const directory = mkdtempSync(join(tmpdir(), "astarion-replay-"));
const path = join(directory, "canon.sqlite");
const context = { sessionId: "session_one", actor: "demo" };
const seed = 42;
const commands: Command[] = [
  { type: "move_party", locationId: "crossroads" },
  { type: "move_party", locationId: "southern_dungeon" },
  { type: "roll_dice", count: 2, sides: 20 },
  { type: "kill_npc", npcId: "queen" },
];
try {
  const writer = new SqliteCanonLog(path);
  let recorded;
  try {
    const accepted = writer.initialize(campaign, seed, context);
    for (const command of commands) accepted.push(writer.record(command, context));
    recorded = replay(accepted);
  } finally {
    writer.close();
  }
  const reader = new SqliteCanonLog(path);
  try {
    const replayed = reader.project();
    assert.deepEqual(replayed, recorded);
    const dungeon = replayed.world.locations.get("southern_dungeon")!;
    const [{ faces, total }] = replayed.dice;
    console.log(`Recorded ${recorded.seq} SQLite events (seed ${seed}); replayed ${replayed.seq} after reopen.`);
    console.log(`Projected state: ${dungeon.name} at (${dungeon.x}, ${dungeon.y}), visited=${dungeon.visited}; queen alive=${replayed.world.npcs.get("queen")?.alive}; druids=${replayed.world.factions.get("druids")?.attitude}.`);
    console.log(`Dice: 2d20 [${faces.join(", ")}] = ${total}; verified ${replayed.nextDrawIndex} RNG draws including map generation.`);
    console.log("Replay matched: full projected state and dice.");
  } finally {
    reader.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
