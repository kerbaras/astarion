import type { CampaignPackage } from "@astarion/package-schema";
import type { z } from "zod";
import { pinnedCheckOptions } from "./check-options.js";
import type { CheckOptions } from "./check-options.js";
import type { Dice } from "./dice.js";
import type { CanonEvent } from "./events.js";
import type { Projection } from "./projections.js";
import type { Combat } from "./turns.js";

export type JsonValue = z.infer<ReturnType<typeof z.json>>;
export type SystemSheet = {
  id: string; name: string; kind: "character" | "monster"; job: string; level: number;
  hp: number; maxHp: number; defense: number; defenseLabel: string; inspiration: number; dead: boolean;
  showVitals?: false;
  /** `label` and `detail` are what players read; `id` is the engine's name for the rating, when it has one. */
  attributes: { id?: string; label: string; value: number; detail?: string }[];
  facts: { label: string; value: string }[];
  resources: { label: string; remaining: number; max: number }[];
  conditions: string[];
  actions: string[];
};
export type SystemTable = {
  label: string;
  instructions: string;
  actions: Readonly<Record<string, z.ZodType>>;
  offensiveActions?: readonly string[];
  die?: 4 | 6 | 8 | 10 | 12 | 20 | 100;
  rules?: readonly { id: string; kind: "rule" | "spell" | "item" | "creature" | "check"; title: string; text: string; source: string; data?: object; aliases?: readonly string[] }[];
  sheets(state: Projection): SystemSheet[];
  starter(id: string, name: string, role: string): Record<string, JsonValue>;
  starterAction?: string;
  describeOutcome?(action: string, outcome: JsonValue, actorName: string): string | undefined;
  actionSucceeded?(action: string, outcome: JsonValue): boolean | undefined;
  /** The table's name for a roll the ruleset requested under an engine label, such as a Blades action id. */
  rollLabel?(label: string): string | undefined;
  /** The table's name for a resolved system roll, from its action and arguments: "Percepción", "Espada larga". */
  rollName?(action: string, args: Record<string, JsonValue>): string | undefined;
  describeRoll?(action: string, outcome: JsonValue): { label: string; faces: number[]; kept: number; result: string } | undefined;
  creature?(id: string, name: string, catalogId: string): Record<string, JsonValue> | undefined;
  /** Catalog creatures the Game Master may spawn, each with the lowest place danger tier it may appear at. */
  bestiary?: readonly { id: string; name: string; tier: number }[];
  prepare?(state: Projection, actorId: string, action: string, args: Record<string, JsonValue>): Record<string, JsonValue>;
  turn?(state: JsonValue, sessionId: string): { spentAction: boolean; pendingAction?: string; initiative: { id: string; initiative: number }[] } | undefined;
  enemyAction?(actor: SystemSheet, target: SystemSheet): { action: string; args: Record<string, JsonValue> } | undefined;
};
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
    readonly table?: SystemTable;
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
