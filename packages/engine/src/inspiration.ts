import { z } from "zod";
import { pinnedCheckOptions } from "./check-options.js";
import type { RuleRequest } from "./events.js";
import type { Projection } from "./projections.js";

import { STAKES_CHECK } from "./stakes-checks.js";
const spenderArgs = z.union([
  z.object({ playerId: z.string() }).transform(({ playerId }) => playerId),
  z.object({ actorId: z.string() }).transform(({ actorId }) => actorId),
]);

function spender(rule: RuleRequest): string {
  if (rule.action !== STAKES_CHECK && rule.action !== "act") {
    throw new Error("Inspiración only grants Ventaja on an authored check or an attack");
  }
  return spenderArgs.parse(rule.args);
}

export function inspirationBalance(state: Projection, playerId: string): number {
  return state.inspiration.get(playerId) ?? 0;
}

/** Rejects a spend the hero cannot cover, counting tokens already promised to their other open rolls. */
export function authorizeInspiration(state: Projection, rule: RuleRequest) {
  if (!rule.inspiration) return;
  if (!pinnedCheckOptions(state.run).inspirationCap) throw new Error("Inspiración is disabled for this run");
  const hero = spender(rule);
  if (!state.party.has(hero)) throw new Error(`Only a hero can spend Inspiración: ${hero}`);
  const reserved = [...state.rolls].filter(([id, roll]) => roll.pending.inspiration && !rule.rolls?.includes(id)
    && (roll.status === "pending" || roll.status === "answered") && spender(roll.pending) === hero).length;
  if (inspirationBalance(state, hero) - reserved < 1) throw new Error(`${hero} has no Inspiración to spend`);
}

/** Whether a failed authored check earns its roller a token, after any token the same roll spent. */
export function earnsInspiration(state: Projection, rule: RuleRequest, playerId: string): boolean {
  const { inspirationCap } = pinnedCheckOptions(state.run);
  return inspirationBalance(state, playerId) - (rule.inspiration ? 1 : 0) < inspirationCap;
}

export function spendInspiration(state: Projection, rule: RuleRequest) {
  if (!rule.inspiration) return;
  const hero = spender(rule);
  state.inspiration.set(hero, inspirationBalance(state, hero) - 1);
}

export function grantInspiration(state: Projection, playerId: string) {
  state.inspiration.set(playerId, inspirationBalance(state, playerId) + 1);
}
