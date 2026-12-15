import { parseCampaignPackage } from "@astarion/package-schema";
import { commandSchema, eventSchema } from "./events.js";
import type { CanonEvent, Command, EventContext, RunStarted } from "./events.js";
import { applyEvent, createLocation, drawTable, replay } from "./projections.js";
import { draw } from "./rng.js";
import type { Draw } from "./rng.js";
import type { Ruleset } from "./ruleset.js";

export type { CanonEvent, Command, EventContext } from "./events.js";
export type { Projection } from "./projections.js";
export type { Ruleset } from "./ruleset.js";
export { replay } from "./projections.js";

export function startRun(campaignInput: unknown, seed: number, context: EventContext): CanonEvent[] {
  const campaign = parseCampaignPackage(campaignInput);
  const run: RunStarted = {
    ...context, seq: 1, rng: [],
    type: "run_started",
    payload: {
      eventVersion: 1, rngAlgorithm: "splitmix64-indexed-v1", seed, campaignId: campaign.id, ruleset: campaign.ruleset,
      locations: campaign.world.locations, slots: campaign.world.slots, travel: campaign.world.travel,
      tables: campaign.tables, npcs: campaign.npcs, factions: campaign.factions, consequences: campaign.consequences,
    },
  };
  const events: CanonEvent[] = [eventSchema.parse(run)];
  for (const [index, slot] of run.payload.slots.entries()) {
    const { rng, location } = createLocation(run.payload, slot, index);
    events.push(eventSchema.parse({
      ...context, seq: index + 2, type: "location_instantiated", payload: location, rng: [rng],
    }));
  }
  return events;
}

export function propose(
  log: readonly unknown[], input: Command, context: EventContext, ruleset?: Ruleset,
): CanonEvent {
  const state = replay(log, ruleset);
  const command = commandSchema.parse(input);
  const { type, ...payload } = command;
  const envelope = { ...context, seq: state.seq + 1, rng: [] };
  const candidate = (() => {
    switch (type) {
      case "move_party": return { ...envelope, type: "party_moved", payload };
      case "kill_npc": return { ...envelope, type: "npc_killed", payload };
      case "set_sheet": return { ...envelope, type: "sheet_set", payload };
      case "set_inventory": return { ...envelope, type: "inventory_set", payload };
      case "grant_xp": return { ...envelope, type: "xp_granted", payload };
      case "set_quest": return { ...envelope, type: "quest_set", payload };
      case "set_scene": return { ...envelope, type: "scene_set", payload };
      case "set_initiative": return { ...envelope, type: "initiative_set", payload };
      case "declare_fact": return { ...envelope, type: "fact_declared", payload };
      case "resolve_rule": {
        if (!ruleset || ruleset.id !== state.run.ruleset.id || ruleset.version !== state.run.ruleset.version) {
          throw new Error("No matching ruleset is configured");
        }
        const rng: Draw[] = [];
        const outcome = ruleset.resolve({ action: command.action, args: command.args }, (bound) => {
          const result = draw(state.run.seed, state.nextDrawIndex + rng.length, bound);
          rng.push(result);
          return result.value;
        });
        return { ...envelope, type: "rule_resolved", payload: { ...payload, outcome }, rng };
      }
      case "roll_dice": {
        const { count, sides } = command;
        const rng = Array.from({ length: count }, (_, i) => draw(state.run.seed, state.nextDrawIndex + i, sides));
        return { ...envelope, type: "dice_rolled", payload, rng };
      }
      case "roll_table": {
        const { tableId } = command;
        const { rng, entryIndex } = drawTable(state.run, tableId, state.nextDrawIndex);
        return { ...envelope, type: "table_rolled", payload: { tableId, entryIndex }, rng: [rng] };
      }
    }
  })();
  const event = eventSchema.parse(candidate);
  if (event.type === "run_started") throw new Error("A command cannot start a run");
  applyEvent(state, event, ruleset);
  return event;
}
