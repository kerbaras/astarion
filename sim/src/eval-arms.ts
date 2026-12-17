import { createDefaultContextSystem, createGmStorytellerContextSystem, withCartographer, withRulekeeper } from "@astarion/dm-agent/context";
import type { DmContextSystemFactory } from "@astarion/dm-agent/context";
import { createQdrantContextSystem } from "@astarion/dm-agent/qdrant-context";

type EvalArmOptions = Pick<Parameters<typeof createQdrantContextSystem>[0], "apiKey" | "budget" | "onRetrieval">;

const arms = new Map<string, (options: EvalArmOptions) => DmContextSystemFactory>([
  ["main", () => createDefaultContextSystem],
  ["gm-storyteller", () => createGmStorytellerContextSystem],
  ["gm-rulekeeper", () => withRulekeeper(createDefaultContextSystem)],
  ["gm-storyteller-rulekeeper", () => withRulekeeper(createGmStorytellerContextSystem)],
  ["gm-cartographer", () => withCartographer(createDefaultContextSystem)],
  ["gm-storyteller-rulekeeper-cartographer", () => withCartographer(withRulekeeper(createGmStorytellerContextSystem))],
  ["qdrant", (options) => createQdrantContextSystem({ ...options, url: process.env.ASTARION_QDRANT_URL })],
]);

export function resolveEvalArm(name: string, options: EvalArmOptions = {}): DmContextSystemFactory {
  const factory = arms.get(name);
  if (!factory) throw new Error(`Unknown quality eval arm "${name}". Available arms: ${[...arms.keys()].join(", ")}.`);
  return factory(options);
}
