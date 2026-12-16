import { describe, expect, it } from "vitest";
import type { Sheet, TableEvent } from "../src/protocol/table.ts";
import { applyTableEvent, emptyTable } from "../src/state/table.ts";
import recording from "../public/recordings/puerta-del-musgo.json" with { type: "json" };
import type { Recording } from "../src/sources/recording.ts";

const fold = (events: TableEvent[]) => events.reduce(applyTableEvent, emptyTable);

describe("applyTableEvent", () => {
  it("keeps one feed entry per id when a source repeats events", () => {
    const narration: TableEvent = { kind: "narration", id: "dm-1", turn: 1, text: "El grupo se reúne." };
    expect(fold([narration, narration]).feed).toHaveLength(1);
  });

  it("clears a roll request once its roll resolves", () => {
    const state = fold([
      { kind: "roll_request", request: { id: "r1", playerId: "hero_1", label: "Percibir", sides: 20, modifier: 1, dc: 12 } },
      { kind: "roll", id: "r1", turn: 1, playerId: "hero_1", label: "Percibir", sides: 20, rolls: [14], modifier: 1, total: 15, dc: 12, success: true },
    ]);
    expect(state.requests).toEqual([]);
    expect(state.feed.map(({ kind }) => kind)).toEqual(["roll"]);
  });

  it("replaces a character sheet with the latest snapshot", () => {
    const sheet = { id: "hero_1", name: "Kael", hp: 14 } as Sheet;
    const state = fold([{ kind: "sheet", sheet }, { kind: "sheet", sheet: { ...sheet, hp: 6 } }]);
    expect(state.sheets.hero_1.hp).toBe(6);
  });

  it("lists each handout once in the gallery and the feed", () => {
    const handout = { id: "mapa", kind: "map", title: "Mapa", caption: "", src: "/m.webp" } as const;
    const state = fold([{ kind: "handout", handout }, { kind: "handout", handout }]);
    expect(state.handouts).toHaveLength(1);
    expect(state.feed).toHaveLength(1);
  });

  it("marks each new scene in the feed once, even when a source resends it", () => {
    const scene: TableEvent = { kind: "scene", name: "Encrucijada" };
    const state = fold([scene, { kind: "turn", turn: 1, phase: "collecting" }, scene, { kind: "scene", name: "Puerta" }]);
    expect(state.feed).toMatchObject([
      { kind: "scene", name: "Encrucijada", turn: 0 },
      { kind: "scene", name: "Puerta", turn: 1 },
    ]);
  });
});

describe("recorded game fixture", () => {
  const { events, liveFrom } = recording as Recording;
  const final = fold(events.map(({ event }) => event));

  it("seats the three recorded players with full sheets", () => {
    expect(final.seats.map(({ name }) => name)).toEqual(["Kael", "Sora", "Lyra"]);
    for (const { id } of final.seats) {
      const sheet = final.sheets[id];
      expect(sheet.maxHp).toBeGreaterThan(0);
      expect(sheet.skills.length).toBeGreaterThan(0);
      expect(sheet.abilities.some(({ learned }) => learned)).toBe(true);
      expect(sheet.inventory.weapons.length).toBeGreaterThan(0);
    }
  });

  it("carries narration, player actions, engine rolls and DM handouts in order", () => {
    const kinds = new Set(final.feed.map(({ kind }) => kind));
    expect([...kinds].sort()).toEqual(["action", "handout", "narration", "roll", "scene"]);
    expect(final.scene?.name).toBe("Puerta del Musgo");
    expect(events.map(({ at }) => at)).toEqual(events.map(({ at }) => at).toSorted((a, b) => a - b));
    expect(liveFrom).toBeGreaterThan(0);
    expect(liveFrom).toBeLessThan(events.length);
  });

  it("opens on turn 1's narration and leaves the players' first moves to play live", () => {
    const history = fold(events.slice(0, liveFrom).map(({ event }) => event));
    expect(history.turn).toBe(1);
    expect(history.feed.at(-1)?.kind).toBe("narration");
    expect(history.feed.some(({ kind }) => kind === "action" || kind === "roll")).toBe(false);
  });

  it("gives every sheet a Rango and every weapon its damage and stats", () => {
    for (const { id } of final.seats) {
      const sheet = final.sheets[id];
      expect(sheet.rank).toBe(1);
      for (const weapon of sheet.inventory.weapons) expect(weapon).toMatchObject({ damage: expect.stringMatching(/^\d+d\d+$/), stats: expect.any(Array) });
    }
  });
});
