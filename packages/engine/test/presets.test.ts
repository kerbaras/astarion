import assert from "node:assert/strict";
import { test } from "node:test";
import { rngDice } from "../src/index.js";
import type { Dice } from "../src/index.js";
import { draw as engineDraw } from "../src/rng.js";
import {
  BUILTIN_PRESET_IDS,
  builtinPreset,
  builtinPresets,
  createMonster,
  d20Ruleset,
  improvisationReferences,
  JOB_SKILLS,
  JOBS,
  parseDiceExpr,
  presetSchema,
  priceImprovisation,
  WEAPON_IDS,
} from "../src/rulesets/d20/index.js";
import type {
  ActOutcome,
  CharacterSheet,
  Combatant,
  D20Outcome,
  D20Proposal,
  Improvisation,
  JobId,
  Preset,
} from "../src/rulesets/d20/index.js";

const SEEDS = Array.from({ length: 120 }, (_, i) => i + 1);

/** Seeded dice that also count how many engine draws were consumed. */
function seeded(seed: number): Dice & { draws: () => number } {
  let index = 0;
  return { ...rngDice((bound) => engineDraw(seed, index++, bound).value), draws: () => index };
}

function resolve(proposal: D20Proposal, dice: Dice): D20Outcome {
  return d20Ruleset.resolve(proposal, dice);
}

