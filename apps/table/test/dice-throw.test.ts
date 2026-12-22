import { describe, expect, it } from "vitest";
import { DIE_SYMMETRY, DiceThrow, keptIndex, landedGroups, MAX_DICE } from "../src/dice/throw.ts";
import { thrownDice } from "../src/ui/rolls.ts";

/** A small seeded generator so every throw in these tests is the same throw. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const FRAME = 1 / 60;

function run(toss: DiceThrow, seconds: number) {
  let bounces = 0;
  for (let t = 0; t < seconds && !toss.settled; t += FRAME) bounces += toss.step(FRAME);
  return bounces;
}

const d = (sides: number, count = 1) => [{ sides, count }];

describe("DiceThrow", () => {
  it("bounces off the edges and never leaves the screen", () => {
    const toss = new DiceThrow({ width: 390, height: 844, groups: d(20, 2), size: 72, random: seeded(1) });
    let bounces = 0;
    for (let frame = 0; frame < 120; frame++) {
      bounces += toss.step(FRAME);
      for (const die of toss.dice) {
        expect(die.x).toBeGreaterThanOrEqual(36);
        expect(die.x).toBeLessThanOrEqual(390 - 36);
        expect(die.y).toBeGreaterThanOrEqual(36);
        expect(die.y).toBeLessThanOrEqual(844 - 36);
      }
    }
    expect(bounces).toBeGreaterThan(1);
  });

  it("keeps tumbling until it knows the rolled faces", () => {
    const toss = new DiceThrow({ width: 390, height: 844, groups: d(20), random: seeded(2) });
    run(toss, 10);
    expect(toss.settled).toBe(false);
    toss.land([{ sides: 20, faces: [17] }]);
    run(toss, 6);
    expect(toss.settled).toBe(true);
    expect(toss.dice[0].label).toBe("17");
  });

  it("lands every die on its rolled face, upright, and marks the kept one", () => {
    for (const seed of [3, 4, 5, 6, 7]) {
      const toss = new DiceThrow({ width: 1280, height: 800, groups: d(20, 2), random: seeded(seed) });
      toss.land([{ sides: 20, faces: [4, 19], kept: keptIndex([4, 19], "ventaja") }]);
      run(toss, 8);
      expect(toss.settled).toBe(true);
      expect(toss.dice.map(({ label, kept }) => ({ label, kept }))).toEqual([{ label: "4", kept: false }, { label: "19", kept: true }]);
      for (const die of toss.dice) expect(die.labelAngle).toBeCloseTo(0, 5);
    }
  });

  it("throws mixed dice together: 3d4 + 1d100 + 1d20, the d100 as a tens die and a d10", () => {
    for (const seed of [10, 11, 12]) {
      const groups = [{ sides: 4, count: 3 }, { sides: 100, count: 1 }, { sides: 20, count: 1 }];
      const toss = new DiceThrow({ width: 390, height: 844, groups, random: seeded(seed) });
      expect(toss.dice.map(({ sides }) => sides)).toEqual([4, 4, 4, 10, 10, 20]);
      toss.land([{ sides: 4, faces: [1, 4, 2] }, { sides: 100, faces: [37] }, { sides: 20, faces: [20] }]);
      run(toss, 8);
      expect(toss.settled).toBe(true);
      expect(toss.dice.map(({ label }) => label)).toEqual(["1", "4", "2", "30", "7", "20"]);
    }
  });

  it("reads a d100 of 100 as 00 and 0, and of 5 as 00 and 5", () => {
    const toss = new DiceThrow({ width: 390, height: 844, groups: d(100, 2), random: seeded(13) });
    toss.land([{ sides: 100, faces: [100, 5] }]);
    run(toss, 8);
    expect(toss.dice.map(({ label }) => label)).toEqual(["00", "0", "00", "5"]);
  });

  it("adds dice the result brings and drops thrown dice it lacks", () => {
    const toss = new DiceThrow({ width: 390, height: 844, groups: d(20), random: seeded(14) });
    const thrown = toss.dice[0].id;
    run(toss, 0.5);
    toss.land([{ sides: 20, faces: [15] }, { sides: 8, faces: [5] }, { sides: 6, faces: [3] }]);
    expect(toss.dice[0].id).toBe(thrown);
    run(toss, 8);
    expect(toss.settled).toBe(true);
    expect(toss.dice.map(({ sides, label }) => `d${sides}:${label}`)).toEqual(["d20:15", "d8:5", "d6:3"]);
    toss.land([{ sides: 6, faces: [2] }]);
    run(toss, 8);
    expect(toss.dice.map(({ sides, label }) => `d${sides}:${label}`)).toEqual(["d6:2"]);
  });

  it("shrinks the dice as the handful grows and caps how many fly", () => {
    expect(new DiceThrow({ width: 390, height: 844, groups: d(6, 2) }).size).toBe(76);
    const many = new DiceThrow({ width: 390, height: 844, groups: d(6, 40) });
    expect(many.dice).toHaveLength(MAX_DICE);
    expect(many.size).toBeLessThan(76);
    expect(many.size).toBeGreaterThanOrEqual(48);
  });

  it("shows other faces while it tumbles", () => {
    const toss = new DiceThrow({ width: 390, height: 844, groups: d(6), random: seeded(8) });
    toss.land([{ sides: 6, faces: [6] }]);
    const seen = new Set<string>();
    for (let frame = 0; frame < 40; frame++) {
      toss.step(FRAME);
      seen.add(toss.dice[0].label);
    }
    expect(seen.size).toBeGreaterThan(2);
  });

  it("is the same throw for the same random source", () => {
    const a = new DiceThrow({ width: 390, height: 844, groups: d(12, 3), random: seeded(9) });
    const b = new DiceThrow({ width: 390, height: 844, groups: d(12, 3), random: seeded(9) });
    a.land([{ sides: 12, faces: [1, 2, 3] }]);
    b.land([{ sides: 12, faces: [1, 2, 3] }]);
    run(a, 2);
    run(b, 2);
    expect(a.dice).toEqual(b.dice);
  });

  it("has a resting symmetry for every die the table rolls", () => {
    for (const sides of [4, 6, 8, 10, 12, 20]) expect(DIE_SYMMETRY[sides]).toBeGreaterThan(0);
  });
});

describe("landedGroups", () => {
  it("lands each group with faces and keeps the Ventaja die; skips a sum-only group", () => {
    expect(landedGroups([{ sides: 20, faces: [3, 18], mode: "ventaja" }, { sides: 6, faces: null }, { sides: 8, faces: [5] }]))
      .toEqual([{ sides: 20, faces: [3, 18], kept: 1 }, { sides: 8, faces: [5], kept: undefined }]);
  });
});

describe("keptIndex", () => {
  it("picks the higher die for Ventaja and the lower for Desventaja", () => {
    expect(keptIndex([4, 19], "ventaja")).toBe(1);
    expect(keptIndex([4, 19], "desventaja")).toBe(0);
    expect(keptIndex([7], "ventaja")).toBeUndefined();
    expect(keptIndex([3, 5], "normal")).toBeUndefined();
  });
});

describe("thrownDice", () => {
  const result = (id: string, text: string, ...dice: { count: number; sides: number; faces: number[] | null; total: number }[]) =>
    ({ kind: "roll_result" as const, id, text, dice });
  const attack = result("a", "Ana · Ataque sobre Goblin: 1d20: 15 + 3 = 18 vs DEF 12 → impacto", { count: 1, sides: 20, faces: [15], total: 15 });
  const damage = result("d", "Goblin: 1d6: 4 + 2 → pierde 6 PV", { count: 1, sides: 6, faces: [4], total: 4 });

  it("finds damage dice on the target's line after the seat's attack", () => {
    expect(thrownDice([attack, damage], "Ana", 6, 1)).toMatchObject([{ faces: [4] }]);
    expect(thrownDice([attack, damage], "Ana", 20, 1)).toMatchObject([{ faces: [15] }]);
  });

  it("lands the whole line when damage rides on the attack line", () => {
    const hit = result("h", "Ana · Ataque contra Goblin: 1d20: 15 = 18 vs DEF 12 → impacto · Daño: 1d8: 5 → 5 PV",
      { count: 1, sides: 20, faces: [15], total: 15 }, { count: 1, sides: 8, faces: [5], total: 5 });
    expect(thrownDice([hit], "Ana", 20, 1)).toMatchObject([{ sides: 20, faces: [15] }, { sides: 8, faces: [5] }]);
  });

  it("has nothing to land on when the thrown dice came back as a sum", () => {
    const summed = result("s", "Goblin: 2d10: 12 + 3 → pierde 15 PV", { count: 2, sides: 10, faces: null, total: 12 });
    expect(thrownDice([attack, summed], "Ana", 10, 2)).toBeNull();
  });

  it("waits for the seat's own result and ignores another seat's", () => {
    const other = result("o", "Luz · Prueba de Fuerza: 1d20: 9 = 9 vs CD 12 → fallo", { count: 1, sides: 20, faces: [9], total: 9 });
    expect(thrownDice([other], "Ana", 20, 1)).toBeUndefined();
    expect(thrownDice([damage, attack], "Ana", 6, 1)).toBeNull();
  });
});
