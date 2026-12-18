import { createDefaultContextSystem, createGameMasterContextSystem, createGmStorytellerContextSystem, withCartographer, withRulekeeper } from "@astarion/dm-agent/context";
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

export function resolveEvalArm(name: string): DmContextSystemFactory {
  const factory = arms.get(name);
  if (!factory) throw new Error(`Unknown quality eval arm "${name}". Available arms: ${[...arms.keys()].join(", ")}.`);
  return factory;
}
