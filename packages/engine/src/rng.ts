import { z } from "zod";

export const seedSchema = z.int().nonnegative();
export const drawSchema = z.strictObject({
  index: z.int().min(0).max(0xffff_ffff),
  bound: z.int().positive(),
  value: z.int().positive(),
});
export type Draw = z.infer<typeof drawSchema>;

const wordCount = 1n << 64n;
const mask = wordCount - 1n;

function splitMix64(input: bigint): bigint {
  let word = (input + 0x9e3779b97f4a7c15n) & mask;
  word = ((word ^ (word >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
  word = ((word ^ (word >> 27n)) * 0x94d049bb133111ebn) & mask;
  return word ^ (word >> 31n);
}

export function draw(seed: number, index: number, bound: number): Draw {
  seedSchema.parse(seed);
  drawSchema.shape.index.parse(index);
  drawSchema.shape.bound.parse(bound);
  const size = BigInt(bound);
  const limit = wordCount - (wordCount % size);
  // Allocate disjoint streams of words to logical draws so retries do not shift later draws.
  const start = BigInt(seed) + (BigInt(index) << 32n);
  for (let attempt = 0n; attempt < (1n << 32n); attempt++) {
    const word = splitMix64(start + attempt);
    if (word < limit) return { index, bound, value: Number(word % size) + 1 };
  }
  throw new Error("RNG retry range exhausted");
}
