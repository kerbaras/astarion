import type { Ruleset } from "./ruleset.js";
import { d10Ruleset } from "./rulesets/d10/index.js";
import { d20Ruleset } from "./rulesets/d20/index.js";
import { bladesRuleset } from "./rulesets/blades/index.js";
import { dnd5eRuleset } from "./rulesets/dnd5e/index.js";

const key = ({ id, version }: Pick<Ruleset, "id" | "version">) => `${id}@${version}`;

export const systemRegistry: ReadonlyMap<string, Ruleset> = new Map<string, Ruleset>(
  [d20Ruleset, dnd5eRuleset, d10Ruleset, bladesRuleset].map((ruleset) => [key(ruleset), ruleset]),
);

export function rulesetFor(ref: Pick<Ruleset, "id" | "version">, supplied?: Ruleset | "pinned"): Ruleset | undefined {
  const registered = systemRegistry.get(key(ref));
  if (!registered && [...systemRegistry.values()].some(({ id, system }) => id === ref.id && system)) {
    throw new Error(`Unsupported ruleset: ${key(ref)}`);
  }
  if (supplied && supplied !== "pinned") {
    if ((registered?.system || supplied.system) && key(ref) !== key(supplied)) {
      throw new Error("No matching ruleset is configured");
    }
    if (registered?.system) return registered;
    return supplied;
  }
  return registered;
}
