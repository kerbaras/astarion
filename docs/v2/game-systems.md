# Game systems

A campaign or kit chooses its rules with the existing versioned reference:

```json
{ "ruleset": { "id": "dnd5e", "version": "1.0.0" } }
```

Omitting the field selects Astarion's original custom d20 system, `astarion-d20@0.3.0`.
The first canon event records the reference and the complete package. Change the reference for a new run, not for a save you want to replay.

Try a 5e fight from a checkout:

```sh
pnpm build && node packages/engine/dist/example/dnd5e-encounter.js
```

## Using 5e

The engine accepts `resolve_rule` commands under the pinned ruleset. Create each PC or NPC using `create_character` with a `character` object: six ability scores, level (or an explicit proficiency bonus), AC, maximum HP, and optional skill/save proficiencies, attack profiles, condition and damage affinities, hit dice, spell slots, and other resource pools. The engine stores and updates this sheet in `dnd5eState(projection.systemState).actors`; subsequent commands reference those actors by ID, not by resubmitting their sheets.

- `check` and `saving_throw`: ability or skill, DC, and situational advantage/disadvantage. An ability can override a skill's usual ability. Use `passive: true` for a passive check.
- `roll_initiative`: actors in the order the table wants to break ties. Use the resulting order with `start_combat` and let `next_turn` advance it. `attack` uses a configured attack profile, distance and cover. `damage`, `heal`, `temporary_hp`, `condition` and `exhaustion` apply adjudicated effects.
- `death_save`: mandatory before advancing a turn that starts with a dying combatant. `rest` spends or restores hit dice; it also restores eligible resources. `cast_spell` tracks cantrips, slot expenditure and upcasting; `spend_resource` handles additional pools.
- Set `manual: [actorId]` on a rule to request that actor's physical dice; record `answer_roll` and use `resumeRule` to continue. A critical attack can request its hit and damage dice separately.

By default, a natural 20 is not an automatic success on a 5e ability check, and failures do not earn Inspiration. For a generated kit, pass `{ checks: { natural20Passes: true, inspirationCap: 1 } }` as the run selection to enable those house rules. Spend an earned token with `useInspiration: true` in the rule arguments.

The scripted encounter runs without the Game Master or table UI. The existing kit-authored d20 stakes checks are specific to Astarion d20, not convertible by changing the ruleset reference alone.

### SRD catalogs

`@astarion/engine/rulesets/dnd5e` exports `dnd5eCatalog`, parsed by `dnd5eCatalogSchema` from `@astarion/package-schema`. Its data covers all 12 base classes at levels 1–20, 169 spells (cantrips through level 3), and 19 representative SRD monsters and NPC stat blocks from CR 0 to 5. It is not a complete bestiary. Class entries give proficiency choices, named base-class features and slot progression; they do not implement subclass or class feature effects. `withDnd5eClass` fills in saves, hit dice and slots for an authored character. `fromDnd5eMonster` converts HP, AC, abilities, proficiencies, supported affinities and basic attacks into an engine actor. The remaining trait and action text is for GM adjudication.

Spell entries include descriptions and upcasting text, structured save and attack metadata where available, and typed damage dice indexed by caster or slot level. The `damage` resolution marker identifies spells whose immediate damage can use the usual roll and damage primitives; it does not make the catalog itself a spell resolver. The base resolver spends a spell slot but does not automate targets, concentration, secondary effects or durations. The GM adjudicates those effects, positioning, situational advantage and rest eligibility.

## Using d10

`{ "id": "astarion-d10", "version": "1.0.0" }` is an original roll-over system: roll 1d10, add an attribute and a skill rank, and meet the difficulty. A natural 10 explodes (roll another d10 and add it); a natural 1 fumbles (roll another d10 and subtract it).

```sh
pnpm build && node packages/engine/dist/example/d10-encounter.js
```

Create each PC or NPC with `create_character`: five attributes (`body`, `reflex`, `mind`, `will`, `presence`, 1 to 10), authored skills (`{ attribute, rank }`), defense, armor, maximum HP and attack profiles. The sheets live in `d10State(projection.systemState).actors`.

- `check`: a skill, an attribute or both (the attribute overrides the skill's usual one) against `difficulty`. `modifier`, `advantage` and `disadvantage` cover the situation; advantage rolls 2d10 and keeps the higher die before it explodes or fumbles.
- `opposed_check`: the actor must beat the opponent's total; ties go to the opponent. Add the opponent's ID to `manual` when its player rolls.
- `roll_initiative` (1d10 + reflex), then `start_combat`/`next_turn`. `attack` uses a profile's attribute, skill and weapon bonus against the target's defense, once per turn in combat. A natural 1 always misses. Armor reduces each hit's damage; a natural 10 on a hit ignores armor.
- `damage` (armor applies unless `ignoreArmor: true`) and `heal` apply adjudicated effects. At half HP or less an actor takes -2 on every d10 roll (checks, attacks and initiative), not on damage. A monster dies at 0 HP. A character goes down at 0 and dies from any further damage, or at once when the damage left over reaches its maximum HP.

Check options work as in 5e: `natural20Passes` makes a natural 10 always pass a check, and `inspirationCap` lets a failed check earn Inspiration, spent as advantage with `useInspiration: true`.

## Adding a system

1. Add a versioned `Ruleset` under `packages/engine/src/rulesets/` and register the `id@version` in `system-registry.ts`. Keep released versions replayable. Validate each action's JSON arguments inside the plugin.
2. Resolve `{ action, args }` from the supplied `SystemContext` and `Dice`. Do not use wall-clock time, local randomness, network input or mutable external state. The engine verifies the outcome and RNG draws on replay. Use `system.reduce` to return a JSON projection of the ruleset's state from each verified outcome and combat lifecycle event.
3. Add a scripted encounter and assert the same state after replaying the serialized log. Include a player-owned roll if the game supports physical dice.

The interface doesn't require a d20, a DC, a fixed character schema or a boolean success result. Blades in the Dark can roll an Nd6 pool, use the individual faces, accept position and effect in the action arguments, and project stress, harm and clocks. A d10 system can evaluate a single face against a threshold in either direction. The engine's initiative/turn events are optional; a system need not start combat to resolve actions.

## Attribution

This work includes material taken from the **Systems Reference Document 5.1** (“SRD 5.1”) by Wizards of the Coast LLC, available at [dnd.wizards.com/resources/systems-reference-document](https://dnd.wizards.com/resources/systems-reference-document). The SRD 5.1 is licensed under the [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/legalcode). The mechanics and catalog formats were adapted into TypeScript and the example encounter is original. The catalog transcriptions were adapted from [D&D 5e API's 2014 English data](https://github.com/5e-bits/5e-database/tree/a6212beb4b278917c2cff41c2b04c4ef4f3e0d6f/src/2014/en), copyright (c) 2018–2020 Adrian Padua and Christopher Ward, under its [MIT license](https://github.com/5e-bits/5e-database/blob/a6212beb4b278917c2cff41c2b04c4ef4f3e0d6f/LICENSE.md).
