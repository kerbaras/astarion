import { describe, expect, it } from "vitest";
import { arrowChoice } from "../src/ui/Entrada";

describe("Entrada choices", () => {
  it("moves the choice with the arrow keys and wraps at both ends", () => {
    expect(arrowChoice("ArrowDown", 0, 3)).toBe(1);
    expect(arrowChoice("ArrowRight", 1, 3)).toBe(2);
    expect(arrowChoice("ArrowDown", 2, 3)).toBe(0);
    expect(arrowChoice("ArrowUp", 0, 3)).toBe(2);
    expect(arrowChoice("ArrowLeft", 2, 3)).toBe(1);
  });

  it("leaves other keys to the row", () => {
    expect(arrowChoice("Enter", 0, 3)).toBeNull();
    expect(arrowChoice(" ", 1, 3)).toBeNull();
    expect(arrowChoice("Tab", 1, 3)).toBeNull();
  });
});
