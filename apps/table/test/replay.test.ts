import { describe, expect, it } from "vitest";
import type { TableEvent } from "../src/protocol/table.ts";
import type { Recording } from "../src/sources/recording.ts";
import { ReplaySource } from "../src/sources/replay.ts";
import type { ConnectionStatus } from "../src/sources/source.ts";

const recording: Recording = {
  title: "Prueba",
  source: { kind: "hosted-game-sqlite", file: "game.sqlite" },
  liveFrom: 2,
  events: [
    { at: 0, event: { kind: "scene", name: "Encrucijada" } },
    { at: 1000, event: { kind: "turn", turn: 1, phase: "collecting" } },
    { at: 5000, event: { kind: "narration", id: "dm-1", turn: 1, text: "¿Qué hacen?" } },
    { at: 60000, event: { kind: "narration", id: "dm-2", turn: 1, text: "Silencio." } },
  ],
};

function harness(speed = 1, input = recording) {
  const queue: { ms: number; run: () => void }[] = [];
  const source = new ReplaySource(input, {
    speed,
    maxGapMs: 6000,
    schedule: (run, ms) => {
      queue.push({ ms, run });
      return () => queue.splice(queue.findIndex((item) => item.run === run), 1);
    },
  });
  const events: TableEvent[] = [];
  const statuses: ConnectionStatus[] = [];
  const connected = source.connect({ event: (event) => events.push(event), status: (status) => statuses.push(status) });
  return { source, queue, events, statuses, connected };
}

describe("ReplaySource", () => {
  it("flags preloaded rolls as history without muting rolls streamed during playback", async () => {
    const roll = { kind: "roll" as const, id: "old-roll", turn: 1, playerId: "hero_1",
      label: "Percibir", sides: 20, rolls: [1], modifier: 2, total: 3, dc: 12, success: false };
    const live = { ...roll, id: "new-roll" };
    const { queue, events, connected } = harness(1, {
      ...recording, liveFrom: 1, events: [{ at: 0, event: roll }, { at: 200, event: live }],
    });
    await connected;
    expect(events).toEqual([{ ...roll, snapshot: true }]);
    queue.shift()!.run();
    expect(events.at(-1)).toEqual(live);
  });
  it("loads history at once, then streams the rest with scaled, capped gaps", async () => {
    const { queue, events, statuses, connected } = harness(2);
    await connected;
    expect(events.map(({ kind }) => kind)).toEqual(["scene", "turn"]);
    expect(statuses).toEqual(["replay"]);
    const delays: number[] = [];
    while (queue.length) {
      const { ms, run } = queue.shift()!;
      delays.push(ms);
      run();
    }
    expect(delays).toEqual([2000, 6000]);
    expect(events).toHaveLength(4);
    expect(statuses.at(-1)).toBe("ended");
  });

  it("answers the player through the practice DM, echoing their input ids", async () => {
    const { source, queue, events, connected } = harness();
    await connected;
    const sent = source.send({ kind: "action", playerId: "hero_1", inputId: "in-1", turn: 1, text: "Miro el camino." });
    // The practice DM waits a beat before asking for a roll.
    await new Promise((resolve) => setTimeout(resolve, 0));
    queue.find(({ ms }) => ms === 900)!.run();
    await sent;
    const request = events.find((event) => event.kind === "roll_request");
    expect(events).toContainEqual(expect.objectContaining({ kind: "action", turn: 1, inputId: "in-1", text: "Miro el camino." }));
    expect(request).toMatchObject({ request: { playerId: "hero_1", label: "Percibir", dc: 12, modifier: 0 } });
    await source.send({ kind: "roll", playerId: "hero_1", inputId: "in-2", turn: 1, sides: 20, rolls: [12], modifier: 2, requestId: request?.kind === "roll_request" ? request.request.id : undefined });
    expect(events.at(-1)).toMatchObject({ kind: "roll", inputId: "in-2", modifier: 0, total: 12, success: true });
  });

  it("stops streaming on disconnect", async () => {
    const { source, queue, connected } = harness();
    await connected;
    source.disconnect();
    expect(queue).toHaveLength(0);
  });
});
