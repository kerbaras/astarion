import { createDefaultContextSystem, createGmStorytellerContextSystem, createStoryToolsContextSystem } from "@astarion/dm-agent/context";
import type { DmContextSystemFactory } from "@astarion/dm-agent/context";

const arms = new Map<string, DmContextSystemFactory>([
  ["main", createDefaultContextSystem],
  ["gm-storyteller", createGmStorytellerContextSystem],
  ["story-tools", createStoryToolsContextSystem],
]);

export function resolveEvalArm(name: string): DmContextSystemFactory {
  const factory = arms.get(name);
  if (!factory) throw new Error(`Unknown quality eval arm "${name}". Available arms: ${[...arms.keys()].join(", ")}.`);
  return factory;
}
