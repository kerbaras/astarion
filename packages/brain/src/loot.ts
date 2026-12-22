import type { Projection } from "@astarion/engine";
import type { NpcLoot, NpcWares } from "@astarion/package-schema";
import { declarationContains, declarationWords } from "./turn-plan.js";

type LootEntry = NpcLoot[number];

export function lootLabel(entry: LootEntry): string {
  if (entry.kind === "coins") return `${entry.amount} ${entry.amount === 1 ? "moneda" : "monedas"}`;
  return entry.quantity > 1 ? `${entry.name} × ${entry.quantity}` : entry.name;
}

const bare = (text: string) => declarationWords(text).replace(/^(?:el|la|los|las|un|una|unos|unas) /u, "");

/**
 * Whether the item a player named ("la llave", "la llave de hierro") is one of the body's authored loot entries: the
 * named words appear in the authored name and the first of them before any complement ("de", "hacia", "para", ...), so "la espada" is not
 * "Funda de espada".
 */
export function lootNamed(loot: readonly LootEntry[], itemSpan: string): boolean {
  const named = bare(itemSpan);
  return loot.some((entry) => {
    if (entry.kind === "coins") return declarationContains(itemSpan, "moneda") || declarationContains(itemSpan, "monedas");
    if (declarationContains(itemSpan, entry.name)) return true;
    const name = bare(entry.name);
    const head = name.split(/ (?:de|del|hacia|para|con|sin|en|a|al) /u)[0];
    return Boolean(named) && ` ${name} `.includes(` ${named} `) && ` ${head} `.includes(` ${named.split(" ")[0]} `);
  });
}

/** Display names for the kit items NPCs carry, by item id. */
export function lootItemNames(npcs: Iterable<{ loot?: NpcLoot; wares?: NpcWares }>): Map<string, string> {
  return new Map([...npcs].flatMap(({ loot, wares }) => [
    ...(loot ?? []).flatMap((entry) => entry.kind === "item" ? [[entry.id, entry.name] as const] : []),
    ...(wares ?? []).map(({ id, name }) => [id, name] as const),
  ]));
}

/** The kit items a hero carries beyond the ruleset sheet, as "name × quantity" lines. */
/** The story objects a hero holds besides money: wares bought, objects stolen or taken from a body. */
export function storyItems(state: Projection, playerId: string): { id: string; name: string; quantity: number }[] {
  const names = lootItemNames(state.sceneWorld?.npcs.values() ?? []);
  return [...state.party.get(playerId)?.inventory ?? []].flatMap(([id, quantity]) =>
    id === "coins" || quantity <= 0 ? [] : [{ id, name: names.get(id) ?? id.replaceAll("_", " "), quantity }]);
}

export function heldItems(state: Projection, playerId: string): string[] {
  return storyItems(state, playerId).map(({ name, quantity }) => `${name} × ${quantity}`);
}
