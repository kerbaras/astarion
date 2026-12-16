import { describe, expect, it } from "vitest";
import type { Sheet, TableEvent } from "../src/protocol/table.ts";
import { keptDie } from "../src/protocol/table.ts";
import { PracticeDm, practiceRequest } from "../src/sources/practice-dm.ts";
import recording from "../public/recordings/puerta-del-musgo.json" with { type: "json" };
import type { Recording } from "../src/sources/recording.ts";

const sheets = new Map<string, Sheet>();
for (const { event } of (recording as Recording).events) if (event.kind === "sheet") sheets.set(event.sheet.id, event.sheet);
const byName = (name: string) => [...sheets.values()].find((sheet) => sheet.name === name)!;

function dm() {
  const events: TableEvent[] = [];
  const practice = new PracticeDm({ emit: (event) => events.push(event), sheet: (id) => sheets.get(id), turn: () => 3, wait: async () => {} });
  return { practice, events };
}

describe("practiceRequest", () => {
  it("adds Rango only when the hero is trained in Percibir", () => {
    const kael = byName("Kael");
    const sora = byName("Sora");
    expect(practiceRequest("r", kael.id, kael)).toMatchObject({ modifier: 0, terms: [{ label: "PER", value: 0 }] });
    expect(practiceRequest("r", sora.id, sora)).toMatchObject({
      modifier: 3,
      terms: [{ label: "PER", value: 2 }, { label: "Rango", value: 1 }],
    });
  });
});

describe("PracticeDm", () => {
  it("judges Kael's untrained Percibir at +0: an 11 fails CD 12", async () => {
    const { practice, events } = dm();
    const kael = byName("Kael");
    await practice.answer({ kind: "action", playerId: kael.id, inputId: "a", turn: 3, text: "Busco huellas." });
    const request = events.find((event) => event.kind === "roll_request")!;
    if (request.kind !== "roll_request") throw new Error("no request");
    // The client claims +1; the DM keeps the modifier it asked for.
    await practice.answer({ kind: "roll", playerId: kael.id, inputId: "b", turn: 3, requestId: request.request.id, sides: 20, rolls: [11], modifier: 1 });
    expect(events.at(-1)).toMatchObject({ kind: "roll", label: "Percibir", total: 11, modifier: 0, dc: 12, success: false, inputId: "b" });
  });

  it("refuses a roll for someone else's request", async () => {
    const { practice, events } = dm();
    await practice.answer({ kind: "action", playerId: byName("Kael").id, inputId: "a", turn: 3, text: "Miro." });
    const request = events.at(-1)!;
    if (request.kind !== "roll_request") throw new Error("no request");
    await practice.answer({ kind: "roll", playerId: byName("Lyra").id, inputId: "b", turn: 3, requestId: request.request.id, sides: 20, rolls: [20], modifier: 0 });
    expect(events.at(-1)).toBe(request);
  });

  it("keeps the higher die with Ventaja and resolves free rolls without a verdict", async () => {
    const { practice, events } = dm();
    await practice.answer({ kind: "roll", playerId: "hero_1", inputId: "c", turn: 3, sides: 20, rolls: [4, 17], modifier: 2, mode: "ventaja" });
    expect(events.at(-1)).toMatchObject({ label: "Tirada libre", total: 19, mode: "ventaja" });
    expect(events.at(-1)).not.toHaveProperty("success");
  });

  it("passes on a natural 20 and fails on a natural 1 whatever the total", async () => {
    const { practice, events } = dm();
    const lyra = byName("Lyra");
    for (const roll of [20, 1]) {
      await practice.answer({ kind: "action", playerId: lyra.id, inputId: `a${roll}`, turn: 3, text: "Miro." });
      const request = events.at(-1)!;
      if (request.kind !== "roll_request") throw new Error("no request");
      await practice.answer({ kind: "roll", playerId: lyra.id, inputId: `r${roll}`, turn: 3, requestId: request.request.id, sides: 20, rolls: [roll], modifier: 0 });
    }
    expect(events.filter((event) => event.kind === "roll").map((event) => event.kind === "roll" && event.success)).toEqual([true, false]);
  });
});

describe("keptDie", () => {
  it("keeps the higher die with Ventaja, the lower with Desventaja, and sums otherwise", () => {
    expect(keptDie([4, 17], "ventaja")).toBe(17);
    expect(keptDie([4, 17], "desventaja")).toBe(4);
    expect(keptDie([4, 2])).toBe(6);
  });
});
