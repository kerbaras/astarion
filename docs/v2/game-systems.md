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

### SRD rules text

The Rulekeeper can also check the rules text itself. [`srd/dnd5e-5.1.md`](srd/dnd5e-5.1.md) holds the SRD 5.1 rules chapters (combat, ability scores, adventuring, spellcasting, equipment), the conditions and the weapon properties; the lore appendix is left out. `node packages/dm-agent/scripts/srd-rules.mjs <5e-database checkout>` regenerates it. Each heading down to `####` starts one citable entry, such as `srd.conditions.prone` or `srd.combat.making-an-attack.melee-attacks.grappling`.

On a 5e game the Brain gets `rules_search` next to `rules_lookup`. It returns up to three sections, each with its id and its place in the SRD (`SRD 5.1 › Conditions › Prone`). A `ruleAnswer` may cite those ids; the executor accepts citations to the system's rules, spells, items and SRD sections, never its creatures. The text only informs the answer: rolls, damage and conditions still go through the engine.

Without configuration the search is keyword-only (BM25 in process). With `ASTARION_QDRANT_URL` and `OPENAI_API_KEY`, `pnpm dm serve` and `pnpm dm host` search by meaning and keyword together: Qdrant holds a dense `text-embedding-3-small` vector and a BM25 sparse vector per section and fuses both rankings. The collection is named after the text's content, so it is built once and reused across games. If Qdrant or embeddings fail, the search falls back to keywords. `pnpm sim:rules --out <dir>` measures retrieval and answers on [the tricky questions](../../sim/evals/rules/questions.json); the latest report is in [`sim/evals/rules`](../../sim/evals/rules/report.md).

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

## Using Blades in the Dark

Select `{ "ruleset": { "id": "blades-in-the-dark", "version": "1.0.0" } }` and try a scripted score:

```sh
pnpm build && node packages/engine/dist/example/blades-score.js
```

A hosted runtime 2 kit can select the same ruleset. Try `campaigns/ink-and-iron/kit.json`: seats start with quick-start Cutter, Lurk, Whisper or Leech sheets, and the GM resolves risky actions as d6 pools without opening initiative. The table displays action ratings, stress, trauma and harm; it does not display HP or defense. An objective can opt into `"routePolicy": "any"` to require one playable route instead of the default combat, social, and investigation-or-stealth alternatives.

Create each PC with `create_scoundrel`: a `scoundrel` with action ratings (0–4 in the twelve actions), and optional playbook, stress track (default 9), trauma, armor and starting harm. Create progress clocks of 4, 6, 8 or 12 segments with `create_clock`. The engine stores both in `bladesState(projection.systemState)`, and later commands reference them by ID.

- `action_roll`: actor, action, position (`controlled`, `risky`, `desperate`) and effect (`zero` to `extreme`). The pool is the action rating, plus one for `assistId` (1 stress to the helper), pushing for `"dice"` or `devilsBargain`, minus one for moderate harm. Pushing for `"effect"` raises the effect a level; lesser harm lowers it and a critical raises it. Severe harm requires an assist or pushing for `"help"`. `push` lists each benefit bought, at 2 stress apiece. Set `harmApplies: false` when the injuries don't affect the action. The highest die decides: 6 is a success, two 6s a critical, 4–5 a partial and 1–3 a failure. A zero pool rolls 2d6 and keeps the lower die, and cannot crit. A desperate roll marks XP in the action's attribute. A non-failing roll with `clockId` ticks it by the effect: 0, 1, 2, 3 or 5 segments.
- `resistance_roll`: rolls the attribute rating (actions rated at least 1) and costs 6 minus the highest die in stress; a critical clears 1. Pass the consequence as `harm` to mark it one level lower. `use_armor` marks an armor box instead; `end_score` clears used armor.
- `fortune_roll`: a pool chosen by the GM; with `clockId` it ticks 1, 2, 3 or 5 segments for a failure, partial, success or critical.
- `stress`, `harm` and `tick_clock` apply adjudicated changes. Marking the last stress box marks trauma and clears stress; a fourth trauma retires the scoundrel. Harm moves up a level when its row is full; harm beyond severe is fatal.
- `indulge_vice`: rolls the lowest attribute rating and clears stress equal to the highest die, flagging overindulgence when it exceeds the stress marked. `recover`: rolls the healer's Tinker (`healerId`) or a GM pool (`dice`) and ticks a 4-segment healing clock; each time it fills, harm drops a level.
- Set `manual: [rollerId]` to roll physical dice; each Blades pool must be reported die by die.

The table adjudicates consequences, position and effect, Devil's Bargains, entanglements, heat, coin and crew advancement. Trauma conditions, special abilities, playbook XP triggers and the crew sheet are not modeled.

## Adding a system

1. Add a versioned `Ruleset` under `packages/engine/src/rulesets/` and register the `id@version` in `system-registry.ts`. Keep released versions replayable. Validate each action's JSON arguments inside the plugin.
2. Resolve `{ action, args }` from the supplied `SystemContext` and `Dice`. Do not use wall-clock time, local randomness, network input or mutable external state. The engine verifies the outcome and RNG draws on replay. Use `system.reduce` to return a JSON projection of the ruleset's state from each verified outcome and combat lifecycle event.
3. Add a scripted encounter and assert the same state after replaying the serialized log. Include a player-owned roll if the game supports physical dice.
4. To support runtime 2 hosting, expose `system.table`: provide a starter command, player sheet projections and the action schemas the Brain may propose. The hosted runtime validates and executes the selected system's actions; the table displays its attributes, facts, resources and conditions without knowing the ruleset ID. Provide the optional encounter hooks only for systems that use initiative combat.

Try the hosted 5e kit after building the table app: `ASTARION_MESA_DIR="$PWD/apps/table/dist" pnpm dm host --port 8787 --seats 2 --cap-usd 3 --kit "$PWD/campaigns/lantern-watch/kit.json"`. Configure the host's model credentials as usual. The demo starts with a choice of four pregenerated classes; it does not automate every SRD class feature or spell.

The interface doesn't require a d20, a DC, a fixed character schema or a boolean success result. Blades in the Dark can roll an Nd6 pool, use the individual faces, accept position and effect in the action arguments, and project stress, harm and clocks. A d10 system can evaluate a single face against a threshold in either direction. The engine's initiative/turn events are optional; a system need not start combat to resolve actions.

## Attribution

Blades in the Dark mechanics are adapted from [Blades in the Dark](https://bladesinthedark.com/) by John Harper, published by One Seven Design under the [Creative Commons Attribution 3.0 Unported License](https://creativecommons.org/licenses/by/3.0/). This work is not affiliated with One Seven Design. The example score is original.

This work includes material taken from the **Systems Reference Document 5.1** (“SRD 5.1”) by Wizards of the Coast LLC, available at [dnd.wizards.com/resources/systems-reference-document](https://dnd.wizards.com/resources/systems-reference-document). The SRD 5.1 is licensed under the [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0/legalcode). The mechanics and catalog formats were adapted into TypeScript and the example encounter is original. The catalog and rules text transcriptions were adapted from [D&D 5e API's 2014 English data](https://github.com/5e-bits/5e-database/tree/a6212beb4b278917c2cff41c2b04c4ef4f3e0d6f/src/2014/en), copyright (c) 2018–2020 Adrian Padua and Christopher Ward, under its [MIT license](https://github.com/5e-bits/5e-database/blob/a6212beb4b278917c2cff41c2b04c4ef4f3e0d6f/LICENSE.md).
