import { CONSUMABLES, CONSUMABLE_IDS, DIFFICULTIES, JOB_SKILLS, WEAPONS } from "./constants.js";
import { SKILL_EFFECTS } from "./combat.js";
import type { SkillEffect } from "./combat.js";
import type { ConsumableId, DiceSpec } from "./constants.js";
import type { Combatant, Improvisation, Preset, PresetEffect } from "./schemas.js";

const dice = ({ count, sides }: DiceSpec) => `${count}d${sides}`;

function skillPreset(id: string, effect: SkillEffect): Preset {
  const { name, mpCost } = JOB_SKILLS[id];
  const base = { id, name, kind: "skill" as const, cost: [{ stat: "mp" as const, amount: mpCost }] };
  const condition = (value: Extract<PresetEffect, { op: "set"; stat: "condition" }>["value"], when: "hit" | "always") =>
    ({ when, to: "target", stat: "condition", op: "set", value }) as const;
  switch (effect.type) {
    case "weapon_attack":
    case "magic_attack": {
      const damage = effect.type === "weapon_attack"
        ? ["@weapon", ...(effect.bonusDice ? [dice(effect.bonusDice)] : []), "@stat"].join(" + ")
        : `${dice(effect.dice)} + @stat`;
      const range = effect.type === "weapon_attack" ? effect.maxRangeOverride ?? "weapon" : effect.maxRange;
      return {
        ...base,
        range,
        target: "enemy",
        ...(effect.type === "weapon_attack" && effect.requireShadowCondition
          ? { requires: { flag: "unseen_or_flanked" as const } } : {}),
        roll: {
          kind: "attack",
          stat: effect.type === "weapon_attack" ? "weapon" : "INT",
          ...(effect.advantage ? { advantage: true } : {}),
        },
        effects: [
          { when: "hit", to: "target", stat: "hp", op: "sub", value: damage },
          ...(effect.conditionOnHit ? [condition(effect.conditionOnHit, "hit")] : []),
        ],
      };
    }
    case "heal_ally":
    case "heal_self": {
      const to = effect.type === "heal_ally" ? "target" as const : "self" as const;
      const cleared = effect.clearConditions ? "all" : effect.type === "heal_self" && effect.clearDerribado ? "derribado" : null;
      return {
        ...base,
        range: effect.type === "heal_ally" ? effect.maxRange : "self",
        target: effect.type === "heal_ally" ? "ally" : "self",
        effects: [
          { when: "always", to, stat: "hp", op: "add", value: `${dice(effect.dice)} + @${effect.stat}` },
          ...(cleared ? [{ when: "always", to, stat: "condition", op: "sub", value: cleared } as const] : []),
        ],
      };
    }
    case "inflict_condition":
      return { ...base, range: effect.maxRange, target: "enemy", effects: [condition(effect.condition, "always")] };
  }
}

const POTIONS: Preset[] = CONSUMABLE_IDS.map((id) => {
  const spec = CONSUMABLES[id];
  return {
    id,
    name: spec.name,
    kind: "item",
    cost: [{ stat: `item:${id}`, amount: 1 }],
    range: "lejos",
    target: "ally",
    effects: [{ when: "always", to: "target", stat: spec.resource, op: "add", value: `${dice(spec.dice)} + ${spec.bonus}` }],
  };
});

const REANIMAR: Preset = {
  id: "reanimar",
  name: "Reanimar",
  kind: "action",
  range: "lejos",
  target: "ally",
  requires: { target: "downed" },
  roll: { kind: "check", stat: "INT", skill: "medicina", difficulty: "media" },
  effects: [{ when: "success", to: "target", stat: "hp", op: "set", value: 1 }],
};

const ATACAR: Preset = {
  id: "atacar",
  name: "Atacar",
  kind: "weapon",
  range: "weapon",
  target: "enemy",
  roll: { kind: "attack", stat: "weapon" },
  effects: [{ when: "hit", to: "target", stat: "hp", op: "sub", value: "@weapon + @stat" }],
};

const POTION_BY_ID = new Map(POTIONS.map((preset) => [preset.id, preset]));

/** Returns the actor-independent definition of a built-in preset by ID, if it exists. */
export function builtinPreset(id: string): Preset | undefined {
  if (id === ATACAR.id) return ATACAR;
  if (id === REANIMAR.id) return REANIMAR;
  const potion = POTION_BY_ID.get(id);
  if (potion) return potion;
  if (Object.hasOwn(SKILL_EFFECTS, id)) return skillPreset(id, SKILL_EFFECTS[id]);
  return undefined;
}

/** The presets an actor can use without any campaign data: its weapon, known job skills, potions and Reanimar. */
export function builtinPresets(actor: Combatant): Preset[] {
  const strike = (name: string): Preset => ({
    ...ATACAR,
    name,
    range: actor.actorKind === "character" ? "weapon" : actor.sheet.attackRange ?? "cuerpo_a_cuerpo",
  });
  if (actor.actorKind === "monster") return [strike("Golpe")];
  const skills = actor.sheet.jobSkills.flatMap((id) => SKILL_EFFECTS[id] ? [skillPreset(id, SKILL_EFFECTS[id])] : []);
  return [strike(`Atacar con ${WEAPONS[actor.sheet.weapon].name.toLowerCase()}`), ...skills, ...POTIONS, REANIMAR];
}

