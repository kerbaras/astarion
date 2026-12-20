import { describe, expect, it } from "vitest";
import { captionPages } from "../src/ui/caption";

describe("captionPages", () => {
  it("keeps short sentences together on one page", () => {
    expect(captionPages("El agua sube. ¿Qué hacen?")).toEqual(["El agua sube. ¿Qué hacen?"]);
  });

  it("splits a sentence just over a page evenly instead of leaving one word behind", () => {
    const pages = captionPages("Me dirijo hacia el sur con el bastón en mano, atenta a cualquier señal entre los árboles.");
    expect(pages).toHaveLength(2);
    expect(pages.every((page) => page.length <= 84 && page.split(" ").length > 3)).toBe(true);
    expect(pages.join(" ")).toBe("Me dirijo hacia el sur con el bastón en mano, atenta a cualquier señal entre los árboles.");
  });

  it("never leaves the end of a quoted question alone on the last page", () => {
    const pages = captionPages("Mantengo el bastón bajo y le pregunto a la reina: «¿Qué hay adentro que necesitás vigilar?»");
    expect(pages.at(-1)).toContain("¿Qué hay adentro que necesitás vigilar?»");
    expect(pages.every((page) => page.length <= 84)).toBe(true);
  });
});
