import { createChromaContextSystem } from "@astarion/dm-agent/chroma-context";
import { createDefaultContextSystem, createGmStorytellerContextSystem } from "@astarion/dm-agent/context";
import type { DmContextSystemFactory } from "@astarion/dm-agent/context";

const arms = new Map<string, DmContextSystemFactory>([
  ["main", createDefaultContextSystem],
  ["gm-storyteller", createGmStorytellerContextSystem],
  ["chroma", createChromaContextSystem({ strict: true })],
]);

export function resolveEvalArm(name: string): DmContextSystemFactory {
  const factory = arms.get(name);
  if (!factory) throw new Error(`Unknown quality eval arm "${name}". Available arms: ${[...arms.keys()].join(", ")}.`);
  return factory;
}
