import { isDeepStrictEqual } from "node:util";
import { authorizeRule } from "./action-legality.js";
import { rollRequestSchema } from "./dice.js";
import type { Dice, RollRequest, RolledDice } from "./dice.js";
import type { RuleRequest } from "./events.js";
import { isFleeRule, resolveFlee } from "./flee.js";
import { authorizeInspiration } from "./inspiration.js";
import type { Projection } from "./projections.js";
import { draw } from "./rng.js";
import type { Draw } from "./rng.js";
import { systemContext } from "./ruleset.js";
import type { JsonValue, Ruleset } from "./ruleset.js";

export type RollRecord = {
  seq: number;
  request: RollRequest;
  pending: RuleRequest;
  status: "pending" | "answered" | "consumed" | "cancelled";
  by: "player" | "engine" | null;
  result: RolledDice | null;
};

export type Resolution =
  | { kind: "resolved"; outcome: JsonValue; rng: Draw[] }
  | { kind: "roll_needed"; request: RollRequest };

class RollNeeded {
  constructor(readonly request: RollRequest) {}
}

const canonical = (request: RollRequest): RollRequest => JSON.parse(JSON.stringify(rollRequestSchema.parse(request)));

function sameRule(a: RuleRequest, b: RuleRequest) {
  return a.action === b.action && a.revision === b.revision && isDeepStrictEqual(a.args, b.args)
    && isDeepStrictEqual(a.manual ?? [], b.manual ?? []) && a.inspiration === b.inspiration;
}

export function answeredRolls(state: Projection, rule: RuleRequest): RollRecord[] {
  const rollIds = rule.rolls ?? [];
  return rollIds.map((rollId, index) => {
    const roll = state.rolls.get(rollId);
    if (!roll || roll.status !== "answered" || !roll.result) throw new Error(`Roll ${rollId} is not answered`);
    if (!sameRule(roll.pending, rule) || !isDeepStrictEqual(roll.pending.rolls ?? [], rollIds.slice(0, index))) {
      throw new Error(`Roll ${rollId} belongs to another action`);
    }
    return roll;
  });
}

/** Resolves a rule, taking player-owned dice from answered rolls and the rest from the run's RNG. */
export function resolveRule(state: Projection, ruleset: Ruleset | undefined, rule: RuleRequest, sessionId: string): Resolution {
  if (!ruleset || ruleset.id !== state.run.ruleset.id || ruleset.version !== state.run.ruleset.version) {
    throw new Error("No matching ruleset is configured");
  }
  const answered = answeredRolls(state, rule);
  const system = ruleset.system;
  if (system && rule.inspiration) throw new Error("Ruleset-specific options belong in rule args");
  if (!system) authorizeInspiration(state, rule);
  const { action, args } = system ? rule : authorizeRule(state, sessionId, rule);
  const manual = new Set(rule.manual ?? []);
  const rng: Draw[] = [];
  let used = 0;
  const dice: Dice = {
    roll(input) {
      const request = canonical(input);
      if (!manual.has(request.roller)) {
        const faces = Array.from({ length: request.count }, () => {
          const next = draw(state.run.seed, state.nextDrawIndex + rng.length, request.sides);
          rng.push(next);
          return next.value;
        });
        return { faces, total: faces.reduce((sum, face) => sum + face, 0) };
      }
      const next = answered[used];
      if (!next) throw new RollNeeded(request);
      if (!isDeepStrictEqual(next.request, request)) throw new Error(`Roll ${rule.rolls?.[used]} no longer matches the action`);
      used++;
      return next.result!;
    },
  };
  let outcome: JsonValue;
  try {
    outcome = isFleeRule(state, rule.action) ? resolveFlee(state, sessionId, rule, dice)
      : ruleset.resolve({ action, args }, dice, rule.revision ?? 0,
        system && systemContext(state, sessionId, system.defaultChecks));
  } catch (error) {
    if (error instanceof RollNeeded) return { kind: "roll_needed", request: error.request };
    throw error;
  }
  if (used !== answered.length) throw new Error("The action did not use every answered roll");
  return { kind: "resolved", outcome, rng };
}

export function openRoll(state: Projection, roller: string): [string, RollRecord] | undefined {
  return [...state.rolls].find(([, roll]) => roll.status === "pending" && roll.request.roller === roller);
}
