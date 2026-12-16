import { z } from "zod";
import { eventSchemaV1, eventSchemaV2 } from "./events.js";
import type { CanonEvent, RunStarted } from "./events.js";
import { verifyPackagePin } from "./package-pin.js";
import { applyEventV1, initialStateV1 } from "./projections.js";
import type { Projection } from "./projections.js";
import type { Ruleset } from "./ruleset.js";
import { d20Ruleset } from "./rulesets/d20/index.js";
import { applySceneEvent, initialStateV2 } from "./scenes.js";
import { applyStakesOutcome, authorizeStakesRoll, declareCheckHelp, STAKES_CHECK, stakesRuleset } from "./stakes-checks.js";

type CanonReducer = {
  parse: (input: unknown) => CanonEvent;
  initialize: (event: RunStarted) => Projection;
  apply: (state: Projection, event: Exclude<CanonEvent, RunStarted>, ruleset?: Ruleset) => void;
  rulesets: ReadonlyMap<string, Ruleset>;
};

const rulesets = new Map([["astarion-d20@0.3.0", d20Ruleset]]);
export const reducerRegistry: ReadonlyMap<number, CanonReducer> = new Map<number, CanonReducer>([
  [1, {
    parse: (input) => eventSchemaV1.parse(input),
    initialize: initialStateV1,
    apply: applyEventV1,
    rulesets,
  }],
  [2, {
    parse: (input) => eventSchemaV2.parse(input),
    initialize: (event) => {
      if (event.payload.runtimeVersion !== 2) throw new Error("Expected a runtime 2 run header");
      return initialStateV2({ ...event, payload: event.payload });
    },
    apply: (state, event, ruleset) => {
      switch (event.type) {
        case "scene_entered":
        case "scene_exited":
        case "feature_transitioned":
        case "clue_revealed":
        case "npc_disposition_changed":
        case "npc_utterance":
        case "clock_advanced":
          return applySceneEvent(state, event);
        case "check_help_declared":
          return declareCheckHelp(state, event);
        case "roll_requested":
          return applyEventV1(state, event, event.payload.pending.action === STAKES_CHECK
            ? stakesRuleset(state, event.payload.pending, event) : ruleset);
        case "rule_resolved":
          if (event.payload.action !== STAKES_CHECK) return applyEventV1(state, event, ruleset);
          applyEventV1(state, event, stakesRuleset(state, event.payload, event));
          return applyStakesOutcome(state, event);
        case "roll_answered":
        case "roll_cancelled":
          authorizeStakesRoll(state, event);
          return applyEventV1(state, event, ruleset);
        case "scene_set":
          throw new Error("Adventure kits require authored scene entry and exit");
        default:
          return applyEventV1(state, event, ruleset);
      }
    },
    rulesets,
  }],
]);

const runHeaderSchema = z.object({
  type: z.literal("run_started"),
  payload: z.object({ runtimeVersion: z.int().positive().optional() }),
});

export function reducerFor(header: unknown): CanonReducer {
  const run = runHeaderSchema.safeParse(header);
  if (!run.success) throw new Error("Canon must start with an unrolled run_started event at sequence 1");
  const version = run.data.payload.runtimeVersion ?? 1;
  const reducer = reducerRegistry.get(version);
  if (!reducer) throw new Error(`Unsupported engine runtime version: ${version}`);
  return reducer;
}

export function replay(log: readonly unknown[], ruleset?: Ruleset | "pinned"): Projection {
  const reducer = reducerFor(log[0]);
  const first = reducer.parse(log[0]);
  if (first.type !== "run_started" || first.seq !== 1 || first.rng.length !== 0) {
    throw new Error("Canon must start with an unrolled run_started event at sequence 1");
  }
  verifyPackagePin(first.payload);
  const state = reducer.initialize(first);
  const { id, version } = first.payload.ruleset;
  const verifier = ruleset === "pinned" ? reducer.rulesets.get(`${id}@${version}`) : ruleset;
  for (let i = 1; i < log.length; i++) {
    const event = reducer.parse(log[i]);
    if (event.type === "run_started" || event.seq !== state.seq + 1) {
      throw new Error(`Unexpected event or sequence: ${event.type} at ${event.seq}`);
    }
    reducer.apply(state, event, verifier);
  }
  if (state.nextSlotIndex !== state.run.slots.length) {
    throw new Error("Canon log is missing procedural locations");
  }
  return state;
}
