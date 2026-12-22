import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { STARTING_COINS, characterSheetSchema, d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel } from "@astarion/brain/model";
import { kit } from "@astarion/brain/test/scene-outcome-fixtures";
import { MultiplayerGame } from "../src/multiplayer.js";

const model: DmModel = { async generate() { throw new Error("The bag must not call the model."); } };

test("a new hero can afford a first purchase, and bought and stolen objects show in their bag", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-hero-bag-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = kit();
  const herbalist = campaign.kit.npcs.find(({ id }) => id === "herbalist")!;
  herbalist.wares = [{ id: "carcaj", name: "Carcaj de cuero", price: 3 }];
  herbalist.loot = [{ kind: "item", id: "llave_deposito", name: "Llave del depósito", quantity: 1 }];
  const game = new MultiplayerGame(model, "hero-bag", path, () => {}, {
    size: 1, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  });
  t.after(async () => { await game.close(); });
  const ana = game.join("Ana", "guerrero");
  const panels = () => {
    const { panels } = game.playerState(0, 0, 0, ana.token);
    if (!("items" in panels)) throw new Error("Expected a d20 hero");
    return panels;
  };
  const character = () => panels().character;
  assert.ok(STARTING_COINS > 0);
  assert.equal(character().inventory.coins, STARTING_COINS);

  const canon = new SqliteCanonLog(path, d20Ruleset);
  try {
    const dm = { sessionId: game.id, actor: "dm" };
    // The Brain moves sheet coins into the purse before a purchase, as turn-plan-executor does.
    const sheet = characterSheetSchema.parse(canon.project().party.get(ana.playerId)?.sheet);
    canon.record({ type: "set_inventory", playerId: ana.playerId, itemId: "coins", quantity: sheet.inventory.coins }, dm);
    canon.record({ type: "set_sheet", playerId: ana.playerId, sheet: { ...sheet, inventory: { ...sheet.inventory, coins: 0 } } }, dm);
    canon.record({ type: "buy_ware", sceneId: "yard", npcId: "herbalist", playerId: ana.playerId, wareId: "carcaj", quantity: 1,
      cause: { sourceId: ana.playerId } }, dm);
    canon.record({ type: "steal_from_npc", sceneId: "yard", npcId: "herbalist", playerId: ana.playerId, itemId: "llave_deposito",
      cause: { sourceId: ana.playerId } }, dm);
  } finally {
    canon.close();
  }
  assert.equal(character().inventory.coins, STARTING_COINS - 3);
  assert.deepEqual(panels().items, [
    { id: "carcaj", name: "Carcaj de cuero", quantity: 1 },
    { id: "llave_deposito", name: "Llave del depósito", quantity: 1 },
  ]);
});
