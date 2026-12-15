# Effects, presets and player rolls

Status: design for Kerb, 15 Dec 2026. Replaces the per-action tools (`attack`, `use_skill`, `use_item`, `medicina_revive`) with one generic action path, and lets players roll their own dice.

## Problem

Every action the DM can take today is a hand-written proposal kind in the d20 ruleset with its own resolver, outcome type, narration case and guard. `medicina_revive` is the clearest symptom: one skill of one game got its own engine command. Abilities and items are hard-coded tables in TypeScript, so a campaign cannot bring its own spell or "the magic key to the temple", and when a player improvises the DM has nothing to call except a bare check. All dice are rolled by the engine; players never see or roll them.

## Goals

1. One small set of typed state-change primitives that any ruleset can expose.
2. Abilities and items are data (presets): built-ins, campaign-authored, or registered by the DM during play.
3. Improvised actions compose the same primitives; the engine sets the numbers from bounded tables, the model never does.
4. Rolls are visible requests (`roll(2d4 + 3)`) that a player can answer (`rolled(8)`), recorded so replay matches.
5. Same balance: the built-in presets reproduce today's numbers exactly.

Non-goals: world objects as entities (doors, keys and puzzles stay on `declare_fact` and puzzle state for now); new rules content; a client UI beyond the CLI and the existing web table.

## 1. Effect primitive

An effect is one typed change to one entity:

```ts
type Effect = {
  target: EntityId;            // character or monster id
  stat: string;                // ruleset-declared, e.g. "hp", "mp", "def", "AGI", "condition", "item:pocion_vida"
  op: "add" | "sub" | "set";
  value: number | DiceExpr | ConditionId;
  ttl?: number;                // rounds; only for modifiers and conditions
  source: string;              // preset or improvised action id that caused it
};
```

`apply(entity, stat, value, op = "add", ttl?)` from the discussion is this record. The engine applies it through the ruleset, which declares for each stat whether it is a resource (`hp`, `mp`: clamped to `0..max`, `set` allowed), a modifier (stats, `def`, `attack`: never written directly; a `ttl` effect adds an entry to the sheet's `modifiers` list that expires at the start of the entity's turn when its rounds run out), a condition (`set`, optional `ttl`), or a count (`item:<id>`: `sub` only, never below 0). Anything else is rejected. Derived rules stay in the ruleset: `hp` reaching 0 downs a character, `hp` rising above 0 wakes them, damage is at least 1.

Every applied effect is returned in the outcome with `before` and `after`, so narration and guards read one generic list instead of one shape per action.

## 2. Presets

A preset is a named, reusable action made of a cost, an optional roll and a list of effects:

```ts
type Preset = {
  id: string; name: string;
  kind: "weapon" | "skill" | "item" | "action";
  cost?: { stat: "mp" | `item:${string}`; amount: number }[];
  range: ZoneId | "self";
  target: "self" | "ally" | "enemy" | "any";
  requires?: { target?: "downed" | "standing"; flag?: "unseen_or_flanked" };
  roll?:
    | { kind: "attack"; stat: "weapon" | StatId; advantage?: boolean }
    | { kind: "check"; stat: StatId; skill?: SkillId; difficulty: DifficultyId };
  effects: {
    when: "always" | "hit" | "miss" | "success" | "failure";
    to: "target" | "self";
    stat: string; op: "add" | "sub" | "set";
    value: number | string;    // dice expression, may use @bindings
    ttl?: number;
  }[];
};
```

Dice expressions are `NdS`, `NdSkhK`, integers and `@bindings` joined by `+`/`-`: `@weapon + @stat`, `1d8 + @INT`, `2d4 + 2`. Bindings are resolved by the ruleset from the actor's sheet (`@FUE`..`@INT`, `@stat` for the attack stat, `@weapon` for the equipped weapon's dice, `@rango`). On a critical hit the dice of `hit` effects double, as today.

Examples, all reproducing current rules:

