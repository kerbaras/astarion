import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { propose, replay, rngDice, startRun } from "../src/index.js";
import type { Dice } from "../src/index.js";
import { draw as engineDraw } from "../src/rng.js";
import { SqliteCanonLog } from "../src/sqlite.js";
import {
  DIFFICULTIES,
  JOBS,
  MONSTER_RANKS,
  builtinPresets,
  calcDefense,
  calcInventorySlots,
  createMonster,
  d20Ruleset,
  levelForXp,
  rangoForLevel,
  rollD20,
  xpForLevel,
} from "../src/rulesets/d20/index.js";
import type { CharacterSheet, D20Proposal } from "../src/rulesets/d20/index.js";

const baseCampaign = JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
)) as Record<string, unknown>;
const d20Campaign = {
  ...baseCampaign,
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
};

function scriptedDraw(values: number[]): Dice {
  let cursor = 0;
  return rngDice((bound: number) => {
    if (cursor >= values.length) throw new Error(`Out of scripted draws (bound=${bound})`);
    const value = values[cursor++];
    assert.ok(value >= 1 && value <= bound, `Scripted value ${value} out of [1, ${bound}]`);
    return value;
  });
}

function seededDraw(seed: number): Dice {
  let index = 0;
  return rngDice((bound: number) => engineDraw(seed, index++, bound).value);
}

function makeCharacter(overrides?: Partial<Extract<D20Proposal, { kind: "create_character" }>>): CharacterSheet {
  const proposal: Extract<D20Proposal, { kind: "create_character" }> = {
    kind: "create_character",
    id: "valen",
    name: "Valen",
    job: "guerrero",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo", "intimidar", "supervivencia"],
    startingWeapon: "espada",
    ...overrides,
  };
  const outcome = d20Ruleset.resolve(proposal, scriptedDraw([]));
  assert.equal(outcome.kind, "character_created");
  return outcome.character;
}

function sqlitePath(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "astarion-d20-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "canon.sqlite");
}

// --- Unit tests: character creation, inventory, progression ---

test("character creation computes level 1 HP, MP, DEF, Rango and validates rules", () => {
  const guerrero = d20Ruleset.resolve({
    kind: "create_character",
    id: "g1",
    name: "Kael",
    job: "guerrero",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo", "intimidar", "percibir"],
    startingWeapon: "mandoble",
    consumables: { pocion_vida: 3, pocion_mana: 1 },
    coins: 15,
  }, scriptedDraw([]));
  assert.equal(guerrero.kind, "character_created");
  assert.equal(guerrero.character.maxHp, 14); // 10 + 2*2
  assert.equal(guerrero.character.maxMp, 2);  // 4 + 2*(-1)
  assert.equal(guerrero.defense, 13);         // 10 + 1 + 2 (media)
  assert.equal(guerrero.rango, 1);
  assert.deepEqual(guerrero.character.jobSkills, ["embestida"]);
  // 1 weapon + 1 armor + 1 stack of 3 vida + 1 stack of 1 mana = 4 slots
  assert.equal(guerrero.inventorySlotsUsed, 4);

  const asesino = makeCharacter({
    id: "a1",
    name: "Sora",
    job: "asesino",
    stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
    trainedSkills: ["sigilo", "acrobacia", "percibir"],
    startingWeapon: "daga",
  });
  assert.deepEqual(asesino.inventory.weapons, ["daga", "daga"]);
  assert.equal(calcDefense(asesino.stats.AGI, asesino.armor), 14); // 10 + 3 + 1

  // Invalid stat array rejected
  assert.throws(() => makeCharacter({ stats: { FUE: 3, VIT: 3, AGI: 1, PER: 0, INT: -1 } }), /exactly \[\+3, \+2, \+1, 0, -1\]/);
  // Duplicate trained skills rejected
  assert.throws(() => makeCharacter({ trainedSkills: ["atletismo", "atletismo", "percibir"] }), /3 distinct/);
  // Wrong weapon for job rejected
  assert.throws(() => makeCharacter({ job: "mago", startingWeapon: "mandoble" }), /Invalid starting weapon/);
  // Over 10 inventory slots rejected (1 weapon + 1 armor + 9 stacks = 11)
  assert.throws(() => makeCharacter({ consumables: { pocion_vida: 25, pocion_mana: 0 } }), /exceeds 10 slots/);
});

