import { createDefaultContextSystem, createGameMasterContextSystem, createGmStorytellerContextSystem, createLongQdrantGameMasterContextSystem, withCartographer, withRulekeeper } from "@astarion/dm-agent/context";
import type { DmContextSystemFactory } from "@astarion/dm-agent/context";

const arms = new Map<string, DmContextSystemFactory>([
  ["main", createDefaultContextSystem],
  ["game-master", createGameMasterContextSystem],
  ["gm-storyteller", createGmStorytellerContextSystem],
  ["gm-rulekeeper", withRulekeeper(createDefaultContextSystem)],
  ["gm-storyteller-rulekeeper", withRulekeeper(createGmStorytellerContextSystem)],
  ["gm-cartographer", withCartographer(createDefaultContextSystem)],
  ["gm-storyteller-rulekeeper-cartographer", withCartographer(withRulekeeper(createGmStorytellerContextSystem))],
]);

type EvalArmOptions = Omit<Parameters<typeof createLongQdrantGameMasterContextSystem>[0], "url">;

export function resolveEvalArm(name: string, options: EvalArmOptions = {}): DmContextSystemFactory {
  if (name === "gm-long-qdrant") {
    return createLongQdrantGameMasterContextSystem({ ...options, url: process.env.ASTARION_QDRANT_URL });
  }
  const factory = arms.get(name);
  if (!factory) throw new Error(`Unknown quality eval arm "${name}". Available arms: ${[...arms.keys(), "gm-long-qdrant"].join(", ")}.`);
  return factory;
}
