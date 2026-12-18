import { createHash } from "node:crypto";
import { parseAdventurePackage, rulesetRefSchema } from "@astarion/package-schema";
import type { CanonEvent, RunStarted } from "./events.js";

export const LEGACY_RUNTIME_VERSION = 1;
export const SCENE_RUNTIME_VERSION = 2;
export const CURRENT_RUNTIME_VERSION = 3;

export function hashCampaignPackage(campaign: unknown): string {
  const canonical = JSON.stringify(campaign, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function verifyPackagePin(run: RunStarted["payload"]) {
  if (run.packageHash === undefined) return;
  if (hashCampaignPackage(run.campaignPackage) !== run.packageHash) {
    throw new Error("Campaign package hash mismatch");
  }
  const campaign = run.campaignPackage;
  const ref = rulesetRefSchema.parse(campaign && typeof campaign === "object" && "ruleset" in campaign ? campaign.ruleset : undefined);
  if (ref.id !== run.ruleset.id || ref.version !== run.ruleset.version) throw new Error("Campaign package ruleset pin mismatch");
}

export function resolvePinnedCampaign(header: CanonEvent | undefined) {
  if (header?.type !== "run_started" || header.payload.packageHash === undefined) return;
  verifyPackagePin(header.payload);
  return parseAdventurePackage(header.payload.campaignPackage);
}
