import { z } from "zod";
import { eventSchemaV1 } from "./events.js";
import type { CanonEvent, RunStarted } from "./events.js";
import { verifyPackagePin } from "./package-pin.js";
import { applyEventV1, initialStateV1 } from "./projections.js";
import type { Projection } from "./projections.js";
import type { Ruleset } from "./ruleset.js";
import { d20Ruleset } from "./rulesets/d20/index.js";

type CanonReducer = {
  parse: (input: unknown) => CanonEvent;
  initialize: (event: RunStarted) => Projection;
  apply: (state: Projection, event: Exclude<CanonEvent, RunStarted>, ruleset?: Ruleset) => void;
  rulesets: ReadonlyMap<string, Ruleset>;
};

export const reducerRegistry: ReadonlyMap<number, CanonReducer> = new Map([
  [1, {
    parse: (input) => eventSchemaV1.parse(input),
    initialize: initialStateV1,
    apply: applyEventV1,
    rulesets: new Map([["astarion-d20@0.3.0", d20Ruleset]]),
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
