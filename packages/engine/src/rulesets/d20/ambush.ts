import type { AmbushBudget } from "../../ambush.js";
import { MONSTER_RANK_IDS, MONSTER_RANKS } from "./constants.js";
import type { DiceSpec } from "./constants.js";
import type { MonsterSheet } from "./schemas.js";

const averageHit = (dice: DiceSpec, bonus: number) => dice.count * (dice.sides + 1) / 2 + bonus;
const smallerDie: Record<number, number> = { 12: 10, 10: 8, 8: 6, 6: 4, 4: 2 };

/** The danger tier a monster's own numbers fight at: the first rank it does not exceed (E is 1, A is 5, S is 6, beyond S 7). */
export function monsterTier(sheet: MonsterSheet): number {
  const fits = MONSTER_RANK_IDS.findIndex((rank) => {
    const spec = MONSTER_RANKS[rank];
    return sheet.maxHp <= spec.hp && sheet.def <= spec.def && sheet.attackBonus <= spec.attackBonus
      && sheet.actionsPerRound <= spec.actionsPerRound
      && averageHit(sheet.damageDice, sheet.damageBonus) <= averageHit(spec.damageDice, spec.damageBonus);
  });
  return fits === -1 ? MONSTER_RANK_IDS.length + 1 : fits + 1;
}

/**
 * The monster an ambush may bring under its budget: one above the budget's tier fights with that tier's rank numbers
 * (and no boss moves), and its blows shrink until a round of criticals cannot drop the weakest hero.
 */
export function sizeAmbusher(sheet: MonsterSheet, { tier, weakestHp }: AmbushBudget): MonsterSheet {
  let sized = sheet;
  if (monsterTier(sheet) > tier) {
    const spec = MONSTER_RANKS[MONSTER_RANK_IDS[tier - 1]];
    const maxHp = Math.min(sheet.maxHp, spec.hp);
    sized = {
      ...sheet, rank: spec.rank, isBoss: false, telegraphedSpecial: null, maxHp, hp: Math.min(sheet.hp, maxHp),
      def: Math.min(sheet.def, spec.def), attackBonus: Math.min(sheet.attackBonus, spec.attackBonus),
      actionsPerRound: Math.min(sheet.actionsPerRound, spec.actionsPerRound), xp: Math.min(sheet.xp, spec.xp),
      ...averageHit(sheet.damageDice, sheet.damageBonus) > averageHit(spec.damageDice, spec.damageBonus)
        && { damageDice: { ...spec.damageDice }, damageBonus: spec.damageBonus },
    };
  }
  let { actionsPerRound: actions, damageDice: dice, damageBonus: bonus } = sized;
  // A hit always deals at least 1, so only a hero at 1 HP can still fall to the opening round.
  while (actions * Math.max(1, 2 * dice.count * dice.sides + bonus) >= weakestHp) {
    if (actions > 1) actions--;
    else if (dice.count > 1) dice = { ...dice, count: dice.count - 1 };
    else if (bonus > 0) bonus--;
    else if (smallerDie[dice.sides]) dice = { ...dice, sides: smallerDie[dice.sides] };
    else if (2 * dice.sides + bonus > 1) bonus--;
    else break;
  }
  return { ...sized, actionsPerRound: actions, damageDice: dice, damageBonus: bonus };
}
