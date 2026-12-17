import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";

export function loadExternalKit(path: string, option: string): CampaignPackageV2 {
  if (!isAbsolute(path)) throw new Error(`${option} requires an absolute kit path.`);
  try {
    const kit = parseAdventurePackage(JSON.parse(readFileSync(path, "utf8")));
    if (kit.schemaVersion !== 2) throw new Error("Expected schemaVersion 2.");
    if (kit.ruleset.id !== d20Ruleset.id || kit.ruleset.version !== d20Ruleset.version) {
      throw new Error(`Expected ruleset ${d20Ruleset.id} version ${d20Ruleset.version}.`);
    }
    return kit;
  } catch (error) {
    throw new Error(`Could not load adventure kit from ${option} (${path}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error });
  }
}
