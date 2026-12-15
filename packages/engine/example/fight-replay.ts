import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replay } from "../src/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";
import {
  createMonster,
  d20Ruleset,
} from "../src/rulesets/d20/index.js";
import type {
  CharacterSheet,
  D20Outcome,
  D20Proposal,
  MonsterSheet,
} from "../src/rulesets/d20/index.js";

const baseCampaign = JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
)) as Record<string, unknown>;
const campaign = {
  ...baseCampaign,
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
};

const directory = mkdtempSync(join(tmpdir(), "astarion-fight-replay-"));
const dbPath = join(directory, "fight.sqlite");
const context = { sessionId: "fight_demo", actor: "dm" };
const seed = 42;

function resolveAndLog(log: SqliteCanonLog, proposal: D20Proposal): D20Outcome {
  const { kind, ...args } = proposal;
  const event = log.record({ type: "resolve_rule", action: kind, args }, context);
  assert.equal(event.type, "rule_resolved");
  return event.payload.outcome as D20Outcome;
}

try {
  const writer = new SqliteCanonLog(dbPath, d20Ruleset);
  const transcript: string[] = [];
  let recorded;
  try {
    writer.initialize(campaign, seed, context);

    const createSpecs: Extract<D20Proposal, { kind: "create_character" }>[] = [
      {
        kind: "create_character",
        id: "kael",
        name: "Kael",
        job: "guerrero",
        stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
        trainedSkills: ["atletismo", "intimidar", "supervivencia"],
        startingWeapon: "mandoble",
      },
      {
        kind: "create_character",
        id: "sora",
        name: "Sora",
        job: "asesino",
        stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
        trainedSkills: ["sigilo", "acrobacia", "percibir"],
        startingWeapon: "daga",
      },
      {
        kind: "create_character",
        id: "lyra",
        name: "Lyra",
        job: "mago",
        stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
        trainedSkills: ["saber_arcano", "investigar", "percibir"],
        startingWeapon: "baston",
      },
      {
        kind: "create_character",
        id: "mira",
        name: "Mira",
        job: "sanador",
        stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 },
        trainedSkills: ["medicina", "persuadir", "percibir"],
        startingWeapon: "maza",
      },
    ];

    const party = new Map<string, CharacterSheet>();
    for (const spec of createSpecs) {
      const out = resolveAndLog(writer, spec);
      assert.equal(out.kind, "character_created");
      party.set(out.character.id, out.character);
      writer.record({ type: "set_sheet", playerId: out.character.id, sheet: out.character }, context);
    }

    let boss: MonsterSheet = createMonster("D", {
      id: "goblin_boss",
      name: "Jefe Trasgo",
      isBoss: true,
      zone: "cuerpo_a_cuerpo",
    });

    const initOut = resolveAndLog(writer, {
      kind: "roll_initiative",
      combatants: [
        ...[...party.values()].map((c) => ({ id: c.id, agi: c.stats.AGI, isPlayer: true })),
        { id: boss.id, agi: boss.agi, isPlayer: false },
      ],
    });
    assert.equal(initOut.kind, "initiative_rolled");
    writer.record({ type: "start_combat", order: initOut.entries.map(({ id, total }) => ({ id, initiative: total })) }, context);
    transcript.push(
      `Initiative: ${initOut.entries.map((e) => `${e.id}(${e.total})`).join(" -> ")}`,
    );

    const actedThisRound = new Set<string>();
    for (let round = 1; round <= 6 && boss.hp > 0; round++) {
      actedThisRound.clear();
      transcript.push(`--- Round ${round} ---`);
      for (const id of initOut.order) {
        if (boss.hp <= 0) break;
        if (id === boss.id) {
          writer.record({ type: "next_turn" }, context);
          const start = resolveAndLog(writer, {
            kind: "start_turn",
            actor: { actorKind: "monster", sheet: boss },
          });
          assert.equal(start.kind, "turn_started");
          boss = (start.actor as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
          if (boss.conditions.some((c) => c.kind === "derribado")) {
            const stand = resolveAndLog(writer, {
              kind: "move",
              actor: { actorKind: "monster", sheet: boss },
              action: "stand_up",
            });
            assert.equal(stand.kind, "moved");
            boss = (stand.actor as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(`  ${boss.name} stands up from Derribado`);
          }
          const actions = Math.max(0, boss.actionsPerRound - (start.losesAction ? 1 : 0));
          for (let a = 0; a < actions; a++) {
            const target = [...party.values()].find((c) => !c.caido && c.zone === "cuerpo_a_cuerpo")
              ?? [...party.values()].find((c) => !c.caido);
            if (!target) break;
            const atk = resolveAndLog(writer, {
              kind: "attack",
              attacker: { actorKind: "monster", sheet: boss },
              target: { actorKind: "character", sheet: { ...target, zone: "cuerpo_a_cuerpo" } },
            });
            assert.equal(atk.kind, "attack_resolved");
            const updatedTarget = (atk.target as { actorKind: "character"; sheet: CharacterSheet }).sheet;
            party.set(target.id, { ...updatedTarget, zone: target.zone });
            transcript.push(
              `  ${boss.name} attacks ${target.name}: d20=${atk.roll.kept}+${atk.attackBonus}=${atk.total} vs DEF ${atk.targetDef} -> ${atk.hit ? `HIT ${atk.damage} dmg (${updatedTarget.hp}/${updatedTarget.maxHp} HP)` : "MISS"}`,
            );
          }
          actedThisRound.add(boss.id);
          continue;
        }

        let hero = party.get(id)!;
        writer.record({ type: "next_turn" }, context);
        const start = resolveAndLog(writer, {
          kind: "start_turn",
          actor: { actorKind: "character", sheet: hero },
        });
        assert.equal(start.kind, "turn_started");
        hero = (start.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet;
        party.set(id, hero);
        if (hero.caido || start.losesAction) {
          if (start.deathSave) {
            transcript.push(
              `  ${hero.name} (Caído) death save: d20=${start.deathSave.roll} (${start.deathSave.successes}S/${start.deathSave.failures}F)`,
            );
          }
          actedThisRound.add(id);
          continue;
        }

        // Move melee heroes into engagement on round 1
        if ((hero.job === "guerrero" || hero.job === "asesino") && hero.zone !== "cuerpo_a_cuerpo") {
          const moved = resolveAndLog(writer, {
            kind: "move",
            actor: { actorKind: "character", sheet: hero },
            action: "step",
            targetZone: "cuerpo_a_cuerpo",
          });
          assert.equal(moved.kind, "moved");
          hero = (moved.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet;
          party.set(id, hero);
        }

        if (hero.job === "guerrero") {
          if (hero.mp >= 2) {
            const skill = resolveAndLog(writer, {
              kind: "use_skill",
              actor: hero,
              skillId: "embestida",
              target: { actorKind: "monster", sheet: boss },
            });
            assert.equal(skill.kind, "skill_used");
            hero = skill.actor;
            boss = (skill.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} uses Embestida: ${skill.attack!.roll.mode} [${skill.attack!.roll.rolls.join(",")}] -> ${skill.attack!.hit ? `HIT ${skill.attack!.damage} dmg + Derribado (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          } else {
            const atk = resolveAndLog(writer, {
              kind: "attack",
              attacker: { actorKind: "character", sheet: hero },
              target: { actorKind: "monster", sheet: boss },
            });
            assert.equal(atk.kind, "attack_resolved");
            boss = (atk.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} attacks: d20=${atk.roll.kept}+${atk.attackBonus}=${atk.total} -> ${atk.hit ? `HIT ${atk.damage} dmg (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          }
        } else if (hero.job === "asesino") {
          const bossNotActed = !actedThisRound.has(boss.id);
          const allyEngaged = [...party.values()].some((c) => c.id !== hero.id && !c.caido && c.zone === "cuerpo_a_cuerpo");
          if (hero.mp >= 2 && (bossNotActed || allyEngaged)) {
            const skill = resolveAndLog(writer, {
              kind: "use_skill",
              actor: hero,
              skillId: "golpe_en_las_sombras",
              target: { actorKind: "monster", sheet: boss },
              targetHasNotActed: bossNotActed,
              targetEngagedWithAlly: allyEngaged,
            });
            assert.equal(skill.kind, "skill_used");
            hero = skill.actor;
            boss = (skill.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} uses Golpe en las sombras: d20=${skill.attack!.roll.kept}+${skill.attack!.attackBonus}=${skill.attack!.total} -> ${skill.attack!.hit ? `HIT ${skill.attack!.damage} dmg (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          } else {
            const atk = resolveAndLog(writer, {
              kind: "attack",
              attacker: { actorKind: "character", sheet: hero },
              target: { actorKind: "monster", sheet: boss },
            });
            assert.equal(atk.kind, "attack_resolved");
            boss = (atk.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} attacks: d20=${atk.roll.kept}+${atk.attackBonus}=${atk.total} -> ${atk.hit ? `HIT ${atk.damage} dmg (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          }
        } else if (hero.job === "mago") {
          if (hero.mp >= 1) {
            const skill = resolveAndLog(writer, {
              kind: "use_skill",
              actor: hero,
              skillId: "proyectil_arcano",
              target: { actorKind: "monster", sheet: boss },
            });
            assert.equal(skill.kind, "skill_used");
            hero = skill.actor;
            boss = (skill.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} casts Proyectil arcano: d20=${skill.attack!.roll.kept}+${skill.attack!.attackBonus}=${skill.attack!.total} -> ${skill.attack!.hit ? `HIT ${skill.attack!.damage} dmg (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          } else {
            transcript.push(`  ${hero.name} holds position (0 MP)`);
          }
        } else if (hero.job === "sanador") {
          const injured = [...party.values()]
            .filter((c) => c.hp < c.maxHp)
            .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
          if (injured && hero.mp >= 2) {
            const skill = resolveAndLog(writer, {
              kind: "use_skill",
              actor: hero,
              skillId: "curar",
              target: { actorKind: "character", sheet: injured },
            });
            assert.equal(skill.kind, "skill_used");
            hero = skill.actor;
            const healed = (skill.target as { actorKind: "character"; sheet: CharacterSheet }).sheet;
            party.set(healed.id, healed);
            transcript.push(
              `  ${hero.name} casts Curar on ${healed.name}: +${skill.healed} HP (${healed.hp}/${healed.maxHp} HP)`,
            );
          } else {
            const moved = hero.zone === "cuerpo_a_cuerpo"
              ? hero
              : ((resolveAndLog(writer, {
                kind: "move",
                actor: { actorKind: "character", sheet: hero },
                action: "step",
                targetZone: "cuerpo_a_cuerpo",
              }) as Extract<D20Outcome, { kind: "moved" }>).actor as { actorKind: "character"; sheet: CharacterSheet }).sheet;
            const atk = resolveAndLog(writer, {
              kind: "attack",
              attacker: { actorKind: "character", sheet: moved },
              target: { actorKind: "monster", sheet: boss },
            });
            assert.equal(atk.kind, "attack_resolved");
            hero = moved;
            boss = (atk.target as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            transcript.push(
              `  ${hero.name} swings Maza: d20=${atk.roll.kept}+${atk.attackBonus}=${atk.total} -> ${atk.hit ? `HIT ${atk.damage} dmg (Boss ${boss.hp}/${boss.maxHp} HP)` : "MISS"}`,
            );
          }
        }
        party.set(id, hero);
        actedThisRound.add(id);
      }
    }

    for (const hero of party.values()) {
      writer.record({ type: "set_sheet", playerId: hero.id, sheet: hero }, context);
    }
    recorded = replay(writer.read(), d20Ruleset);
  } finally {
    writer.close();
  }

  const reader = new SqliteCanonLog(dbPath, d20Ruleset);
  try {
    const replayed = reader.project();
    assert.deepEqual(replayed, recorded);
    console.log(`Scripted fight (seed ${seed}): ${recorded.seq} SQLite events, ${replayed.ruleResults.length} ruleset resolutions, ${replayed.nextDrawIndex} verified RNG draws.`);
    for (const line of transcript) console.log(line);
    console.log("Replay matched: reopened SQLite log reproduced every roll and projected state identically.");
  } finally {
    reader.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
