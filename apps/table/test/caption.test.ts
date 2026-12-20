import { describe, expect, it } from "vitest";
import { captionPages, wordsAt, wordsSpoken } from "../src/ui/caption";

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

describe("wordsSpoken", () => {
  const words = "La puerta cede. Adentro, el agua sube despacio.".split(" ");

  it("lights no word before the voice starts and every word once it ends", () => {
    expect(wordsSpoken(words, 0)).toBe(0);
    expect(wordsSpoken(words, 1)).toBe(words.length);
  });

  it("holds on a sentence end for the breath the voice takes there", () => {
    // "cede." carries a pause, so the next sentence starts later than its letters alone would say.
    const letters = words.slice(0, 3).join(" ").length + 1;
    const total = words.join(" ").length + 1;
    expect(wordsSpoken(words, letters / total + 0.01)).toBe(3);
  });

  it("never goes back as the voice moves on", () => {
    const counts = Array.from({ length: 101 }, (_, step) => wordsSpoken(words, step / 100));
    expect(counts.every((count, index) => index === 0 || count >= counts[index - 1])).toBe(true);
  });
});

describe("wordsAt", () => {
  // Two clips: "La puerta cede." then a longer second sentence.
  const first = "La puerta cede.";
  const second = "Adentro, el agua sube despacio por los escalones.";
  const words = `${first} ${second}`.split(" ");
  const cue = { segments: 2, chars: [first.length, second.length] };

  it("lights exactly the first clip's words when that clip ends", () => {
    expect(wordsAt(words, cue, { segment: 0, clip: 1 })).toBe(3);
    expect(wordsAt(words, cue, { segment: 1, clip: 0 })).toBe(3);
  });

  it("never lights the next clip's words while the current one plays", () => {
    for (let step = 0; step <= 20; step++) expect(wordsAt(words, cue, { segment: 0, clip: step / 20 })).toBeLessThanOrEqual(3);
  });

  it("lights every word once the voice is past the last clip", () => {
    expect(wordsAt(words, cue, { segment: 2, clip: 0 })).toBe(words.length);
    expect(wordsAt(words, cue, { segment: 1, clip: 1 })).toBe(words.length);
  });

  it("splits evenly by letters when the clip lengths are unknown", () => {
    expect(wordsAt(words, { segments: 2 }, { segment: 1, clip: 0 })).toBeGreaterThan(0);
    expect(wordsAt(words, { segments: 2 }, { segment: 1, clip: 0 })).toBeLessThan(words.length);
  });
});