| Preset | Cost | Roll | Effects |
| --- | --- | --- | --- |
| `atacar` (equipped weapon) | — | attack, weapon stat | hit: target `hp` sub `@weapon + @stat` |
| `golpe_demoledor` | 2 MP | attack | hit: target `hp` sub `@weapon + 1d8 + @stat` |
| `hoja_venenosa` | 2 MP | attack | hit: `hp` sub `@weapon + @stat`; hit: `condition` set `envenenado` |
| `pocion_vida` | `item:pocion_vida` 1 | — | always: target `hp` add `2d4 + 2` |
| `reanimar` (ex `medicina_revive`) | — | check INT + medicina, media | success: target `hp` set 1; requires target downed |

Where presets come from, in lookup order:

1. **Built-in** d20 presets: weapons, the 40 job skills, the two potions, `reanimar`, and a monster's `golpe` built from its sheet (`attackBonus`, `damageDice`, `damageBonus`). Boss specials stay a flag on the monster action.
2. **Campaign** presets in the package's existing `rules.skills` and `rules.items` maps, validated against the preset schema at load. Authors may write dice directly; this is how a campaign ships "lvl 5 spells".
3. **Registered** presets: the DM can turn an improvised action into a named preset (`register_preset`) so it is reused consistently. They are priced like improvised actions (below), not free-form, and recorded as a `rule_resolved` event, so replay rebuilds the same catalog.

Proposals carry the full resolved preset, not just its id, so a resolution replays from the log alone even if the campaign file later changes.

## 3. One action tool

The DM's combat tools become:

| Tool | Replaces | Does |
| --- | --- | --- |
| `act(actorId, presetId, targetId?)` | `attack`, `use_skill`, `use_item`, `medicina_revive` | Looks up the preset, checks range, cost, requirements and turn economy, resolves roll and effects |
| `improvise(actorId, targetId?, description, roll, effects)` | nothing (new) | Same path with an inline preset the engine prices |
| `register_preset(...)` | nothing (new) | Stores a priced improvised preset for reuse |
| `request_check` | same | Now a visible player roll |
| `combat_move`, `dodge`, `rest`, `start_combat`, `next_turn` | same | Unchanged |

The DM's tool list shows the actor's usable presets (name, cost, short effect line), so the model picks from what exists instead of from a hard-coded enum.

## 4. Improvised actions and pricing

For an improvised action the model chooses only words and tiers, never numbers:

- `roll`: `{ kind: "check", stat, skill?, difficulty }` or `{ kind: "attack", stat }`; difficulty is one of the five rules.md bands (8/12/16/20/24).
- each effect: `{ when, to, stat, op, tier }`, where `tier` is `leve | media | grave`.

The engine prices tiers from a table by the actor's level band, sized against the existing skills so improvising is never better than a preset of the same level:

| Effect | leve | media | grave |
| --- | --- | --- | --- |
| damage (`hp` sub, on hit/success) | `1d4` | `@weapon + @stat` | `@weapon + 1d6 + @stat` |
| healing (`hp` add) | `1d4` | `1d6 + @stat` | `2d6 + @stat` (costs 2 MP) |
| modifier (stat, `def`, `attack`) | ±1, 1 round | ±1, 2 rounds | ±2, 2 rounds (costs 2 MP) |
| condition | — | set, 1 round, on success | set, 2 rounds, on success (costs 2 MP) |

Bounds the engine enforces: at most 3 effects; at most one damaging effect; conditions and debuffs only on `success`/`hit`; `item:` effects only on the actor's own inventory; `grave` requires a roll at `dificil` or harder unless MP is paid. Rejected improvisations return the reason so the DM can rephrase or fall back to a plain check.

## 5. Player-visible rolls

Every roll the ruleset makes is a request with an owner and a display form:

