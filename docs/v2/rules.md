# Rules spec v0: small custom d20 (one page)

Status: tuned in phase 2 against the simulated sweep targets at the bottom. Every rule below is a pure function in the engine; the DM never computes a number. Terms are in Spanish because that is what the table hears.

## Core roll

**Prueba:** d20 + stat + *Rango* (if a trained skill applies) ≥ difficulty.

| Difficulty | Fácil | Media | Difícil | Muy difícil | Casi imposible |
| --- | --- | --- | --- | --- | --- |
| DC | 8 | 12 | 16 | 20 | 24 |

- **Ventaja / Desventaja:** roll 2d20, keep the higher / lower. They cancel; never stack.
- **20 natural:** any legal Prueba succeeds with a bonus, regardless of total. It does not make an impossible action rollable. Attacks use their own crit rule. **1 natural:** fail forward: the attempt fails *and* the DM adds a complication; nobody dies to a 1 outside combat.
- **Ayuda:** another character who can plausibly help grants Ventaja and shares the consequences.
- **Inspiración ([redesign](redesign.md)):** On a failed Prueba with real stakes, gain one token without avoiding the consequence. Trivial, refused and repeated attempts at the same unchanged intent earn none. Hold at most one per hero (tune in sims); spend it before a later Prueba or Atacar roll for Ventaja. Show the balance on the sheet. Inspiración and natural-20 auto-success are separate package/table options, on by default and pinned for each new redesign run.
- The engine rolls; the player taps to roll on their screen.

## Character

- **Stats (5):** Fuerza (FUE), Agilidad (AGI), Percepción (PER), Vitalidad (VIT), Inteligencia (INT). Each is its own modifier. At creation, assign +3, +2, +1, 0, −1.
- **Rango (proficiency):** +1 at levels 1 to 3, +2 at 4 to 6, +3 at 7 to 9, +4 at 10.
- **Skills (habilidades entrenadas):** 3 tags at creation from: Atletismo, Sigilo, Acrobacia, Investigar, Supervivencia, Percibir, Persuadir, Engañar, Intimidar, Saber arcano, Saber de mazmorras, Medicina. The tag adds Rango to matching Pruebas.
- **Vida (HP):** 10 + 2×VIT at level 1; +5 + VIT per level.
- **Maná (MP):** 4 + 2×INT at level 1; +2 + INT per level (minimum +1). Pays for job skills.
- **Defensa (DEF):** 10 + AGI + armor.
- **Inventory:** 10 slots plus coins. Each weapon, armor or stack of 3 consumables uses a slot.

## Jobs (4 in v1)

| Job | Key stats | Starts with | Signature skill (level 1) |
| --- | --- | --- | --- |
| Guerrero | FUE, VIT | Medium armor, sword or greatsword | *Embestida* (2 MP): melee attack; on hit, the target is Derribado |
| Asesino | AGI, PER | Light armor, 2 daggers or bow | *Golpe en las sombras* (1 MP): +1d6 damage against a target that has not acted yet or is engaged with an ally |
| Mago | INT | No armor, staff | *Proyectil arcano* (1 MP): ranged INT attack, 1d10 + INT |
| Sanador | INT, PER | Medium armor, mace | *Curar* (1 MP): an ally within reach regains 2d6 + INT HP |

At levels 3, 6 and 9 each job picks one new skill from a list of three (12 per job in total, written in phase 2). Skills are short, concrete and narratable in one sentence.

## Combat

