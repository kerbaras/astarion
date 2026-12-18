import type { Projection } from "@astarion/engine";
import type { NpcLoot } from "@astarion/package-schema";
import { declarationContains, declarationWords } from "./turn-plan.js";

type LootEntry = NpcLoot[number];

export function lootLabel(entry: LootEntry): string {
  if (entry.kind === "coins") return `${entry.amount} ${entry.amount === 1 ? "moneda" : "monedas"}`;
  return entry.quantity > 1 ? `${entry.name} × ${entry.quantity}` : entry.name;
}

const bare = (text: string) => declarationWords(text).replace(/^(?:el|la|los|las|un|una|unos|unas) /u, "");

/** Whether the item a player named ("la llave", "la llave de la compuerta") is one of the body's authored loot entries. */
export function lootNamed(loot: readonly LootEntry[], itemSpan: string): boolean {
  const named = bare(itemSpan);
  return loot.some((entry) => entry.kind === "coins"
    ? declarationContains(itemSpan, "moneda") || declarationContains(itemSpan, "monedas")
    : declarationContains(itemSpan, entry.name) || Boolean(named) && `${bare(entry.name)} `.startsWith(`${named} `));
}

/** Display names for the kit items NPCs carry, by item id. */
export function lootItemNames(npcs: Iterable<{ loot?: NpcLoot }>): Map<string, string> {
  return new Map([...npcs].flatMap(({ loot }) => (loot ?? []).flatMap((entry) =>
    entry.kind === "item" ? [[entry.id, entry.name] as const] : [])));
}

/** The kit items a hero carries beyond the ruleset sheet, as "name × quantity" lines. */
export function heldItems(state: Projection, playerId: string): string[] {
  const names = lootItemNames(state.sceneWorld?.npcs.values() ?? []);
  return [...state.party.get(playerId)?.inventory ?? []].flatMap(([id, quantity]) =>
    id === "coins" || quantity <= 0 ? [] : [`${names.get(id) ?? id.replaceAll("_", " ")} × ${quantity}`]);
}
