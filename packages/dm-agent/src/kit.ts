import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { rulesetFor } from "@astarion/engine";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";

export function loadExternalKit(path: string, option: string): CampaignPackageV2 {
  if (!isAbsolute(path)) throw new Error(`${option} requires an absolute kit path.`);
  try {
    const kit = parseAdventurePackage(JSON.parse(readFileSync(path, "utf8")));
    if (kit.schemaVersion !== 2) throw new Error("Expected schemaVersion 2.");
    if (!rulesetFor(kit.ruleset)) throw new Error(`Unsupported ruleset: ${kit.ruleset.id}@${kit.ruleset.version}.`);
    return kit;
  } catch (error) {
    throw new Error(`Could not load adventure kit from ${option} (${path}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error });
  }
}
