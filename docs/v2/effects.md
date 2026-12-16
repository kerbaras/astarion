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

Non-goals: new rules content; a client UI beyond the CLI and the existing web table.

Principle (Kerb): the engine is a state machine. Every transition is a pure function of the state before it, stored in the append-only log, so the log replays to the same state.

## 0. Entity sheet

Characters, monsters and items share one JSON shape, following Kerb's sketch:

```jsonc
{
  "kind": "character",                 // character | monster | item
  "id": "reina", "name": "The Queen",
  "stats": { "FUE": 1, "VIT": 2, "hp": 300, "maxHp": 300, "mp": 4, "speed": 30 },   // name -> number
  "derived": { "def": "10 + @AGI + @armor", "percibir": "@PER + @rango" },          // name -> expression over stats
  "conditions": [{ "id": "envenenado", "ttl": 3, "source": "hoja_venenosa" }],
  "inventory": [
    { "kind": "item", "id": "bola_de_fuego", "name": "Bola de fuego", "tags": ["spell"],
      "stats": { "uses": 3 }, "abilities": ["bola_de_fuego"] },
    { "kind": "item", "id": "llave_templo", "name": "La llave del templo", "tags": ["key"],
      "stats": {}, "abilities": ["abrir_templo"] }
  ]
}
```

- `stats` are plain numbers, the only thing effects write. Items are entities too, so Kerb's `apply(with, "use", …)` is just `{ target: "bola_de_fuego", stat: "uses", op: "sub", value: 1 }`.
- `derived` values are expressions read on demand and never stored, so they can't drift. Like presets, they use `@stat` bindings.
- `abilities` name presets (section 2). Holding an item is what lets its holder use them.
- The ruleset declares each stat's bounds and their consequences: `hp` stays in `0..maxHp` and 0 downs; `uses` never goes below 0. It also supplies the derived formulas a job or rank starts with.

The d20 ruleset keeps its typed sheets internally for now and exposes them through this view: `stats.FUE`, `stats.hp`, weapons and consumables as inventory items. Effects and presets can then work on them without rewriting every d20 consumer. Storing d20 sheets in this shape is a later cleanup, gated on the parity sweep.

## 1. Effect primitive

An effect is one typed change to one entity:

```ts
type Effect = {
  target: EntityId;            // character, monster or item id
  stat: string;                // a key of the target's `stats`, or "condition"
  op: "add" | "sub" | "set";
  value: number | DiceExpr | ConditionId;
  ttl?: number;                // rounds; only for modifiers and conditions
  source: string;              // preset or improvised action id that caused it
};
```