```ts
type RollRequest = {
  roller: EntityId | "engine";  // whose dice these are
  label: string;                // "ataque", "daño", "prueba de VIT", "salvación"
  count: number; sides: number; keep?: { highest | lowest: number };
  modifier: number;             // already summed: stat + rango + bonuses
  terms: { label: string; value: number }[]; // for display: "+ 3 (AGI) + 1 (rango)"
};
```

The ruleset seam changes from `resolve(proposal, draw)` to `resolve(proposal, dice)` where `dice.roll(request)` returns faces. Rolls owned by monsters and by the world (poison ticks, tables) are always engine-rolled. Rolls owned by a player character are engine-rolled in **auto** mode and player-rolled in **manual** mode, set per player.

Manual flow, for `act(ana, atacar, lobo)`:

1. The engine runs the resolution; the first player-owned roll it reaches has no answer, so it records `roll_requested { rollId, request, pending: { action, args } }` and stops. Nothing else changes state.
2. The client shows `Ana: ataque — tirá 1d20 + 3 (AGI) + 1 (rango)`. The DM narrates the moment and asks for it.
3. The player answers `rolled(14)`: CLI `/tirar 14`, web a number field. `/tirar` alone lets the engine roll for them. The engine validates the answer against the request (each face `1..sides`; a total within `count..count×sides`; faces are required when the request keeps highest/lowest) and records `roll_answered { rollId, faces | total, by: "player" | "engine" }`. Engine-rolled answers carry their RNG draws like any other event.
4. The engine re-runs the pending resolution with the answered rolls; a later roll (damage, on a hit) repeats steps 1–3. When nothing is missing it records the usual `rule_resolved`, now with `rolls: [rollId, …]`.
5. The DM narrates the outcome with the math visible: `14 + 4 = 18 contra DEF 13: acierta. Daño 2d4 + 3 → 8.`

The number the player reports is the dice, not the total: the engine adds modifiers, so the player cannot be off by a bonus and the screen shows the sum.

Replay: `rule_resolved.rolls` points at answered rolls; replay feeds them back in order and checks each request the ruleset makes matches the recorded one (roller, dice, modifier). Engine-owned draws in the same resolution are checked against `rng` as today. A mismatch fails replay loudly. A new action by the same actor before answering records `roll_cancelled`; at most one pending roll per actor.

Improvised checks are the same thing: `request_check(ana, VIT, media, "aguantar el veneno")` produces `prueba de VIT — tirá 1d20 + 2 (VIT)` on Ana's screen.

## 6. Migration

- Ruleset version goes to `0.4.0`. Proposal kinds `attack`, `use_skill`, `use_item` and `medicina_revive` are removed; their behavior lives in built-in presets. Logs started on `0.3.0` refuse to load with a clear message (pre-release playtest logs are disposable).
- Engine changes land first with no behavior change: the `dice.roll` seam draws the same RNG indices in the same order, so every existing seeded sim and `pnpm replay` produces identical output.
- Built-in presets are checked against the old resolvers on a seed sweep before the old code is deleted: same rolls, same damage, same outcomes for every weapon, skill and potion.
- Narration and the combat guard read the generic `effects` list; the per-kind cases go away.

## PR plan

1. This document.
2. Engine: dice expressions, `dice.roll` seam, `roll_requested` / `roll_answered` / `roll_cancelled`, replay. No d20 behavior change.
3. d20: effect primitive, preset schema, built-in presets, `act`, `improvise`, `register_preset`, pricing tables; parity sweep against the old resolvers.
4. DM agent: `act` / `improvise` tools, preset catalog in the prompt, generic narration and guard; old kinds removed, version 0.4.0.
5. Player rolls in the CLI and web table, manual mode per player.

## Open questions for Kerb

1. **Default roll mode for humans.** Pick: manual, with `/tirar` (or a "roll for me" button) to let the engine roll. Auto stays the default for simulated players.
2. **Trust.** A player can claim any legal face. Pick: trust them (friend group, real dice at the table work the same way); the log shows who rolled what.