export const BUILTIN_PRESET_IDS: ReadonlySet<string> = new Set([
  "atacar", ...Object.keys(SKILL_EFFECTS), ...CONSUMABLE_IDS, REANIMAR.id,
]);

const DAMAGE = { leve: "1d4", media: "@weapon + @stat", grave: "@weapon + 1d6 + @stat" } as const;
const HEALING = { leve: "1d4", media: "1d6 + @stat", grave: "2d6 + @stat" } as const;
const FAILURE_HARM = { leve: "1d4", media: "1d6", grave: "2d6" } as const;
const GRAVE_MP = 2;
export const improvisationRevision = 7;
export const registeredPresetRevision = 5;

const actionWords = (text: string) => text.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function mentions(words: string, label: string) {
  return ` ${words} `.includes(` ${actionWords(label)} `);
}

const resourceVerb = "(?:usar|uso|gastar|gasto|lanzar|lanzo|beber|bebo|tomar|tomo|conjurar|conjuro|use|using|spend|spending|cast|casting|drink|drinking)";
const savedResource = new RegExp(
  `\\b(?:sin|without|no ${resourceVerb}|(?:don t|do not) ${resourceVerb}|guardar|guardo|ahorrar|ahorro|save)`
  + `(?: ${resourceVerb})?(?: (?:el|la|un|una|mi|tu|su|habilidad|the|a|my|your|health|mana))* $`, "u",
);

function affirmativeMention(words: string, label: string) {
  const padded = ` ${words} `;
  const needle = ` ${actionWords(label)} `;
  for (let at = padded.indexOf(needle); at !== -1; at = padded.indexOf(needle, at + 1)) {
    if (!savedResource.test(padded.slice(0, at + 1))) return true;
  }
  return false;
}

export function improvisationReferences(text: string, { genericPotion = true, revision = improvisationRevision } = {}): { items: ConsumableId[]; skills: string[] } {
  const words = actionWords(text);
  const clauses = revision < 3 ? [words] : text.split(/[,.;:!?\n]/u).map(actionWords);
  const has = (label: string) => clauses.some((clause) =>
    revision < 3 ? mentions(clause, label) : affirmativeMention(clause, label));
  const items = CONSUMABLE_IDS.filter((id) => {
    const { name, resource } = CONSUMABLES[id];
    const english = resource === "hp" ? "health" : "mana";
    return [id, name, `${english} potion`, `potion ${english}`].some(has);
  });
  if (genericPotion && !items.length && (has("poción") || has("potion"))) items.push("pocion_vida");
  const skills = Object.values(JOB_SKILLS).filter(({ id, name }) => {
    if (id === "curar") return !items.length && (words === id || (has(id)
      && /\b(?:uso|usar|lanzo|lanzar|conjuro|conjurar|habilidad) (?:la |de )?curar\b/u.test(words)));
    return has(id) || has(name);
  }).map(({ id }) => id);
  return { items, skills };
}

const spendVerb = /^(?:(?:intento|quiero|voy a) )?(?:verter|vierto|vaci(?:ar|o)|derram(?:ar|o)|tir(?:ar|o)|arroj(?:ar|o)|desech(?:ar|o)|descart(?:ar|o)|destru(?:ir|yo)|romp(?:er|o)|aplast(?:ar|o)|quem(?:ar|o)|gast(?:ar|o)|consum(?:ir|o)|beb(?:er|o)|tom(?:ar|o)|us(?:ar|o)|pour(?: out)?|discard|destroy|break|drink|spend|use) /u;
const potionObject = /^(?:(?:el|la|un|una|mi|the|a|my) )*(?:(?:frasco|contenido) de (?:(?:la|una|mi) )*)?(pocion(?: (?:de )?(?:vida|mana))?|(?:health|mana) potion|potion(?: (?:health|mana))?)\b/u;

function revision5Spending(text: string, genericItem: ConsumableId | false): ConsumableId[] {
  return [...new Set(text.split(/[,.;:!?\n]/u).flatMap((clause) => actionWords(clause).split(/ (?:y|and) /u))
    .flatMap((clause) => {
      const verb = clause.match(spendVerb)?.[0];
      const item = verb && clause.slice(verb.length).match(potionObject)?.[1];
      if (!item) return [];
      const { items } = improvisationReferences(item, { genericPotion: false });
      return !items.length && genericItem ? [genericItem] : items;
    }))];
}

