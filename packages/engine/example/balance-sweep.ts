import { rngDice } from "../src/dice.js";
import { draw as engineDraw } from "../src/rng.js";
import {
  JOBS,
  MONSTER_RANKS,
  createMonster,
  d20Ruleset,
  xpForLevel,
} from "../src/rulesets/d20/index.js";
import type {
  CharacterSheet,
  D20Proposal,
  JobId,
  MonsterRankId,
  MonsterSheet,
  StatId,
} from "../src/rulesets/d20/index.js";

function makeRng(seed: number): (bound: number) => number {
  let index = 0;
  return (bound: number) => engineDraw(seed, index++, bound).value;
}

const PARTY_BUILDS: {
  id: string;
  name: string;
  job: JobId;
  stats: { FUE: number; AGI: number; PER: number; VIT: number; INT: number };
  skills: [string, string, string];
  weapon: "mandoble" | "daga" | "baston" | "maza";
  statPriority: StatId[];
}[] = [
  {
    id: "guerrero",
    name: "Kael",
    job: "guerrero",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    skills: ["atletismo", "intimidar", "supervivencia"],
    weapon: "mandoble",
    statPriority: ["FUE", "VIT", "AGI"],
  },
  {
    id: "asesino",
    name: "Sora",
    job: "asesino",
    stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
    skills: ["sigilo", "acrobacia", "percibir"],
    weapon: "daga",
    statPriority: ["AGI", "VIT", "PER"],
  },
  {
    id: "mago",
    name: "Lyra",
    job: "mago",
    stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
    skills: ["saber_arcano", "investigar", "percibir"],
    weapon: "baston",
    statPriority: ["INT", "VIT", "AGI"],
  },
  {
    id: "sanador",
    name: "Mira",
    job: "sanador",
    stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 },
    skills: ["medicina", "persuadir", "percibir"],
    weapon: "maza",
    statPriority: ["INT", "VIT", "AGI"],
  },
];

function buildParty(level: number): CharacterSheet[] {
  const noDraw = rngDice(() => {
    throw new Error("Unexpected draw during party build");
  });
  return PARTY_BUILDS.map((b) => {
    const created = d20Ruleset.resolve({
      kind: "create_character",
      id: b.id,
      name: b.name,
      job: b.job,
      stats: b.stats,
      trainedSkills: b.skills as Extract<D20Proposal, { kind: "create_character" }>["trainedSkills"],
      startingWeapon: b.weapon,
    }, noDraw);
    if (created.kind !== "character_created") throw new Error("Expected character_created");
    let char: CharacterSheet = { ...created.character, xp: xpForLevel(level) };
    for (let nextLvl = 2; nextLvl <= level; nextLvl++) {
      const statIncrease = b.statPriority.find((s) => char.stats[s] < 6)!;
      const newJobSkill =
        nextLvl === 3 || nextLvl === 6 || nextLvl === 9 ? JOBS[b.job].tierSkills[nextLvl][0] : null;
      const newTrainedSkill = nextLvl === 5 ? "investigar" : null;
      const out = d20Ruleset.resolve({
        kind: "level_up",
        character: char,
        statIncrease,
        newJobSkill,
        newTrainedSkill:
          newTrainedSkill && !char.trainedSkills.includes(newTrainedSkill)
            ? newTrainedSkill
            : nextLvl === 5
              ? "atletismo"
              : null,
      }, noDraw);
      if (out.kind !== "leveled_up") throw new Error("Expected leveled_up");
      char = out.character;
    }
    return char;
  });
}

type FightResult = {
  partyWon: boolean;
  rounds: number;
  remainingHpRatio: number;
  hadCaido: boolean;
  jobContribution: Record<JobId, { damage: number; healing: number }>;
};

