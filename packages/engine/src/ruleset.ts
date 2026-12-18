import type { CampaignPackage } from "@astarion/package-schema";
import type { z } from "zod";
import { pinnedCheckOptions } from "./check-options.js";
import type { CheckOptions } from "./check-options.js";
import type { Dice } from "./dice.js";
import type { CanonEvent } from "./events.js";
import type { Projection } from "./projections.js";
import type { Combat } from "./turns.js";

export type JsonValue = z.infer<ReturnType<typeof z.json>>;
type RulesetRef = CampaignPackage["ruleset"];

export type SystemContext = {
  readonly sessionId: string;
  readonly state: JsonValue;
  readonly checks: CheckOptions;
  readonly combat?: Readonly<Combat>;
};

type SystemEvent = Extract<CanonEvent, { type:
  "rule_resolved" | "combat_started" | "turn_started" | "combat_ended" | "combatant_joined" | "combatant_left"
}>;

export interface Ruleset<Proposal extends JsonValue = JsonValue, Outcome extends JsonValue = JsonValue>
  extends Readonly<RulesetRef> {
  revisionFor?(action: string): number | undefined;
  resolve(proposal: Proposal, dice: Dice, recordedRevision?: number, context?: SystemContext): Outcome;
  readonly system?: {
    readonly defaultChecks: CheckOptions;
    spellCast?(event: Extract<SystemEvent, { type: "rule_resolved" }>): { casterId: string; level: number } | undefined;
    reduce(event: SystemEvent, context: SystemContext): JsonValue;
  };
}

export function systemContext(state: Projection, sessionId: string, defaultChecks: CheckOptions): SystemContext {
  return {
    sessionId,
    state: state.systemState ?? null,
    checks: pinnedCheckOptions(state.run, defaultChecks),
    combat: state.sessions.get(sessionId)?.combat,
  };
}
