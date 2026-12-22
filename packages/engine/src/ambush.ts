import { MAX_DANGER_TIER } from "@astarion/package-schema";

export type AmbushHero = { readonly level: number; readonly hp: number };

/**
 * What an ambush may throw at the standing party: one foe per hero, none above the lower of the place's danger tier
 * and the party's own tier (levels 1-2 are tier 1, 3-4 tier 2, and so on), and none whose blows could all land as
 * criticals and drop the weakest hero from where they stand in one round.
 */
export function ambushBudget(placeTier: number, heroes: readonly AmbushHero[]) {
  if (!heroes.length) return { tier: 1, foes: 0, weakestHp: 0 };
  const level = Math.floor(heroes.reduce((sum, { level }) => sum + level, 0) / heroes.length);
  return {
    tier: Math.max(1, Math.min(placeTier, Math.ceil(level / 2), MAX_DANGER_TIER)),
    foes: heroes.length,
    weakestHp: Math.min(...heroes.map(({ hp }) => hp)),
  };
}

export type AmbushBudget = ReturnType<typeof ambushBudget>;
