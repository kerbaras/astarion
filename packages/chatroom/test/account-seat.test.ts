import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { DmModel } from "@astarion/brain/model";
import { MultiplayerGame } from "../src/multiplayer.js";

const model: DmModel = { async generate() { throw new Error("Seating a character must not call the model."); } };

test("an account join that cannot save its membership leaves no character behind", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-account-seat-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  let game = new MultiplayerGame(model, "account-seat", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, openSeats: true, seed: 7,
  });
  t.after(async () => { await game.close(); });

  const outside = new DatabaseSync(path);
  outside.exec("CREATE TRIGGER lost_power BEFORE INSERT ON hosted_game BEGIN SELECT RAISE(ABORT, 'power lost'); END");
  assert.throws(() => game.join("Ana", "guerrero", undefined, "user_ana"), /power lost/);
  outside.exec("DROP TRIGGER lost_power");
  outside.close();

  await game.close();
  game = new MultiplayerGame(model, "account-seat", path, () => {});
  assert.equal(game.accountSeat("user_ana"), null);
  assert.deepEqual(game.seats(), { taken: 0, size: 2 }, "the seat is still free");
  const seat = game.join("Ana", "guerrero", undefined, "user_ana");
  assert.equal(game.accountSeat("user_ana")?.playerId, seat.playerId, "the same name and account sit down again");
});