function simulateFight(
  seed: number,
  partyLevel: number,
  monstersSpec: { rank: MonsterRankId; isBoss?: boolean }[],
): FightResult {
  const draw = makeRng(seed);
  const dice = rngDice(draw);
  const party = new Map<string, CharacterSheet>(
    buildParty(partyLevel).map((c) => [c.id, { ...c, zone: "cuerpo_a_cuerpo" }]),
  );
  const totalMaxHp = [...party.values()].reduce((sum, c) => sum + c.maxHp, 0);
  const monsters = new Map<string, MonsterSheet>(
    monstersSpec.map((m, idx) => {
      const id = `m_${idx}`;
      return [id, createMonster(m.rank, { id, name: `${m.rank}-${idx}`, isBoss: m.isBoss, zone: "cuerpo_a_cuerpo" })];
    }),
  );

  const contribution: Record<JobId, { damage: number; healing: number }> = {
    guerrero: { damage: 0, healing: 0 },
    asesino: { damage: 0, healing: 0 },
    mago: { damage: 0, healing: 0 },
    sanador: { damage: 0, healing: 0 },
  };

  const init = d20Ruleset.resolve({
    kind: "roll_initiative",
    combatants: [
      ...[...party.values()].map((c) => ({ id: c.id, agi: c.stats.AGI, isPlayer: true })),
      ...[...monsters.values()].map((m) => ({ id: m.id, agi: m.agi, isPlayer: false })),
    ],
  }, dice);
  if (init.kind !== "initiative_rolled") throw new Error("Expected initiative");

  let hadCaido = false;
  let rounds = 0;

  while (rounds < 30) {
    const aliveHeroes = [...party.values()].filter((c) => !c.caido && !c.deathSaves.dead);
    const aliveMonsters = [...monsters.values()].filter((m) => m.hp > 0);
    if (aliveHeroes.length === 0 || aliveMonsters.length === 0) break;

    rounds++;
    const acted = new Set<string>();

    for (const id of init.order) {
      if ([...monsters.values()].every((m) => m.hp <= 0)) break;
      if ([...party.values()].every((c) => c.caido || c.deathSaves.dead)) break;

      if (monsters.has(id)) {
        let m = monsters.get(id)!;
        if (m.hp <= 0) continue;
        const start = d20Ruleset.resolve({ kind: "start_turn", actor: { actorKind: "monster", sheet: m } }, dice);
        if (start.kind !== "turn_started") throw new Error("Expected turn_started");
        m = (start.actor as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
        monsters.set(id, m);
        if (m.hp <= 0) continue;

        if (m.conditions.some((c) => c.kind === "derribado")) {
          const stood = d20Ruleset.resolve({ kind: "move", actor: { actorKind: "monster", sheet: m }, action: "stand_up" }, dice);
          if (stood.kind === "moved") {
            m = (stood.actor as { actorKind: "monster"; sheet: MonsterSheet }).sheet;
            monsters.set(id, m);
          }
        }
        const actions = Math.max(0, m.actionsPerRound - (start.losesAction ? 1 : 0));
        const attackedThisTurn = new Set<string>();
        for (let a = 0; a < actions; a++) {
          const standing = [...party.values()].filter((c) => !c.caido && !c.deathSaves.dead);
          if (standing.length === 0) break;
          const fresh = m.isBoss ? standing.filter((c) => !attackedThisTurn.has(c.id)) : standing;
          const pool = fresh.length > 0 ? fresh : standing;
          const target = pool[draw(pool.length) - 1];
          attackedThisTurn.add(target.id);
          const atk = d20Ruleset.resolve({
            kind: "attack",
            attacker: { actorKind: "monster", sheet: m },
            target: { actorKind: "character", sheet: target },
          }, dice);
          if (atk.kind !== "attack_resolved") throw new Error("Expected attack_resolved");
          const nextTarget = (atk.target as { actorKind: "character"; sheet: CharacterSheet }).sheet;
          if (nextTarget.caido) hadCaido = true;
          party.set(target.id, nextTarget);
        }
        acted.add(id);
        continue;
      }

      let hero = party.get(id)!;
      if (hero.deathSaves.dead) continue;
      const start = d20Ruleset.resolve({ kind: "start_turn", actor: { actorKind: "character", sheet: hero } }, dice);
      if (start.kind !== "turn_started") throw new Error("Expected turn_started");
      hero = (start.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet;
      party.set(id, hero);
      if (hero.caido) hadCaido = true;
      if (hero.caido || hero.deathSaves.dead || start.losesAction) {
        acted.add(id);
        continue;
      }

      // Pick lowest-HP living monster (focus fire)
      const targetMonster = [...monsters.values()]
        .filter((m) => m.hp > 0)
        .sort((a, b) => a.hp - b.hp)[0];
      if (!targetMonster) break;

      if (hero.job === "sanador") {
        // Prioritize waking Caído allies, then healing allies below 50% HP, else cast offensive skill or attack
        const downed = [...party.values()].find((c) => c.caido && !c.deathSaves.dead);
        const hurt = [...party.values()]
          .filter((c) => !c.deathSaves.dead && c.hp <= c.maxHp * 0.5)
          .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
        const healTarget = downed ?? hurt;
        const bestHeal = [...hero.jobSkills]
          .reverse()
          .find((s) => (s === "restauracion_plena" && hero.mp >= 4) || (s === "curacion_mayor" && hero.mp >= 3) || (s === "curar" && hero.mp >= 1));

        if (healTarget && bestHeal) {
          const out = d20Ruleset.resolve({
            kind: "use_skill",
            actor: hero,
            skillId: bestHeal,
            target: { actorKind: "character", sheet: healTarget },
          }, dice);
          if (out.kind === "skill_used" && out.target?.actorKind === "character") {
            hero = out.actor;
            party.set(out.target.sheet.id, out.target.sheet);
            contribution.sanador.healing += out.healed;
          }
        } else if (downed) {
          const out = d20Ruleset.resolve({
            kind: "medicina_revive",
            healer: hero,
            target: downed,
          }, dice);
          if (out.kind === "medicina_revive_resolved" && out.revived) {
            party.set(out.target.id, out.target);
            contribution.sanador.healing += 1;
          }
        } else if (hero.jobSkills.includes("llama_sagrada") && hero.mp >= 2) {
          const out = d20Ruleset.resolve({
            kind: "use_skill",
            actor: hero,
            skillId: "llama_sagrada",
            target: { actorKind: "monster", sheet: targetMonster },
          }, dice);
          if (out.kind === "skill_used" && out.target?.actorKind === "monster") {
            hero = out.actor;
            monsters.set(targetMonster.id, out.target.sheet);
            contribution.sanador.damage += out.attack?.damage ?? 0;
          }
        } else {
          const out = d20Ruleset.resolve({
            kind: "attack",
            attacker: { actorKind: "character", sheet: hero },
            target: { actorKind: "monster", sheet: targetMonster },
          }, dice);
          if (out.kind === "attack_resolved" && out.target.actorKind === "monster") {
            monsters.set(targetMonster.id, out.target.sheet);
            contribution.sanador.damage += out.damage;
          }
        }
      } else {
        // Offensive jobs pick strongest affordable skill or basic attack
        const preferredSkill = (() => {
          if (hero.job === "guerrero") {
            if (hero.jobSkills.includes("ejecucion") && hero.mp >= 4) return "ejecucion";
            if (hero.jobSkills.includes("tajo_aturdidor") && hero.mp >= 3) return "tajo_aturdidor";
            if (hero.jobSkills.includes("golpe_demoledor") && hero.mp >= 2) return "golpe_demoledor";
            if (hero.mp >= 2) return "embestida";
          } else if (hero.job === "asesino") {
            if (hero.jobSkills.includes("marca_de_muerte") && hero.mp >= 4) return "marca_de_muerte";
            if (hero.jobSkills.includes("punalada_letal") && hero.mp >= 3) return "punalada_letal";
            if (hero.jobSkills.includes("hoja_venenosa") && hero.mp >= 2) return "hoja_venenosa";
            if (hero.mp >= 1) return "golpe_en_las_sombras";
          } else if (hero.job === "mago") {
            if (hero.jobSkills.includes("desintegrar") && hero.mp >= 4) return "desintegrar";
            if (hero.jobSkills.includes("rayo_concentrado") && hero.mp >= 3) return "rayo_concentrado";
            if (hero.jobSkills.includes("descarga_conmocionante") && hero.mp >= 2) return "descarga_conmocionante";
            if (hero.mp >= 1) return "proyectil_arcano";
          }
          return null;
        })();

        const targetHasNotActed = !acted.has(targetMonster.id);
        const allyEngaged = [...party.values()].some((c) => c.id !== hero.id && !c.caido);

        if (preferredSkill && (preferredSkill !== "golpe_en_las_sombras" || targetHasNotActed || allyEngaged)) {
          const out = d20Ruleset.resolve({
            kind: "use_skill",
            actor: hero,
            skillId: preferredSkill,
            target: { actorKind: "monster", sheet: targetMonster },
            targetHasNotActed,
            targetEngagedWithAlly: allyEngaged,
          }, dice);
          if (out.kind === "skill_used" && out.target?.actorKind === "monster") {
            hero = out.actor;
            monsters.set(targetMonster.id, out.target.sheet);
            contribution[hero.job].damage += out.attack?.damage ?? 0;
          }
        } else {
          const out = d20Ruleset.resolve({
            kind: "attack",
            attacker: { actorKind: "character", sheet: hero },
            target: { actorKind: "monster", sheet: targetMonster },
          }, dice);
          if (out.kind === "attack_resolved" && out.target.actorKind === "monster") {
            monsters.set(targetMonster.id, out.target.sheet);
            contribution[hero.job].damage += out.damage;
          }
        }
      }

      party.set(id, hero);
      acted.add(id);
    }
  }

  const partyWon = [...monsters.values()].every((m) => m.hp <= 0);
  const remainingHp = [...party.values()].reduce((sum, c) => sum + c.hp, 0);
  return {
    partyWon,
    rounds,
    remainingHpRatio: remainingHp / totalMaxHp,
    hadCaido,
    jobContribution: contribution,
  };
}

function runSweep(
  label: string,
  partyLevel: number,
  monsters: { rank: MonsterRankId; isBoss?: boolean }[],
  runs = 200,
) {
  let wins = 0;
  let totalRounds = 0;
  let totalHpRatio = 0;
  let caidoRuns = 0;
  const totals: Record<JobId, number> = { guerrero: 0, asesino: 0, mago: 0, sanador: 0 };

  for (let i = 0; i < runs; i++) {
    const res = simulateFight(10000 + partyLevel * 1000 + i, partyLevel, monsters);
    if (res.partyWon) {
      wins++;
      totalHpRatio += res.remainingHpRatio;
    }
    totalRounds += res.rounds;
    if (res.hadCaido) caidoRuns++;
    for (const job of ["guerrero", "asesino", "mago", "sanador"] as JobId[]) {
      totals[job] += res.jobContribution[job].damage + res.jobContribution[job].healing;
    }
  }

  const winPct = (wins / runs) * 100;
  const avgHpPct = wins > 0 ? (totalHpRatio / wins) * 100 : 0;
  const avgRounds = totalRounds / runs;
  const caidoPct = (caidoRuns / runs) * 100;
  const perJob = {
    guerrero: totals.guerrero / runs,
    asesino: totals.asesino / runs,
    mago: totals.mago / runs,
    sanador: totals.sanador / runs,
  };
  const meanJob = (perJob.guerrero + perJob.asesino + perJob.mago + perJob.sanador) / 4;
  console.log(
    `${label.padEnd(28)} | Win ${winPct.toFixed(1).padStart(5)}% | End HP ${avgHpPct.toFixed(1).padStart(5)}% | Rounds ${avgRounds.toFixed(2).padStart(4)} | Caído ${caidoPct.toFixed(1).padStart(5)}%`,
  );
  return { winPct, avgHpPct, avgRounds, caidoPct, perJob, meanJob };
}

console.log("=== 1. Fair fights (party of 4 vs rank; 200 simulated runs each) ===");
console.log("Target: Win >= 90%, End HP 50-80%, Rounds 3-5");
const fair1 = runSweep("Lvl 1 vs 4x Rank E", 1, [{ rank: "E" }, { rank: "E" }, { rank: "E" }, { rank: "E" }]);
runSweep("Lvl 3 vs 4x Rank D", 3, [{ rank: "D" }, { rank: "D" }, { rank: "D" }, { rank: "D" }]);
runSweep("Lvl 5 vs 4x Rank C", 5, [{ rank: "C" }, { rank: "C" }, { rank: "C" }, { rank: "C" }]);
runSweep("Lvl 7 vs 4x Rank B", 7, [{ rank: "B" }, { rank: "B" }, { rank: "B" }, { rank: "B" }]);
runSweep("Lvl 9 vs 4x Rank A", 9, [{ rank: "A" }, { rank: "A" }, { rank: "A" }, { rank: "A" }]);

console.log("\n=== 2. Boss fights (party of 4 vs chapter Jefe; 200 simulated runs each) ===");
console.log("Target: Win 60-75%, >=1 Caído in ~50% of runs");
runSweep("Lvl 1 vs Rank E Jefe", 1, [{ rank: "E", isBoss: true }]);
runSweep("Lvl 1 vs Rank E Jefe + 2x E", 1, [{ rank: "E", isBoss: true }, { rank: "E" }, { rank: "E" }]);
runSweep("Lvl 3 vs Rank D Jefe", 3, [{ rank: "D", isBoss: true }]);
runSweep("Lvl 5 vs Rank C Jefe", 5, [{ rank: "C", isBoss: true }]);
runSweep("Lvl 7 vs Rank B Jefe", 7, [{ rank: "B", isBoss: true }]);
runSweep("Lvl 10 vs Rank S Jefe", 10, [{ rank: "S", isBoss: true }]);

console.log("\n=== 3. Trained character, Media Prueba (DC 12), level 1 (1000 simulated runs) ===");
console.log("Target: ~60-70% success");
const sampleChar = buildParty(1)[0]; // FUE +3, VIT +2, trained atletismo
let primaryOk = 0;
let secondaryOk = 0;
const checkDraw = rngDice(makeRng(4242));
for (let i = 0; i < 1000; i++) {
  const r1 = d20Ruleset.resolve({
    kind: "check",
    character: sampleChar,
    stat: "FUE",
    skill: "atletismo",
    difficulty: "media",
  }, checkDraw);
  if (r1.kind === "check_resolved" && r1.success) primaryOk++;
  const r2 = d20Ruleset.resolve({
    kind: "check",
    character: sampleChar,
    stat: "VIT",
    skill: "atletismo",
    difficulty: "media",
  }, checkDraw);
  if (r2.kind === "check_resolved" && r2.success) secondaryOk++;
}
console.log(`Primary stat (+3) + Rango (+1) vs DC 12: ${(primaryOk / 10).toFixed(1)}% (exact: 65.0%)`);
console.log(`Secondary stat (+2) + Rango (+1) vs DC 12: ${(secondaryOk / 10).toFixed(1)}% (exact: 60.0%)`);

console.log("\n=== 4. Job output share in Lvl 1 Fair Fight (damage + healing per fight) ===");
console.log("Target: within +-15% of party mean");
for (const job of ["guerrero", "asesino", "mago", "sanador"] as JobId[]) {
  const val = fair1.perJob[job];
  const deltaPct = ((val - fair1.meanJob) / fair1.meanJob) * 100;
  console.log(`  ${job.padEnd(10)}: ${val.toFixed(1).padStart(5)} (${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(1)}%)`);
}

console.log("\n=== 5. Session pacing (XP delta per level vs rank monster XP) ===");
console.log("Target: ~1 level/session up to Lvl 5, then every 2 sessions");
for (let lvl = 1; lvl < 10; lvl++) {
  const delta = xpForLevel(lvl + 1) - xpForLevel(lvl);
  const rank: MonsterRankId = lvl <= 2 ? "E" : lvl <= 4 ? "D" : lvl <= 6 ? "C" : lvl <= 8 ? "B" : "A";
  const monstersNeeded = delta / MONSTER_RANKS[rank].xp;
  console.log(`  Lvl ${lvl} -> ${lvl + 1}: +${String(delta).padStart(3)} XP (~${monstersNeeded.toFixed(1)} Rank ${rank} monsters, or ${(monstersNeeded / 4).toFixed(1)} 4-monster fights)`);
}