function improvisationCosts(input: Improvisation, actor: Combatant | undefined, revision: number) {
  const explicitItems = [
    ...(revision >= 6 ? input.consumedItemIds ?? [] : input.itemId ? [input.itemId] : []),
    ...(input.requiredItems ?? []),
  ];
  const specificItems = [input.name, input.id].flatMap((text) => improvisationReferences(text, { genericPotion: false, revision }).items);
  const options = { genericPotion: revision === 1 || !(explicitItems.length || specificItems.length), revision };
  const name = improvisationReferences(input.name, options);
  const id = improvisationReferences(input.id, options);
  const skills = [...new Set([...name.skills, ...id.skills, ...(input.requiredSkills ?? [])])];
  const items = [...new Set([...name.items, ...id.items, ...explicitItems])];
  const conditions = input.effects.filter((effect) => effect.kind === "condition");
  const damage = input.effects.some((effect) => effect.kind === "damage");
  const control = conditions.some(({ condition }) => condition === "aturdido");
  const costlyControl = control || (damage && conditions.length > 0);
  const mp = Math.max(costlyControl && actor?.actorKind !== "monster" ? GRAVE_MP : 0,
    ...skills.map((skill) => JOB_SKILLS[skill].mpCost));
  return { skills, items, mp };
}

/**
 * Turns an improvised action into a preset from fixed tables, so the model picks
 * tiers and the engine picks numbers. Damage and conditions only land on a
 * successful roll, and at most one effect deals damage. A failed check can cost
 * the actor harm or a condition, so a failure changes the fiction. A hard check can replace
 * the flat grave-tier surcharge, but not a consumable or class-skill cost.
 */
export function priceImprovisation(input: Improvisation, actor?: Combatant, revision = improvisationRevision): Preset {
  const { roll } = input;
  if (input.target === "self" && roll?.kind === "attack") throw new Error("An improvised attack needs another target");
  const onSuccess = roll?.kind === "attack" ? "hit" as const : "success" as const;
  const damaging = input.effects.filter(({ kind }) => kind === "damage").length;
  if (damaging > 1) throw new Error("An improvised action deals damage at most once");
  const hardCheck = roll?.kind === "check" && DIFFICULTIES[roll.difficulty] >= DIFFICULTIES.dificil;
  const dependencies = revision === 0 ? { skills: [], items: [], mp: 0 } : improvisationCosts(input, actor, revision);
  let mp = dependencies.mp;
  const effects = input.effects.map((effect): PresetEffect => {
    if (effect.kind === "healing") {
      if (effect.to === "target" && input.target !== "ally" && input.target !== "self") {
        throw new Error("Healing can only target an ally");
      }
      if (effect.tier === "grave" && !hardCheck) mp = Math.max(mp, GRAVE_MP);
      const value = roll ? HEALING[effect.tier] : HEALING[effect.tier].replace(" + @stat", "");
      return { when: roll ? onSuccess : "always", to: effect.to, stat: "hp", op: "add", value };
    }
    if (!roll) throw new Error(`Improvised ${effect.kind} needs a roll`);
    if (input.target === "self") throw new Error(`Improvised ${effect.kind} needs another target`);
    if (effect.kind === "condition") return { when: onSuccess, to: "target", stat: "condition", op: "set", value: effect.condition };
    if (effect.tier === "grave" && !hardCheck) mp = Math.max(mp, GRAVE_MP);
    return { when: onSuccess, to: "target", stat: "hp", op: "sub", value: DAMAGE[effect.tier] };
  });
  const { onFailure } = input;
  if (onFailure && revision < 7) throw new Error("Improvised failure costs need revision 7");
  if (onFailure && roll?.kind !== "check") throw new Error("An improvised failure cost needs a check");
  const failureEffects: PresetEffect[] = [
    ...(onFailure?.harm ? [{ when: "failure", to: "self", stat: "hp", op: "sub", value: FAILURE_HARM[onFailure.harm] } as const] : []),
    ...(onFailure?.condition ? [{ when: "failure", to: "self", stat: "condition", op: "set", value: onFailure.condition } as const] : []),
  ];
  let spentItems = dependencies.items;
  if (revision >= 6) {
    spentItems = input.consumedItemIds ?? [];
  } else if (revision >= 4 && !effects.length) {
    const genericItem = dependencies.items.length === 1 && dependencies.items[0];
    const inferred = revision === 5 ? [input.name, input.id].flatMap((text) => revision5Spending(text, genericItem)) : [];
    spentItems = dependencies.items.filter((id) => id === input.itemId || inferred.includes(id));
  }
  if ((revision >= 6 || (revision >= 4 && !effects.length)) && actor) {
    for (const item of dependencies.items) {
      if (actor.actorKind !== "character" || !actor.sheet.inventory.consumables[item]) {
        throw new Error(`Character '${actor.sheet.id}' has no '${item}' left`);
      }
    }
  }
  const cost: NonNullable<Preset["cost"]> = [
    ...(mp ? [{ stat: "mp" as const, amount: mp }] : []),
    ...spentItems.map((id) => ({ stat: `item:${id}` as const, amount: 1 })),
  ];
  return {
    id: input.id,
    name: input.name,
    kind: "action",
    ...(cost.length ? { cost } : {}),
    ...(dependencies.skills.length ? { requires: { jobSkills: dependencies.skills } } : {}),
    range: input.target === "self" ? "self" : roll?.kind === "attack" ? input.range ?? "weapon" : input.range ?? "cerca",
    target: input.target,
    ...(roll ? { roll } : {}),
    effects: [...effects, ...failureEffects],
  };
}
