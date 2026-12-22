import { describe, expect, it, vi } from "vitest";
import { HostedApi, HostedError } from "../src/sources/hosted";
import { RoomsApi, roomClosing, roomPasswordProblem, roomStatus } from "../src/sources/rooms";

const game = "game_" + "b".repeat(32);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Fetcher = ReturnType<typeof vi.fn<(path: string, init: RequestInit) => Promise<Response>>>;
const authorization = (fetcher: Fetcher, call = 0) => new Headers(fetcher.mock.calls[call]![1].headers).get("authorization");

describe("Signed-in tables", () => {
  it("sends the account's Clerk session to list, offer and open tables", async () => {
    const fetcher: Fetcher = vi.fn(async (path: string) => path === "/kits"
      ? reply(200, { kits: [{ id: "canon_demo", title: "Demo" }], models: { director: "d", narrator: "n" } })
      : reply(path === "/games" ? 200 : 404, { rooms: [] }));
    const api = new RoomsApi(async () => "clerk-session", fetcher as unknown as typeof fetch);
    expect((await api.options()).kits).toEqual([{ id: "canon_demo", title: "Demo" }]);
    expect(await api.list()).toEqual([]);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(["/kits", "/games"]);
    expect(authorization(fetcher)).toBe("Bearer clerk-session");
  });

  it("opens a table without sending an empty password, and surfaces the host's reason when it refuses", async () => {
    const fetcher: Fetcher = vi.fn(async () => reply(429, { error: "Ya tenés 3 mesas abiertas.", code: "room_limit" }));
    const api = new RoomsApi(async () => "clerk-session", fetcher as unknown as typeof fetch);
    const refused = await api.open({ size: 3, kit: "canon_demo", password: "" }).catch((cause) => cause);
    expect(refused).toBeInstanceOf(HostedError);
    expect(refused).toMatchObject({ status: 429, code: "room_limit", message: "Ya tenés 3 mesas abiertas." });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ size: 3, kit: "canon_demo" });
  });

  it("at an account's table sends the Clerk session in place of the seat token", async () => {
    const fetcher: Fetcher = vi.fn(async () => reply(200, { phase: "lobby" }));
    const signed = new HostedApi(game, "", fetcher as unknown as typeof fetch, async () => "clerk-session");
    await signed.start("seat-token");
    expect(authorization(fetcher)).toBe("Bearer clerk-session");
    const byLink = new HostedApi(game, "", fetcher as unknown as typeof fetch);
    await byLink.start("seat-token");
    expect(authorization(fetcher, 1)).toBe("Bearer seat-token");
  });

  it("reads a table's state for the lists", () => {
    expect(roomStatus({ phase: "lobby", taken: 1, size: 4, password: false })).toBe("1 de 4 sentados");
    expect(roomStatus({ phase: "waiting", taken: 3, size: 3, password: true })).toBe("En juego · Con contraseña");
  });

  it("closes a listed lobby only if it is still a lobby, and ends a started game outright", async () => {
    const fetcher: Fetcher = vi.fn(async () => reply(200, { phase: "finished" }));
    const api = new RoomsApi(async () => "clerk-session", fetcher as unknown as typeof fetch);
    await api.close({ gameId: "game_a", phase: "lobby" });
    await api.close({ gameId: "game_b", phase: "waiting" });
    expect(fetcher.mock.calls.map(([path, init]) => [path, JSON.parse(String(init.body))])).toEqual([
      ["/games/game_a/close", { phase: "lobby" }],
      ["/games/game_b/close", {}],
    ]);
  });

  it("closes a lobby outright but asks before ending a started game for everyone", () => {
    const kit = { id: "lantern_watch", title: "La guardia del farol" };
    expect(roomClosing({ phase: "lobby", kit })).toEqual({ action: "Cerrar", confirm: null, failure: "No se pudo cerrar la mesa." });
    expect(roomClosing({ phase: "waiting", kit })).toEqual({
      action: "Terminar",
      confirm: { title: "¿Terminar «La guardia del farol»?", message: "La partida queda guardada, pero nadie va a poder seguir jugando." },
      failure: "No se pudo terminar la partida.",
    });
  });

  it("refuses, in Spanish, a password the host could not take", async () => {
    const fetcher: Fetcher = vi.fn();
    const api = new RoomsApi(async () => "clerk-session", fetcher as unknown as typeof fetch);
    await expect(api.open({ size: 2, kit: "lantern_watch", password: "clave 🐉 dragón" })).rejects.toThrow(/emojis/);
    expect(fetcher).not.toHaveBeenCalled();
    expect(roomPasswordProblem("corta")).toMatch(/entre 8 y 128/);
    expect(roomPasswordProblem(" con-espacio")).toMatch(/espacios/);
    expect(roomPasswordProblem("año-de-linterna")).toBeNull();
  });
});