function makeCharacter(id: string, job: JobId, overrides: Partial<CharacterSheet> = {}): CharacterSheet {
  const outcome = resolve({
    kind: "create_character", id, name: id, job,
    stats: { FUE: 3, INT: 2, VIT: 1, AGI: 0, PER: -1 },
    trainedSkills: ["atletismo", "medicina", "supervivencia"],
    startingWeapon: JOBS[job].startingWeaponOptions[0][0],
    consumables: { pocion_vida: 2, pocion_mana: 1 },
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(outcome.kind, "character_created");
  return {
    ...outcome.character,
    level: 9,
    jobSkills: Object.keys(JOB_SKILLS).filter((skill) => JOB_SKILLS[skill].job === job),
    mp: 20,
    maxMp: 20,
    zone: "cuerpo_a_cuerpo",
    ...overrides,
  };
}

const asCharacter = (sheet: CharacterSheet): Combatant => ({ actorKind: "character", sheet });
const goblin = (): Combatant => ({
  actorKind: "monster",
  sheet: createMonster("C", { id: "goblin", name: "Goblin", zone: "cuerpo_a_cuerpo" }),
});
const preset = (actor: Combatant, id: string) => {
  const found = builtinPresets(actor).find((candidate) => candidate.id === id);
  assert.ok(found, `no built-in preset ${id}`);
  return found;
};
const act = (actor: Combatant, chosen: Preset, extra: Partial<Extract<D20Proposal, { kind: "act" }>> = {}) =>
  ({ kind: "act", actor, preset: chosen, ...extra }) as const;

/** Runs the old and new proposals on the same seed and checks they end in the same sheets with the same dice. */
function assertParity(
  old: D20Proposal,
  next: D20Proposal,
  sheets: (outcome: D20Outcome) => { actor: unknown; target: unknown },
) {
  let resolved = 0;
  for (const seed of SEEDS) {
    const oldDice = seeded(seed);
    const newDice = seeded(seed);
    let expected: { actor: unknown; target: unknown } | Error;
    try {
      expected = sheets(resolve(old, oldDice));
    } catch (error) {
      expected = error as Error;
    }
    if (expected instanceof Error) {
      assert.throws(() => resolve(next, newDice), `seed ${seed}: old rule threw ${expected.message}`);
      continue;
    }
    const outcome = resolve(next, newDice) as ActOutcome;
    assert.equal(outcome.kind, "acted");
    assert.deepEqual({ actor: outcome.actor.sheet, target: outcome.target.sheet }, expected, `seed ${seed}`);
    assert.equal(newDice.draws(), oldDice.draws(), `seed ${seed}: draws`);
    resolved++;
  }
  assert.equal(resolved, SEEDS.length, "every seed resolves");
}

test("every job skill as a built-in preset matches use_skill on the same dice", () => {
  for (const job of Object.keys(JOBS) as JobId[]) {
    const sheet = makeCharacter("hero", job);
    const actor = asCharacter(sheet);
    const ally = makeCharacter("ally", "guerrero", {
      hp: 3, conditions: [{ kind: "envenenado", sourceId: null }, { kind: "derribado", sourceId: null }],
    });
    for (const skillId of sheet.jobSkills) {
      const chosen = preset(actor, skillId);
      const hostile = chosen.target === "enemy";
      const target = hostile ? goblin() : chosen.target === "ally" ? asCharacter(ally) : null;
      assertParity(
        { kind: "use_skill", actor: sheet, skillId, target, targetHasNotActed: true },
        act(actor, chosen, { target, unseenOrFlanked: true }),
        (outcome) => {
          assert.equal(outcome.kind, "skill_used");
          return { actor: outcome.actor, target: outcome.target?.sheet ?? outcome.actor };
        },
      );
    }
  }
});

test("atacar matches attack for every weapon and for a monster's strike", () => {
  for (const weapon of WEAPON_IDS) {
    const actor = asCharacter(makeCharacter("hero", "guerrero", { weapon }));
    const target = goblin();
    assertParity(
      { kind: "attack", attacker: actor, target },
      act(actor, preset(actor, "atacar"), { target }),
      (outcome) => {
        assert.equal(outcome.kind, "attack_resolved");
        return { actor: actor.sheet, target: outcome.target.sheet };
      },
    );
  }
  const monster = goblin();
  const hero = asCharacter(makeCharacter("hero", "mago", { hp: 6 }));
  assertParity(
    { kind: "attack", attacker: monster, target: hero },
    act(monster, preset(monster, "atacar"), { target: hero }),
    (outcome) => {
      assert.equal(outcome.kind, "attack_resolved");
      return { actor: monster.sheet, target: outcome.target.sheet };
    },
  );
});

test("potions and reanimar match use_item and medicina_revive", () => {
  const sheet = makeCharacter("hero", "sanador", { hp: 4, mp: 1 });
  const actor = asCharacter(sheet);
  const downed = makeCharacter("ally", "guerrero", { hp: 0, caido: true });
  for (const itemId of ["pocion_vida", "pocion_mana"] as const) {
    for (const target of [null, downed]) {
      assertParity(
        { kind: "use_item", actor: sheet, itemId, target },
        act(actor, preset(actor, itemId), { target: target && asCharacter(target) }),
        (outcome) => {
          assert.equal(outcome.kind, "item_used");
          return { actor: outcome.actor, target: outcome.target };
        },
      );
    }
  }
  assertParity(
    { kind: "medicina_revive", healer: sheet, target: downed },
    act(actor, preset(actor, "reanimar"), { target: asCharacter(downed) }),
    (outcome) => {
      assert.equal(outcome.kind, "medicina_revive_resolved");
      return { actor: sheet, target: outcome.target };
    },
  );
});

test("an act reports each applied effect with its dice and the stat before and after", () => {
  const actor = asCharacter(makeCharacter("valen", "guerrero"));
  const target = goblin();
  const faces = [18, 6, 7];
  const dice = rngDice(() => faces.shift()!);
  const outcome = resolve(act(actor, preset(actor, "golpe_demoledor"), { target }), dice) as ActOutcome;
  assert.equal(outcome.success, true);
  assert.equal(outcome.mpSpent, 2);
  assert.equal(outcome.actor.sheet.hp, actor.sheet.hp);
  const [damage] = outcome.effects;
  assert.deepEqual(damage.rolls.map(({ total }) => total), [6, 7]);
  assert.equal(damage.amount, 6 + 7 + 3);
  assert.equal(damage.after, Math.max(0, target.sheet.hp - 16));
  assert.equal(damage.before, target.sheet.hp);
});

test("dice expressions accept dice, numbers and bindings and reject anything else", () => {
  assert.deepEqual(parseDiceExpr("@weapon + 1d8 + @stat - 1"), [
    { kind: "binding", name: "weapon", sign: 1 },
    { kind: "dice", count: 1, sides: 8 },
    { kind: "binding", name: "stat", sign: 1 },
    { kind: "flat", value: -1 },
  ]);
  for (const bad of ["fireball", "1d8 * 2", "@luck", "-1d4", "100d6", "1d1", "1+1+1+1+1+1+1+1+1"]) {
    assert.throws(() => parseDiceExpr(bad), bad);
  }
  assert.throws(() => presetSchema.parse({
    id: "golpe", name: "Golpe", kind: "action", range: "cerca", target: "enemy",
    effects: [{ when: "hit", to: "target", stat: "hp", op: "sub", value: "1d6" }],
  }), /needs a attack roll/);
});

const improvised = (overrides: Partial<Improvisation>): Improvisation => ({
  id: "lanzar_barril", name: "Lanzar un barril", target: "enemy",
  roll: { kind: "check", stat: "FUE", skill: "atletismo", difficulty: "media" },
  effects: [{ kind: "damage", tier: "media" }],
  ...overrides,
});

test("improvised actions are priced from tiers and bounded", () => {
  assert.deepEqual(priceImprovisation(improvised({ effects: [{ kind: "damage", tier: "media" }, { kind: "condition", condition: "derribado" }] })), {
    id: "lanzar_barril", name: "Lanzar un barril", kind: "action", range: "cerca", target: "enemy",
    cost: [{ stat: "mp", amount: 2 }],
    roll: { kind: "check", stat: "FUE", skill: "atletismo", difficulty: "media" },
    effects: [
      { when: "success", to: "target", stat: "hp", op: "sub", value: "@weapon + @stat" },
      { when: "success", to: "target", stat: "condition", op: "set", value: "derribado" },
    ],
  });
  assert.deepEqual(priceImprovisation(improvised({ effects: [{ kind: "damage", tier: "grave" }] })).cost, [{ stat: "mp", amount: 2 }]);
  assert.equal(priceImprovisation(improvised({
    roll: { kind: "check", stat: "FUE", difficulty: "dificil" }, effects: [{ kind: "damage", tier: "grave" }],
  })).cost, undefined);
  assert.equal(priceImprovisation(improvised({
    target: "ally", roll: { kind: "check", stat: "INT", skill: "medicina", difficulty: "muy_dificil" },
    effects: [{ kind: "healing", to: "target", tier: "grave" }],
  })).cost, undefined);
  assert.throws(() => priceImprovisation(improvised({ roll: undefined })), /needs a roll/);
  assert.throws(() => priceImprovisation(improvised({
    effects: [{ kind: "damage", tier: "leve" }, { kind: "damage", tier: "leve" }],
  })), /at most once/);
  assert.throws(() => priceImprovisation(improvised({
    effects: [{ kind: "healing", to: "target", tier: "media" }],
  })), /only target an ally/);
  assert.throws(() => priceImprovisation(improvised({
    target: "any", effects: [{ kind: "healing", to: "target", tier: "media" }],
  })), /only target an ally/);
});

test("an improvised action resolves through the same effects, and registering it prices it once", () => {
  const actor = asCharacter(makeCharacter("valen", "guerrero"));
  const target = goblin();
  const faces = [15, 5];
  const outcome = resolve({
    kind: "improvise", actor, target, improvisation: improvised({}),
  }, rngDice(() => faces.shift()!)) as ActOutcome;
  assert.equal(outcome.improvised, true);
  assert.equal(outcome.check?.success, true);
  assert.equal(outcome.effects[0].amount, 5 + 3);
  assert.equal(outcome.target.sheet.hp, target.sheet.hp - 8);

  const registered = resolve({ kind: "register_preset", improvisation: improvised({}) }, rngDice(() => assert.fail("no dice")));
  assert.deepEqual(registered, { kind: "preset_registered", preset: priceImprovisation(improvised({})) });
  assert.throws(() => resolve({ kind: "register_preset", improvisation: improvised({ id: "curar" }) }, rngDice(() => 1)),
    /built-in preset/);
});

test("a failed improvised check costs the actor what the planner staked, and a success costs nothing", () => {
  const jump = improvised({
    id: "saltar_cascada", name: "Saltar la cascada", target: "self",
    roll: { kind: "check", stat: "AGI", skill: "atletismo", difficulty: "media" },
    effects: [], onFailure: { harm: "leve", condition: "derribado" },
  });
  assert.deepEqual(priceImprovisation(jump).effects, [
    { when: "failure", to: "self", stat: "hp", op: "sub", value: "1d4" },
    { when: "failure", to: "self", stat: "condition", op: "set", value: "derribado" },
  ]);
  const actor = asCharacter(makeCharacter("valen", "guerrero"));
  const faces = [1, 3];
  const fell = resolve({ kind: "improvise", actor, improvisation: jump }, rngDice(() => faces.shift()!)) as ActOutcome;
  assert.equal(fell.check?.success, false);
  assert.equal(fell.check?.failForwardComplication, true);
  assert.equal(fell.actor.sheet.hp, actor.sheet.hp - 3);
  assert.ok(fell.actor.sheet.conditions.some(({ kind }) => kind === "derribado"));
  assert.equal(fell.targetDowned, false);

  const landed = resolve({ kind: "improvise", actor, improvisation: jump }, rngDice(() => 20)) as ActOutcome;
  assert.equal(landed.check?.success, true);
  assert.deepEqual(landed.effects, []);
  assert.equal(landed.actor.sheet.hp, actor.sheet.hp);

  const shove = improvised({ effects: [], onFailure: { harm: "media" } });
  const target = goblin();
  const slipped = resolve({ kind: "improvise", actor, target, improvisation: shove }, rngDice(() => 1)) as ActOutcome;
  assert.equal(slipped.actor.sheet.hp, actor.sheet.hp - 1);
  assert.equal(slipped.target.sheet.hp, target.sheet.hp, "the actor's own cost never lands on the target");

  assert.throws(() => priceImprovisation({ ...jump, roll: undefined }), /needs a check/);
  assert.throws(() => priceImprovisation({ ...jump, roll: { kind: "attack", stat: "weapon" }, target: "enemy" }), /needs a check/);
  assert.throws(() => priceImprovisation(jump, actor, 6), /revision 7/);
  assert.deepEqual(priceImprovisation({ ...jump, onFailure: undefined }, actor, 6).effects, []);
});

test("seed 44: improvising with a health potion checks stock before rolling and spends it", () => {
  const jaz = makeCharacter("jaz", "mago");
  const actor = { ...jaz, inventory: { ...jaz.inventory, consumables: { pocion_vida: 1, pocion_mana: 0 } } };
  const rolo = makeCharacter("rolo", "guerrero", { hp: 0, caido: true });
  const used = resolve({ kind: "use_item", actor, itemId: "pocion_vida", target: rolo }, seeded(44));
  assert.equal(used.kind, "item_used");
  assert.equal(used.actor.inventory.consumables.pocion_vida, 0);
  assert.equal(used.target.hp, 1);

  const proposal = {
    kind: "improvise" as const, target: asCharacter(rolo), actor: asCharacter(used.actor),
    improvisation: improvised({
      id: "auxiliar", name: "darle la poción de vida a un aliado caído", target: "ally", roll: undefined,
      effects: [{ kind: "healing", to: "target", tier: "leve" }],
    }),
  };
  const noDice = rngDice(() => assert.fail("An exhausted item must be rejected before any roll"));
  for (const name of [proposal.improvisation.name, "usar poción", "usar pocion", "give health potion", "give health_potion"]) {
    assert.throws(() => resolve({
      ...proposal, improvisation: { ...proposal.improvisation, name },
    }, noDice), /no 'pocion_vida' left/);
  }
  assert.equal(rolo.hp, 0);
  assert.equal(rolo.caido, true);
  const result = resolve({ ...proposal, actor: asCharacter(actor),
    improvisation: { ...proposal.improvisation, consumedItemIds: ["pocion_vida"] },
  }, seeded(44));
  assert.equal(result.kind, "acted");
  assert.equal(result.actor.actorKind, "character");
  assert.deepEqual(result.itemsSpent, { pocion_vida: 1 });
  assert.equal(result.actor.sheet.inventory.consumables.pocion_vida, 0);
  assert.equal(result.target.sheet.hp, 1);
});

test("only historical revision 5 infers spending from the narrative maneuver name", () => {
  const potion = { id: "maniobra", name: "Verter la poción de vida", target: "self", effects: [] } as const;
  for (const name of [potion.name, "Desechar una poción de vida", "Romper el frasco de la poción de vida", "Bebo mi poción de vida"]) {
    assert.deepEqual(priceImprovisation({ ...potion, name, effects: [] }, undefined, 5).cost, [{ stat: "item:pocion_vida", amount: 1 }], name);
    assert.equal(priceImprovisation({ ...potion, name, effects: [] }).cost, undefined, name);
  }
  for (const name of ["Mostrar la poción de vida", "Sostengo la poción de vida", "No vierto la poción de vida",
    "Rompo el sello y sostengo la poción de vida"]) {
    assert.equal(priceImprovisation({ ...potion, name, effects: [] }).cost, undefined, name);
  }
  assert.equal(priceImprovisation({ ...potion, effects: [] }, undefined, 4).cost, undefined);
  assert.deepEqual(priceImprovisation({
    ...potion, name: "Vierto la poción", requiredItems: ["pocion_mana"], effects: [],
  }, undefined, 5).cost, [{ stat: "item:pocion_mana", amount: 1 }]);
});

test("a generic potion name does not add a health potion to a specific mana potion cost", () => {
  const potion = improvised({ id: "beber_pocion", name: "beber poción" });
  const mana = "pocion_mana";
  const cost = [{ stat: "item:pocion_mana", amount: 1 }];
  assert.deepEqual(priceImprovisation({ ...potion, consumedItemIds: [mana] }).cost, cost);
  assert.deepEqual(priceImprovisation({ ...potion, itemId: mana }, undefined, 5).cost, cost);
  assert.deepEqual(priceImprovisation({ ...potion, requiredItems: [mana] }, undefined, 5).cost, cost);
  assert.deepEqual(priceImprovisation({ ...potion, id: "beber_pocion_mana" }, undefined, 5).cost, cost);
  assert.deepEqual(priceImprovisation({ ...potion, name: "Beber poción de maná" }, undefined, 5).cost, cost);
  assert.deepEqual(priceImprovisation({ ...potion, itemId: mana }, undefined, 1).cost,
    [{ stat: "item:pocion_vida", amount: 1 }, ...cost]);
});

test("negating or saving a potion or skill does not make it an improvisation dependency", () => {
  for (const declaration of [
    "sin usar la poción de vida, improviso un vendaje",
    "no uso la poción, lo ayudo",
    "guardo mi poción de vida y ataco",
    "ahorro la poción de maná",
    "without using a potion",
    "don't use my health potion",
    "save my mana potion",
    "no lanzo Proyectil arcano",
    "sin usar la habilidad Curar",
  ]) {
    assert.deepEqual(improvisationReferences(declaration), { items: [], skills: [] }, declaration);
  }
  assert.deepEqual(improvisationReferences("Guardo la poción de vida, pero uso Embestida"),
    { items: [], skills: ["embestida"] });
  assert.deepEqual(improvisationReferences("Sin lanzar Embestida, bebo mi poción de maná"),
    { items: ["pocion_mana"], skills: [] });
  assert.deepEqual(improvisationReferences("Sin usar la poción de vida, improviso un vendaje", { revision: 2 }).items,
    ["pocion_vida"]);
});

test("improvisation enforces other declared item costs and priced MP costs", () => {
  const jaz = makeCharacter("jaz", "mago", { mp: 0 });
  const actor = asCharacter({ ...jaz, inventory: { ...jaz.inventory, consumables: { pocion_vida: 1, pocion_mana: 0 } } });
  const target = goblin();
  const noDice = rngDice(() => assert.fail("An unaffordable improvisation must not roll"));
  const base = { kind: "improvise" as const, actor, target };
  const flask = improvised({ name: "Arrojar un frasco", consumedItemIds: ["pocion_mana"] });
  assert.throws(() => resolve({ ...base, improvisation: flask }, noDice), /no 'pocion_mana' left/);
  assert.throws(() => resolve({ ...base, improvisation: improvised({ name: "Arrojar la poción de maná" }) }, noDice),
    /no 'pocion_mana' left/);
  assert.throws(() => resolve({
    ...base, improvisation: improvised({ effects: [{ kind: "damage", tier: "grave" }] }),
  }, noDice), /Not enough MP/);
  const result = resolve({ ...base, improvisation: improvised({}) }, seeded(44));
  assert.equal(result.kind, "acted");
  assert.deepEqual(result.itemsSpent, {});
  assert.equal(result.mpSpent, 0);
});

for (const [job, name, effects, cost] of [
  ["guerrero", "Choque y mandoblazo", [{ kind: "damage", tier: "media" }, { kind: "condition", condition: "derribado" }], 2],
  ["mago", "Doble proyectil arcano", [{ kind: "damage", tier: "media" }], 1],
  ["guerrero", "Aturdir con el pomo", [{ kind: "condition", condition: "aturdido" }], 2],
] as const) {
  test(`improvising "${name}" cannot bypass ${cost} MP even on a hard check`, () => {
    const actor = makeCharacter("hero", job, { mp: 0 });
    const target = goblin();
    const proposal = {
      kind: "improvise" as const, actor: asCharacter(actor), target,
      improvisation: improvised({
        id: "maniobra", name, effects: [...effects], roll: { kind: "check", stat: "FUE", difficulty: "dificil" },
      }),
    };
    assert.throws(() => resolve(proposal, rngDice(() => assert.fail("Not enough MP must be detected before rolling"))),
      new RegExp(`Not enough MP.*needs ${cost}`));
    const result = resolve({ ...proposal, actor: asCharacter({ ...actor, mp: cost }) },
      rngDice((sides) => sides));
    assert.equal(result.kind, "acted");
    assert.equal(result.mpSpent, cost);
    assert.equal(result.actor.actorKind, "character");
    assert.equal(result.actor.sheet.mp, 0);
    assert.equal(result.effects.length, effects.length);
  });
}

test("improvising does not grant an unknown class skill", () => {
  const actor = asCharacter(makeCharacter("rolo", "guerrero"));
  const improvisation = improvised({ name: "Doble proyectil arcano" });
  assert.throws(() => resolve({ kind: "improvise", actor, target: goblin(), improvisation },
    rngDice(() => assert.fail("An unknown skill must be rejected before rolling"))),
  /does not know skill 'proyectil_arcano'/);
});

test("act enforces target, range, requirements and cost", () => {
  const sheet = makeCharacter("valen", "guerrero", { mp: 1 });
  const actor = asCharacter(sheet);
  const far = { ...goblin(), sheet: { ...goblin().sheet, zone: "lejos" as const } } as Combatant;
  const any = rngDice(() => 10);
  assert.throws(() => resolve(act(actor, preset(actor, "atacar"), { target: far }), any), /out of range/);
  assert.throws(() => resolve(act(actor, preset(actor, "golpe_demoledor"), { target: goblin() }), any), /Not enough MP/);
  assert.throws(() => resolve(act(actor, preset(actor, "atacar")), any), /requires a target/);
  assert.throws(() => resolve(act(actor, preset(actor, "reanimar"), { target: asCharacter(makeCharacter("ana", "mago")) }), any),
    /downed ally/);
  const defeated = { ...goblin(), sheet: { ...goblin().sheet, hp: 0 } } as Combatant;
  assert.throws(() => resolve({ kind: "improvise", actor, target: defeated, improvisation: improvised({}) }, any),
    /already dead/);
  const ally = asCharacter(makeCharacter("ana", "mago"));
  assert.throws(() => resolve(act(actor, preset(actor, "atacar"), { target: ally }), any), /only target an enemy/);
  const shove: Preset = { ...preset(actor, "atacar"), target: "ally" };
  assert.throws(() => resolve(act(actor, shove), any), /needs another target/);
  const empty = asCharacter({ ...sheet, inventory: { ...sheet.inventory, consumables: { pocion_vida: 0, pocion_mana: 0 } } });
  assert.throws(() => resolve(act(empty, preset(empty, "pocion_vida")), any), /no 'pocion_vida' left/);
});

test("builtinPreset resolves every built-in preset ID and ignores unknown or prototype keys", () => {
  for (const id of BUILTIN_PRESET_IDS) {
    const found = builtinPreset(id);
    assert.ok(found, `missing built-in preset ${id}`);
    assert.equal(found.id, id);
    presetSchema.parse(found);
  }
  assert.equal(builtinPreset("missing"), undefined);
  assert.equal(builtinPreset("__proto__"), undefined);
  assert.equal(builtinPreset("toString"), undefined);
});