`apply(entity, stat, value, op = "add", ttl?)` from the discussion is this record. The engine applies it to the target's `stats` and checks it against the ruleset's declaration for that stat: a resource (`hp`, `mp`, clamped to `0..max`, `set` allowed); a modifier (`FUE`, `def` and the like, never written directly; a `ttl` effect adds an entry to the sheet's `modifiers` list, which expires at the start of the entity's turn once its rounds run out); a condition (`set`, optional `ttl`); or a count (an item's `uses` or quantity, `sub` only, never below 0). Anything else is rejected. Derived rules stay in the ruleset: `hp` reaching 0 downs a character, `hp` rising above 0 wakes them, damage is at least 1.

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
  label: string;                // "ataque", "daño", "prueba de Atletismo", "salvación contra la muerte"
  count: number; sides: number;
  keep?: "highest" | "lowest";  // ventaja / desventaja: 2d20, keep one
  terms: { label: string; value: number }[]; // bonuses, shown as "+ 3 (FUE) + 1 (rango)"
};
```

The ruleset seam changes from `resolve(proposal, draw)` to `resolve(proposal, dice)`, where `dice.roll(request)` returns `{ faces, total }`. Monsters' dice and the world's (poison ticks, tables) are always engine-rolled. A character's dice are player-rolled when the command lists them in `resolve_rule.manual`; the client sets that per player (manual for humans, auto for simulated players).

Manual flow, for Valen attacking a goblin:

1. `resolve_rule { action, args, manual: ["valen"] }`. The engine runs the resolution. The first of Valen's rolls it reaches has no answer, so it records `roll_requested { rollId, request, pending }` and stops. Nothing else changes.
2. The client shows `Valen: ataque — roll(1d20 + 3 (FUE) + 1 (rango))`, and the DM narrates the moment and asks for the roll.
3. The player rolls a 15 and submits `/tirar 19` in the CLI or web chat. The DM agent subtracts the modifiers before submitting `answer_roll { rollId, answer: { faces: [15] } }`, which records `roll_answered { by: "player" }`. The engine validates each face in `1..sides` or an unmodified sum in `count..count×sides`. With no `answer` (`/tirar` alone), the engine rolls the dice itself and records `roll_answered { by: "engine" }` with its RNG draws.
4. `resumeRule(rollId)` re-runs the pending resolution with the answered rolls. A later roll (damage, on a hit) repeats steps 1–3 and lists the earlier answers in `pending.rolls`. When nothing is missing, the engine records the usual `rule_resolved`, now with `rolls: [rollId, …]`.
5. The DM narrates the outcome with the math visible: `15 + 4 = 19 contra DEF 11: acierta. Daño 1d8 + 3 → 8.`

A single number in the modified range is the final total. A single number outside it is accepted only if it is a valid unmodified result. A list of dice is always unmodified and is required for a keep-highest/lowest roll. The engine adds bonuses to the recorded dice as before.

Replay recomputes each `roll_requested` and `rule_resolved` from the answered rolls and the seed. It rejects any difference: an edited answer, a reused roll, a request that no longer matches, or engine faces that don't match the RNG. A player has at most one open roll. `cancel_roll` abandons the whole action: its pending roll and every roll already answered for it, whoever rolled them. That frees everyone involved for a new action.

Improvised checks are the same thing: `request_check(ana, VIT, media, "aguantar el veneno")` produces `prueba de VIT — tirá 1d20 + 2 (VIT)` on Ana's screen.

## 6. Turn machine

Turns get their own state machine in the engine (Kerb), next to the game state, folded from its own events:

```
combat_started   { order: [{ id, initiative }], round: 1 }
turn_started     { actor, round }
turn_ended       { actor }
combatant_joined { id, initiative }    combatant_left { id, reason: "fled" | "dead" | "removed" }
combat_ended     { reason }
```

- **Whose turn it is lives in the projection.** It is no longer tracked in the DM agent's code, so replay knows the current actor and round at every event.
- **It drives the game state machine.** `turn_started` is where effect and condition TTLs tick down, poison deals its damage and a downed character rolls a death save. Each of these is an ordinary ruleset transition recorded right after the turn event.
- **The engine enforces the order.** `act` and `improvise` for an actor whose turn it isn't are rejected. The exceptions are presets marked `reaction` and out-of-combat play.
- **Initiative uses the player-roll flow.** Players roll their own `1d20 + AGI` (section 5) and monsters roll on the engine. `combat_started` is recorded once every roll is in. Ties break by AGI, then by id, so the order is deterministic.
- **Turn order is computed from events.** When a combatant is downed or killed mid-round, `combatant_left` takes them out of the order, and the round wraps when the last actor's turn ends.

## 7. Migration

- Ruleset version goes to `0.4.0`. Proposal kinds `attack`, `use_skill`, `use_item` and `medicina_revive` are removed; their behavior lives in built-in presets. Logs started on `0.3.0` refuse to load with a clear message (pre-release playtest logs are disposable).
- Engine changes land first with no behavior change: the `dice.roll` seam draws the same RNG indices in the same order, so every existing seeded sim and `pnpm replay` produces identical output.
- Built-in presets are checked against the old resolvers on a seed sweep before the old code is deleted: same rolls, same damage, same outcomes for every weapon, skill and potion.
- Narration and the combat guard read the generic `effects` list; the per-kind cases go away.

## PR plan

1. This document.
2. Engine: `dice.roll` seam, `roll_requested` / `roll_answered` / `roll_cancelled`, replay. No d20 behavior change ([#24](https://github.com/kerbaras/astarion/pull/24)).
3. Engine + d20: entity sheet view, dice expressions, effect primitive, preset schema, built-in presets, `act`, `improvise`, `register_preset`, pricing tables; parity sweep against the old resolvers.
4. Engine turn machine (section 6), replacing `initiative_set` and the d20 `start_turn` bookkeeping in the DM agent.
5. DM agent: `act` / `improvise` tools, preset catalog in the prompt, generic narration and guard; old kinds removed, version 0.4.0.
6. Player rolls in the CLI and web table, manual mode per player.

## Open questions for Kerb

1. **Default roll mode for humans.** Pick: manual, with `/tirar` (or a "roll for me" button) to let the engine roll. Auto stays the default for simulated players.
2. **Trust.** A player can claim any legal face. Pick: trust them (friend group, real dice at the table work the same way); the log shows who rolled what.
