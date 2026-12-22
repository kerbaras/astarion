import assert from "node:assert/strict";
import { test } from "node:test";
import { ambushBudget } from "../src/index.js";
import { createMonster, monsterTier, sizeAmbusher } from "../src/rulesets/d20/index.js";
import type { MonsterSheet } from "../src/rulesets/d20/index.js";

const roundOfCrits = ({ actionsPerRound, damageDice, damageBonus }: MonsterSheet) =>
  actionsPerRound * Math.max(1, 2 * damageDice.count * damageDice.sides + damageBonus);

test("a boss beyond rank S counts as the most dangerous tier and an ambush still sizes it down", () => {
  const titan = createMonster("S", { id: "titan", name: "Titán", isBoss: true, maxHp: 400, def: 20 });
  assert.equal(monsterTier(titan), 7);
  const sized = sizeAmbusher(titan, ambushBudget(1, [{ level: 1, hp: 14 }]));
  assert.deepEqual([sized.rank, sized.isBoss, sized.telegraphedSpecial, sized.maxHp, sized.def], ["E", false, null, 12, 11]);
});

test("an ambusher's round of criticals stays below the weakest hero's HP down to 2 HP", () => {
  const brute = createMonster("E", { id: "bruto", name: "Bruto" });
  for (const hp of [8, 5, 3, 2]) {
    const sized = sizeAmbusher(brute, ambushBudget(1, [{ level: 1, hp }]));
    assert.ok(roundOfCrits(sized) < hp, `${hp} HP: ${sized.damageDice.count}d${sized.damageDice.sides}${sized.damageBonus}`);
  }
});
