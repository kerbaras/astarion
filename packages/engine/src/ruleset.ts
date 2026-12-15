import type { CampaignPackage } from "@astarion/package-schema";
import type { z } from "zod";

type JsonValue = z.infer<ReturnType<typeof z.json>>;
type RulesetRef = CampaignPackage["ruleset"];

export interface Ruleset<Proposal extends JsonValue = JsonValue, Outcome extends JsonValue = JsonValue>
  extends Readonly<RulesetRef> {
  resolve(proposal: Proposal, draw: (bound: number) => number): Outcome;
}