test("leveling from 1 to 10 enforces XP curve, stat cap, skill tiers, and level 5 skill tag", () => {
  const expectedXp = [0, 200, 400, 800, 1200, 2400, 3600, 5200, 6800, 9200];
  const expectedRango = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4];
  for (let lvl = 1; lvl <= 10; lvl++) {
    assert.equal(xpForLevel(lvl), expectedXp[lvl - 1]);
    assert.equal(rangoForLevel(lvl), expectedRango[lvl - 1]);
    assert.equal(levelForXp(expectedXp[lvl - 1]), lvl);
  }

  let char = makeCharacter();
  // Insufficient XP rejected
  assert.throws(() => d20Ruleset.resolve({
    kind: "level_up",
    character: char,
    statIncrease: "FUE",
  }, scriptedDraw([])), /Not enough XP/);

  // Level all the way to 10
  char = { ...char, xp: 9200 };
  const statPlan: ("FUE" | "VIT" | "AGI")[] = ["FUE", "FUE", "FUE", "VIT", "VIT", "VIT", "AGI", "AGI", "AGI"];
  for (let nextLvl = 2; nextLvl <= 10; nextLvl++) {
    const tierSkill =
      nextLvl === 3 || nextLvl === 6 || nextLvl === 9 ? JOBS.guerrero.tierSkills[nextLvl][0] : null;
    const newTrainedSkill = nextLvl === 5 ? "acrobacia" : null;
    const out = d20Ruleset.resolve({
      kind: "level_up",
      character: char,
      statIncrease: statPlan[nextLvl - 2],
      newJobSkill: tierSkill,
      newTrainedSkill,
    }, scriptedDraw([]));
    assert.equal(out.kind, "leveled_up");
    assert.equal(out.newLevel, nextLvl);
    assert.equal(out.rango, expectedRango[nextLvl - 1]);
    char = out.character;
  }
  assert.equal(char.level, 10);
  assert.equal(char.stats.FUE, 6);
  assert.equal(char.trainedSkills.length, 4);
  assert.equal(char.jobSkills.length, 4);

  // Stat cap +6 enforced
  const capped = { ...makeCharacter(), xp: 200, stats: { FUE: 6, VIT: 2, AGI: 1, PER: 0, INT: -1 } };
  assert.throws(() => d20Ruleset.resolve({
    kind: "level_up",
    character: capped,
    statIncrease: "FUE",
  }, scriptedDraw([])), /already at cap/);
});

// --- Unit tests: checks (Pruebas) ---

test("Pruebas apply stat, Rango, ventaja/desventaja cancellation, ayuda, heavy armor, asustado, nat 20/1", () => {
  const char = makeCharacter(); // FUE +3, atletismo trained, rango +1
  // Trained check: roll 8 + FUE 3 + Rango 1 = 12 >= Media (12) -> success
  const ok = d20Ruleset.resolve({
    kind: "check",
    character: char,
    stat: "FUE",
    skill: "atletismo",
    difficulty: "media",
  }, scriptedDraw([8]));
  assert.equal(ok.kind, "check_resolved");
  assert.equal(ok.dc, DIFFICULTIES.media);
  assert.equal(ok.total, 12);
  assert.equal(ok.success, true);

  // Ventaja (ayuda) + Desventaja (asustado) cancel to 1 single d20 draw
  const scared: CharacterSheet = {
    ...char,
    conditions: [{ kind: "asustado", sourceId: "boss" }],
  };
  const canceled = d20Ruleset.resolve({
    kind: "check",
    character: scared,
    stat: "FUE",
    skill: "atletismo",
    difficulty: "media",
    helpedBy: "sora",
  }, scriptedDraw([11]));
  assert.equal(canceled.kind, "check_resolved");
  assert.equal(canceled.roll.mode, "normal");
  assert.deepEqual(canceled.roll.rolls, [11]);
  assert.equal(canceled.helpedBy, "sora");

  // Heavy armor imposes Desventaja on Sigilo
  const armored: CharacterSheet = { ...char, armor: "pesada" };
  const stealth = d20Ruleset.resolve({
    kind: "check",
    character: armored,
    stat: "AGI",
    skill: "sigilo",
    difficulty: "media",
  }, scriptedDraw([18, 4]));
  assert.equal(stealth.kind, "check_resolved");
  assert.equal(stealth.roll.mode, "desventaja");
  assert.equal(stealth.roll.kept, 4);
  assert.equal(stealth.success, false);

  // Natural 20 succeeds even vs Casi imposible (24); Natural 1 fails forward even vs Fácil (8)
  const nat20 = d20Ruleset.resolve({
    kind: "check",
    character: char,
    stat: "INT",
    difficulty: "casi_imposible",
  }, scriptedDraw([20]));
  assert.equal(nat20.kind, "check_resolved");
  assert.equal(nat20.success, true);
  assert.equal(nat20.criticalSuccess, true);

  const nat1 = d20Ruleset.resolve({
    kind: "check",
    character: char,
    stat: "FUE",
    skill: "atletismo",
    difficulty: "facil",
  }, scriptedDraw([1]));
  assert.equal(nat1.kind, "check_resolved");
  assert.equal(nat1.success, false);
  assert.equal(nat1.failForwardComplication, true);
});

