import { describe, expect, it } from "vitest";
import { DIE_SYMMETRY, DiceThrow, keptIndex } from "../src/dice/throw.ts";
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

describe("DiceThrow", () => {
  it("bounces off the edges and never leaves the screen", () => {
    const toss = new DiceThrow({ width: 390, height: 844, sides: 20, count: 2, size: 72, random: seeded(1) });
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
    const toss = new DiceThrow({ width: 390, height: 844, sides: 20, count: 1, random: seeded(2) });
    run(toss, 10);
    expect(toss.settled).toBe(false);
    toss.land([17]);
    run(toss, 6);
    expect(toss.settled).toBe(true);
    expect(toss.dice[0].face).toBe(17);
  });

  it("lands every die on its rolled face, upright, and marks the kept one", () => {
    for (const seed of [3, 4, 5, 6, 7]) {
      const toss = new DiceThrow({ width: 1280, height: 800, sides: 20, count: 2, random: seeded(seed) });
      toss.land([4, 19], keptIndex([4, 19], "ventaja"));
      run(toss, 8);
      expect(toss.settled).toBe(true);
      expect(toss.dice.map(({ face, kept }) => ({ face, kept }))).toEqual([{ face: 4, kept: false }, { face: 19, kept: true }]);
      for (const die of toss.dice) expect(die.labelAngle).toBeCloseTo(0, 5);
    }
  });

  it("shows other faces while it tumbles", () => {
    const toss = new DiceThrow({ width: 390, height: 844, sides: 6, count: 1, random: seeded(8) });
    toss.land([6]);
    const seen = new Set<number>();
    for (let frame = 0; frame < 40; frame++) {
      toss.step(FRAME);
      seen.add(toss.dice[0].face);
    }
    expect(seen.size).toBeGreaterThan(2);
  });

  it("is the same throw for the same random source", () => {
    const a = new DiceThrow({ width: 390, height: 844, sides: 12, count: 3, random: seeded(9) });
    const b = new DiceThrow({ width: 390, height: 844, sides: 12, count: 3, random: seeded(9) });
    a.land([1, 2, 3]);
    b.land([1, 2, 3]);
    run(a, 2);
    run(b, 2);
    expect(a.dice).toEqual(b.dice);
  });

  it("has a resting symmetry for every die the table rolls", () => {
    for (const sides of [4, 6, 8, 10, 12, 20]) expect(DIE_SYMMETRY[sides]).toBeGreaterThan(0);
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
    expect(thrownDice([attack, damage], "Ana", 6, 1)).toMatchObject({ faces: [4] });
    expect(thrownDice([attack, damage], "Ana", 20, 1)).toMatchObject({ faces: [15] });
  });

  it("finds damage dice in the same line as the attack", () => {
    const hit = result("h", "Ana · Ataque contra Goblin: 1d20: 15 = 18 vs DEF 12 → impacto · Daño: 1d8: 5 → 5 PV",
      { count: 1, sides: 20, faces: [15], total: 15 }, { count: 1, sides: 8, faces: [5], total: 5 });
    expect(thrownDice([hit], "Ana", 8, 1)).toMatchObject({ faces: [5] });
  });

  it("waits for the seat's own result and ignores another seat's", () => {
    const other = result("o", "Luz · Prueba de Fuerza: 1d20: 9 = 9 vs CD 12 → fallo", { count: 1, sides: 20, faces: [9], total: 9 });
    expect(thrownDice([other], "Ana", 20, 1)).toBeUndefined();
    expect(thrownDice([damage, attack], "Ana", 6, 1)).toBeNull();
  });
});