- **Initiative:** d20 + AGI once at the start; order is fixed and shown on every screen. Ties: higher AGI, then players first.
- **Zones, not a grid** (voice-friendly): each combatant is *Cuerpo a cuerpo* with someone, *Cerca*, or *Lejos*. Moving one step is free once per turn.
- **Turn:** one move + one action: Atacar, Habilidad, Usar objeto, Ayudar, Esconderse, Huir, or anything else the DM accepts as a Prueba.
- **Huir ([redesign](redesign.md), default for new redesign runs):** Spend an action to flee through a reachable connected exit, not just to change zones. With no engaged enemy, leave combat without rolling. Otherwise make a Prueba de AGI (Ayuda applies) against the DEF of the engaged enemy with highest AGI (ties: initiative order, then stable ID). On success, leave initiative and engagements and end at the exit; on failure, stay engaged and that enemy gets one free attack. Each hero resolves their own escape. When all heroes escape, combat ends with no XP or loot, enemies keep their state, and pursuit or a clock may advance. A boss can block escape only if its stat block says so and the restriction is telegraphed.
- **Attack:** d20 + FUE (melee) / AGI (ranged, finesse) / INT (magic) + Rango ≥ target DEF. Damage: weapon die + the same stat. Crit (20 natural): double the dice.
- **Conditions (4):** Derribado (attacks against it have Ventaja; standing up costs the move), Aturdido (loses its next action), Envenenado (Desventaja on attacks; 1d4 at start of turn), Asustado (cannot approach the source; Desventaja on Pruebas).
- **0 HP:** *Caído*. At the start of each of its turns it rolls d20: 10+ is a success, 3 successes stabilizes, 3 failures is death. Any healing or a Medicina Prueba (Media) wakes it with 1 HP. Death is possible but never silent: the DM warns at the second failure.
- **Rest:** *Descanso corto* (once between scenes): regain half max HP and MP. *Descanso largo* (safe place, between sessions or at a camp): full.

## Weapons and armor

| Item | Damage / effect |
| --- | --- |
| Daga (AGI) | 1d4, can be thrown Cerca |
| Espada (FUE or AGI) | 1d8 |
| Mandoble (FUE, two hands) | 1d10 |
| Arco (AGI) | 1d6, Lejos |
| Bastón (FUE or INT) | 1d6 |
| Maza (FUE or INT) | 1d8 |
| Armor | Light +1 DEF, Medium +2 DEF, Heavy +3 DEF and Desventaja on Sigilo |
| Poción de vida / de maná | Regain 2d4 + 2 HP / MP; drinking is an action |

## Ranks, monsters and gates

Monsters and dungeon gates have a rank. A stat block is: rank, HP, DEF, attack bonus, damage, 1 to 2 traits.

| Rank | HP | DEF | Attack | Damage | XP each | Fair fight for a party of 4 at level |
| --- | --- | --- | --- | --- | --- | --- |
| E | 12 | 11 | +4 | 1d6 + 2 | 25 | 1 to 2 |
| D | 23 | 12 | +6 | 1d10 + 5 | 50 | 3 to 4 |
| C | 28 | 13 | +7 | 2d8 + 6 | 75 | 5 to 6 |
| B | 36 | 14 | +8 | 3d8 + 4 | 100 | 7 to 8 |
| A | 46 | 15 | +9 | 3d8 + 7 | 150 | 9 to 10 |
| S (jefe) | 280 | 18 | +12 | 3d8 + 8, three attacks | 500 | 10, full party |

A *jefe* of any rank (E–A) has ×5 HP, +2 DEF, +2 attack, three actions per round (spreading attacks across different standing heroes in its zone when more than one is in range), and one telegraphed special the DM announces a turn ahead.

## Progression

- **XP:** each defeated or outwitted monster gives its rank's XP to every character present; quest beats give authored XP. Avoiding a fight by cleverness gives full XP.
- **Levels 1 to 10.** Cumulative XP needed for level 2 to 10: 200, 400, 800, 1,200, 2,400, 3,600, 5,200, 6,800, 9,200 (8 rank-matched monsters per level through level 5; 16 per level from 5 to 10).
- **Level up:** +1 stat point (no stat above +6), HP and MP per the formulas above, Rango by table, a new job skill at 3, 6 and 9, one new skill tag at 5. The DM announces it as a short "system notification" over a chime cue.

## Balance targets for phase 2 (simulated sweeps)

| Measure | Target |
| --- | --- |
| Fair fight (party of 4 vs its rank) | Party wins ≥ 90%, ends with 50 to 80% of total HP, 3 to 5 rounds |
| Boss fight at the end of a chapter | Party wins 60 to 75%, at least one Caído in half the runs |
| Trained character, Media Prueba, level 1 | Succeeds ≈ 60 to 70% |
| Session pacing | ≈ 1 level per session up to level 5, then every 2 sessions |
| Each job | Within ±15% of the others in damage dealt or healing done per fight |

The engine records every roll, so any of these can be recomputed from the session logs.