// --- Unit tests: combat, zones, skills, conditions, death saves, rests ---

test("initiative sorts by total, then higher AGI, then players first", () => {
  const init = d20Ruleset.resolve({
    kind: "roll_initiative",
    combatants: [
      { id: "goblin", agi: 2, isPlayer: false },
      { id: "hero_b", agi: 2, isPlayer: true },
      { id: "hero_a", agi: 3, isPlayer: true },
    ],
  }, scriptedDraw([10, 10, 9])); // all total 12!
  assert.equal(init.kind, "initiative_rolled");
  assert.deepEqual(init.order, ["hero_a", "hero_b", "goblin"]);
});

test("zones, standing up from Derribado, and Asustado movement rules", () => {
  const char = { ...makeCharacter(), zone: "lejos" as const };
  // Cannot jump 2 zones at once
  assert.throws(() => d20Ruleset.resolve({
    kind: "move",
    actor: { actorKind: "character", sheet: char },
    action: "step",
    targetZone: "cuerpo_a_cuerpo",
  }, scriptedDraw([])), /more than one zone/);

  // Asustado cannot approach fear source at cuerpo_a_cuerpo
  const scared: CharacterSheet = { ...char, conditions: [{ kind: "asustado", sourceId: "boss" }] };
  assert.throws(() => d20Ruleset.resolve({
    kind: "move",
    actor: { actorKind: "character", sheet: scared },
    action: "step",
    targetZone: "cerca",
    fearSourceZone: "cuerpo_a_cuerpo",
  }, scriptedDraw([])), /cannot approach/);

  // Derribado must stand up first
  const prone: CharacterSheet = { ...char, conditions: [{ kind: "derribado", sourceId: "boss" }] };
  assert.throws(() => d20Ruleset.resolve({
    kind: "move",
    actor: { actorKind: "character", sheet: prone },
    action: "step",
    targetZone: "cerca",
  }, scriptedDraw([])), /must stand up/);

  const stood = d20Ruleset.resolve({
    kind: "move",
    actor: { actorKind: "character", sheet: prone },
    action: "stand_up",
  }, scriptedDraw([]));
  assert.equal(stood.kind, "moved");
  assert.equal(stood.actor.sheet.conditions.length, 0);

  // Retreating to Cerca breaks melee range immediately
  const meleeAttacker: CharacterSheet = { ...makeCharacter(), zone: "cuerpo_a_cuerpo" };
  const retreatingGoblin = createMonster("E", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" });
  const retreated = d20Ruleset.resolve({
    kind: "move",
    actor: { actorKind: "monster", sheet: retreatingGoblin },
    action: "step",
    targetZone: "cerca",
  }, scriptedDraw([]));
  assert.equal(retreated.kind, "moved");
  assert.throws(() => d20Ruleset.resolve({
    kind: "attack",
    attacker: { actorKind: "character", sheet: meleeAttacker },
    target: retreated.actor,
  }, scriptedDraw([15])), /out of range/);
});

test("monster attacks use the sheet's range and default to melee", () => {
  const monster = createMonster("E", { id: "sentry", name: "Sentry", zone: "cuerpo_a_cuerpo" });
  const target = { actorKind: "character" as const, sheet: { ...makeCharacter(), zone: "cerca" as const } };
  const attack = (sheet: typeof monster, rolls: number[]) => d20Ruleset.resolve({
    kind: "attack", attacker: { actorKind: "monster", sheet }, target,
  }, scriptedDraw(rolls));
  assert.throws(() => attack(monster, [15]), /out of range/);
  const outcome = attack({ ...monster, attackRange: "cerca" }, [15, 5]);
  assert.equal(outcome.kind, "attack_resolved");
  assert.equal(outcome.damage, 7);
});

test("a boss can explicitly disable its default telegraphed special", () => {
  const options = { id: "boss", name: "Jefe", isBoss: true };
  assert.ok(createMonster("E", options).telegraphedSpecial);
  assert.equal(createMonster("E", { ...options, telegraphedSpecial: null }).telegraphedSpecial, null);
});

test("a boss's basic act resolves and consumes a special even when it misses", () => {
  const actor = { actorKind: "monster" as const, sheet: createMonster("E", {
    id: "boss", name: "Jefe", isBoss: true, telegraphedSpecial: "Barrido", zone: "cuerpo_a_cuerpo",
  }) };
  const target = { actorKind: "character" as const, sheet: { ...makeCharacter(), zone: actor.sheet.zone } };
  const preset = builtinPresets(actor)[0];
  const proposal = { kind: "act" as const, actor, preset, target, special: true };
  const missed = d20Ruleset.resolve(proposal, scriptedDraw([1]));
  assert.equal(missed.kind, "acted");
  assert.deepEqual(missed.attack?.special, { name: "Barrido" });
  assert.equal(missed.attack?.hit, false);
  assert.deepEqual(missed.effects, []);
  assert.deepEqual(missed.target, target);
  assert.equal(missed.actor.actorKind, "monster");
  assert.equal(missed.actor.sheet.telegraphedSpecial, null);
  assert.throws(() => d20Ruleset.resolve({ ...proposal, actor: missed.actor }, scriptedDraw([])), /No telegraphed special/);
  assert.throws(() => d20Ruleset.resolve({
    ...proposal, actor: { ...actor, sheet: { ...actor.sheet, isBoss: false } },
  }, scriptedDraw([])), /requires a boss's basic attack/);
});

test("attacks, crits, signature skills, potions, conditions, Caído death saves, Medicina, and rests", () => {
  const guerrero = { ...makeCharacter(), zone: "cuerpo_a_cuerpo" as const };
  const goblin = createMonster("E", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" });

  // Crit doubles weapon dice (espada 1d8 -> 2d8) but not FUE (+3)
  const crit = d20Ruleset.resolve({
    kind: "attack",
    attacker: { actorKind: "character", sheet: guerrero },
    target: { actorKind: "monster", sheet: goblin },
  }, scriptedDraw([20, 6, 7]));
  assert.equal(crit.kind, "attack_resolved");
  assert.equal(crit.hit, true);
  assert.equal(crit.critical, true);
  assert.deepEqual(crit.damageRolls?.faces, [6, 7]);
  assert.equal(crit.damage, 16); // 6 + 7 + 3
  assert.equal(crit.target.sheet.hp, 0);
  assert.equal(crit.targetDowned, true);

  // Embestida: 2 MP, applies Derribado on hit
  const boss = createMonster("E", { id: "boss", name: "Jefe", isBoss: true, zone: "cuerpo_a_cuerpo" });
  assert.equal(boss.maxHp, MONSTER_RANKS.E.hp * 5);
  assert.equal(boss.def, MONSTER_RANKS.E.def + 2);
  assert.equal(boss.attackBonus, MONSTER_RANKS.E.attackBonus + 2);
  assert.equal(boss.actionsPerRound, 3);
  const emb = d20Ruleset.resolve({
    kind: "use_skill",
    actor: guerrero,
    skillId: "embestida",
    target: { actorKind: "monster", sheet: boss },
  }, scriptedDraw([15, 5])); // 15 + 4 >= 13; 1d8=5 + 3 = 8
  assert.equal(emb.kind, "skill_used");
  assert.equal(emb.actor.mp, 0);
  assert.equal(emb.appliedCondition, "derribado");
  assert.equal(emb.target?.sheet.hp, boss.maxHp - 8);

  // Golpe en las sombras: requires precondition, adds +1d6 (doubled on crit)
  const asesino = makeCharacter({
    id: "sora",
    name: "Sora",
    job: "asesino",
    stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
    trainedSkills: ["sigilo", "acrobacia", "percibir"],
    startingWeapon: "daga",
  });
  assert.throws(() => d20Ruleset.resolve({
    kind: "use_skill",
    actor: asesino,
    skillId: "golpe_en_las_sombras",
    target: { actorKind: "monster", sheet: boss },
  }, scriptedDraw([15, 4, 5])), /requires targetHasNotActed or targetEngagedWithAlly/);

  const shadowCrit = d20Ruleset.resolve({
    kind: "use_skill",
    actor: asesino,
    skillId: "golpe_en_las_sombras",
    target: { actorKind: "monster", sheet: boss },
    targetEngagedWithAlly: true,
  }, scriptedDraw([20, 3, 4, 5, 6])); // crit: 2d4 + 2d6 + 3 = 21
  assert.equal(shadowCrit.kind, "skill_used");
  assert.equal(shadowCrit.attack?.damage, 21);

  // Mago Proyectil arcano (1 MP, 1d10 + INT)
  const mago = makeCharacter({
    id: "lyra",
    name: "Lyra",
    job: "mago",
    stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
    trainedSkills: ["saber_arcano", "investigar", "percibir"],
    startingWeapon: "baston",
  });
  const bolt = d20Ruleset.resolve({
    kind: "use_skill",
    actor: { ...mago, zone: "lejos" },
    skillId: "proyectil_arcano",
    target: { actorKind: "monster", sheet: boss },
  }, scriptedDraw([12, 9])); // 12 + 4 >= 11; 9 + 3 = 12
  assert.equal(bolt.kind, "skill_used");
  assert.equal(bolt.mpSpent, 1);
  assert.equal(bolt.attack?.damage, 12);

  // Start turn: Envenenado (1d4), Aturdido (loses action & clears), Caído death saves (warning at 2nd fail, death at 3rd)
  let downed: CharacterSheet = {
    ...guerrero,
    hp: 0,
    caido: true,
    conditions: [{ kind: "aturdido", sourceId: "boss" }],
  };
  const fail1 = d20Ruleset.resolve({ kind: "start_turn", actor: { actorKind: "character", sheet: downed } }, scriptedDraw([4]));
  assert.equal(fail1.kind, "turn_started");
  assert.equal(fail1.losesAction, true);
  assert.equal(fail1.actor.sheet.conditions.length, 0);
  assert.equal(fail1.deathSave?.failures, 1);
  assert.equal(fail1.deathSave?.deathWarning, false);

  downed = (fail1.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet;
  const fail2 = d20Ruleset.resolve({ kind: "start_turn", actor: { actorKind: "character", sheet: downed } }, scriptedDraw([9]));
  assert.equal(fail2.kind, "turn_started");
  assert.equal(fail2.deathSave?.failures, 2);
  assert.equal(fail2.deathSave?.deathWarning, true);
  assert.equal(fail2.deathSave?.dead, false);

  // Medicina (DC 12) wakes Caído ally with 1 HP
  const sanador = makeCharacter({
    id: "mira",
    name: "Mira",
    job: "sanador",
    stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 },
    trainedSkills: ["medicina", "persuadir", "percibir"],
    startingWeapon: "maza",
    consumables: { pocion_vida: 1, pocion_mana: 1 },
  });
  const revived = d20Ruleset.resolve({
    kind: "medicina_revive",
    healer: sanador,
    target: (fail2.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet,
  }, scriptedDraw([8])); // 8 + 3 + 1 = 12 >= 12
  assert.equal(revived.kind, "medicina_revive_resolved");
  assert.equal(revived.revived, true);
  assert.equal(revived.target.hp, 1);
  assert.equal(revived.target.caido, false);
  assert.equal(revived.target.deathSaves.failures, 0);

  // Curar on a Caído ally wakes them with 1 HP (per rules.md)
  const wokeByHeal = d20Ruleset.resolve({
    kind: "use_skill",
    actor: sanador,
    skillId: "curar",
    target: { actorKind: "character", sheet: (fail2.actor as { actorKind: "character"; sheet: CharacterSheet }).sheet },
  }, scriptedDraw([4, 5]));
  assert.equal(wokeByHeal.kind, "skill_used");
  assert.equal(wokeByHeal.target?.sheet.hp, 1);
  assert.equal((wokeByHeal.target as { actorKind: "character"; sheet: CharacterSheet }).sheet.caido, false);
  assert.equal(wokeByHeal.healed, 1);

  // Curar heals 2d6 + INT on a standing ally
  const healed = d20Ruleset.resolve({
    kind: "use_skill",
    actor: sanador,
    skillId: "curar",
    target: { actorKind: "character", sheet: revived.target },
  }, scriptedDraw([3, 3])); // 3 + 3 + 3 = 9 HP -> 1 + 9 = 10
  assert.equal(healed.kind, "skill_used");
  assert.equal(healed.healed, 9);
  assert.equal(healed.target?.sheet.hp, 10);

  // Poción de vida (2d4 + 2) & Rests
  const potion = d20Ruleset.resolve({
    kind: "use_item",
    actor: sanador,
    itemId: "pocion_vida",
    target: (healed.target as { actorKind: "character"; sheet: CharacterSheet }).sheet,
  }, scriptedDraw([2, 3])); // 2+3+2 = 7, capped at maxHp 14 -> healed 4
  assert.equal(potion.kind, "item_used");
  assert.equal(potion.actor.inventory.consumables.pocion_vida, 0);
  assert.equal(potion.target.hp, 14);

  const injured: CharacterSheet = { ...guerrero, hp: 3, mp: 0 };
  const shortRest = d20Ruleset.resolve({ kind: "rest", character: injured, restKind: "corto" }, scriptedDraw([]));
  assert.equal(shortRest.kind, "rested");
  assert.equal(shortRest.character.hp, 10); // 3 + floor(14/2)=7
  assert.equal(shortRest.character.mp, 1);  // 0 + floor(2/2)=1

  const longRest = d20Ruleset.resolve({ kind: "rest", character: injured, restKind: "largo" }, scriptedDraw([]));
  assert.equal(longRest.kind, "rested");
  assert.equal(longRest.character.hp, 14);
  assert.equal(longRest.character.mp, 2);
});

// --- Property tests: rules math invariants across seeded randomized sweeps ---

test("property: rollD20 bounds, ventaja/desventaja cancellation, and ordering over 2000 draws", () => {
  const draw = seededDraw(20261215);
  let sumNormal = 0;
  let sumAdv = 0;
  let sumDis = 0;
  const trials = 2000;
  const owner = { roller: "ana", label: "prueba", terms: [] };

  for (let i = 0; i < trials; i++) {
    const n = rollD20(draw, owner, 0, 0);
    assert.equal(n.mode, "normal");
    assert.equal(n.rolls.length, 1);
    assert.ok(n.kept >= 1 && n.kept <= 20);
    sumNormal += n.kept;

    const a = rollD20(draw, owner, 2, 0);
    assert.equal(a.mode, "ventaja");
    assert.equal(a.rolls.length, 2);
    assert.equal(a.kept, Math.max(a.rolls[0], a.rolls[1]));
    sumAdv += a.kept;

    const d = rollD20(draw, owner, 0, 3);
    assert.equal(d.mode, "desventaja");
    assert.equal(d.rolls.length, 2);
    assert.equal(d.kept, Math.min(d.rolls[0], d.rolls[1]));
    sumDis += d.kept;

    // Any positive advantage + positive disadvantage cancel to 1 draw
    const c = rollD20(draw, owner, (i % 4) + 1, ((i + 1) % 4) + 1);
    assert.equal(c.mode, "normal");
    assert.equal(c.rolls.length, 1);
  }

  assert.ok(sumAdv / trials > sumNormal / trials + 2.0);
  assert.ok(sumNormal / trials > sumDis / trials + 2.0);
});

test("property: check math and natural 20/1 invariants over 500 trials", () => {
  const char = makeCharacter();
  const diffs = Object.keys(DIFFICULTIES) as (keyof typeof DIFFICULTIES)[];
  for (let seed = 1; seed <= 500; seed++) {
    const draw = seededDraw(seed);
    const diff = diffs[seed % diffs.length];
    const trained = seed % 2 === 0;
    const out = d20Ruleset.resolve({
      kind: "check",
      character: char,
      stat: "FUE",
      skill: trained ? "atletismo" : "sigilo",
      difficulty: diff,
      advantage: seed % 3 === 0,
      disadvantage: seed % 5 === 0,
    }, draw);
    assert.equal(out.kind, "check_resolved");
    assert.equal(out.total, out.roll.kept + out.statBonus + out.rangoBonus);
    assert.equal(out.rangoBonus, trained ? rangoForLevel(char.level) : 0);
    if (out.roll.natural20) assert.equal(out.success, true);
    else if (out.roll.natural1) assert.equal(out.success, false);
    else assert.equal(out.success, out.total >= out.dc);
  }
});

test("property: attack damage, crit dice doubling, and HP/Caído invariants over 500 trials", () => {
  const guerrero = { ...makeCharacter(), zone: "cuerpo_a_cuerpo" as const };
  const monster = createMonster("C", { id: "orc", name: "Orco", zone: "cuerpo_a_cuerpo" });
  for (let seed = 1000; seed < 1500; seed++) {
    const out = d20Ruleset.resolve({
      kind: "attack",
      attacker: { actorKind: "character", sheet: guerrero },
      target: { actorKind: "monster", sheet: monster },
    }, seededDraw(seed));
    assert.equal(out.kind, "attack_resolved");
    if (out.hit) {
      assert.ok(out.damage >= 1);
      assert.equal(out.damageRolls?.count, out.critical ? 2 : 1);
      assert.equal(out.target.sheet.hp, Math.max(0, monster.hp - out.damage));
    } else {
      assert.equal(out.damage, 0);
      assert.equal(out.target.sheet.hp, monster.hp);
    }
  }
});

test("property: inventory slot stacking matches ceil(qty / 3)", () => {
  for (let v = 0; v <= 15; v++) {
    for (let m = 0; m <= 9; m++) {
      const slots = calcInventorySlots({
        weapons: ["espada"],
        armors: ["media"],
        consumables: { pocion_vida: v, pocion_mana: m },
        coins: v * 100,
      });
      assert.equal(slots, 2 + Math.ceil(v / 3) + Math.ceil(m / 3));
    }
  }
});

// --- Engine + SQLite replay integration tests ---

test("engine + SQLite replays d20 ruleset events deterministically and rejects tampering", (t) => {
  const path = sqlitePath(t);
  const ctx = { sessionId: "s1", actor: "dm" };
  const guerrero = { ...makeCharacter(), zone: "cuerpo_a_cuerpo" as const };
  const goblin = createMonster("E", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" });

  const writer = new SqliteCanonLog(path, d20Ruleset);
  let recorded;
  try {
    writer.initialize(d20Campaign, 77, ctx);
    writer.record({
      type: "resolve_rule",
      action: "roll_initiative",
      args: {
        combatants: [
          { id: guerrero.id, agi: guerrero.stats.AGI, isPlayer: true },
          { id: goblin.id, agi: goblin.agi, isPlayer: false },
        ],
      },
    }, ctx);
    writer.record({
      type: "resolve_rule",
      action: "attack",
      args: {
        attacker: { actorKind: "character", sheet: guerrero },
        target: { actorKind: "monster", sheet: goblin },
      },
    }, ctx);
    recorded = writer.project();
  } finally {
    writer.close();
  }

  const reader = new SqliteCanonLog(path, d20Ruleset);
  try {
    const replayed = reader.project();
    assert.deepEqual(replayed, recorded);
    assert.equal(replayed.ruleResults.length, 2);

    // Ruleset-free replay still verifies every recorded RNG draw
    const rulesetFree = replay(reader.read());
    assert.deepEqual(rulesetFree.ruleResults, replayed.ruleResults);

    // Tampered outcome throws when replayed with ruleset
    const tampered = structuredClone(reader.read());
    const last = tampered[tampered.length - 1];
    assert.equal(last.type, "rule_resolved");
    (last.payload.outcome as Record<string, unknown>).damage = 999;
    assert.throws(() => replay(tampered, d20Ruleset), /Rule replay mismatch/);

    // Wrong ruleset version throws
    const wrongRuleset = { ...d20Ruleset, version: "9.9.9" };
    assert.throws(() => replay(reader.read(), wrongRuleset), /No matching ruleset is configured/);
  } finally {
    reader.close();
  }

  // __proto__ inside resolve_rule args rejected
  const log = startRun(d20Campaign, 77, ctx);
  assert.throws(
    () => propose(log, { type: "resolve_rule", action: "attack", args: JSON.parse('{"__proto__": null}') }, ctx, d20Ruleset),
    /must not contain a __proto__ key/,
  );
});
