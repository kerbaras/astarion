import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HostedError } from "../src/sources/hosted";
import { hostedSeatStore, resolveHostedInvite } from "../src/sources/hosted-seat";
import { HostedTable } from "../src/ui/HostedTable";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

const seat = { playerId: "hero_1", name: "Ana", token: "first-token" };

describe("hosted seat storage", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", storage());
    vi.stubGlobal("sessionStorage", storage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("remembers an unclaimed invite for one game, and reads a seat an older Mesa stored", () => {
    hostedSeatStore("first").remember("seat-link");
    expect(hostedSeatStore("first").read()).toEqual({ invite: "seat-link" });
    expect(hostedSeatStore("second").read()).toBeNull();
    localStorage.setItem("/games/second", JSON.stringify({ ...seat, password: "private-table" }));
    expect(hostedSeatStore("second").read()).toEqual(seat);
  });

  it("opens by asking the host which seat this device holds, without a password form", () => {
    const game = "game_" + "a".repeat(32);
    vi.stubGlobal("location", { hash: "", pathname: `/p/${"q".repeat(22)}`, search: "" });
    const page = renderToStaticMarkup(createElement(HostedTable, { gameId: game }));
    expect(page).toContain("Entrando a la mesa");
    expect(page).not.toContain("Contraseña de la mesa");
  });

  it.each([new HostedError(401, "Invalid link"), new HostedError(409, "Seat taken", "seat_taken")])(
    "keeps and returns the saved seat when the server rejects the URL invite (%s)", async (error) => {
      const invitedSeat = vi.fn().mockRejectedValue(error);
      await expect(resolveHostedInvite({ invitedSeat }, "rejected-link", seat)).resolves.toEqual(seat);
      expect(invitedSeat).toHaveBeenCalledWith("rejected-link", undefined);
    },
  );

  it("does not restore a saved seat when the table password is rejected", async () => {
    const error = new HostedError(401, "Wrong password", "invalid_password");
    const invitedSeat = vi.fn().mockRejectedValue(error);
    await expect(resolveHostedInvite({ invitedSeat }, "seat-link", seat)).rejects.toBe(error);
  });

  it("clears only a matching rejected credential", () => {
    const store = hostedSeatStore("first");
    localStorage.setItem("/games/first", JSON.stringify(seat));
    store.clear({ invite: "other-link" });
    store.clear({ ...seat, token: "other-token" });
    expect(store.read()).toEqual(seat);
    store.clear(seat);
    expect(store.read()).toBeNull();
    store.remember("new-link");
    store.clear({ invite: "new-link" });
    expect(store.read()).toBeNull();
  });

  it("forgets a seat an older Mesa kept in tab storage", () => {
    const store = hostedSeatStore("first");
    sessionStorage.setItem("/games/first", JSON.stringify(seat));
    expect(store.read()).toEqual(seat);
    store.clear(seat);
    expect(sessionStorage.getItem("/games/first")).toBeNull();
  });

  it("uses tab storage when local storage access is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("Blocked"); },
      setItem() { throw new Error("Blocked"); },
      removeItem() { throw new Error("Blocked"); },
    });
    const store = hostedSeatStore("first");
    store.remember("seat-link");
    expect(store.read()).toEqual({ invite: "seat-link" });
    store.clear({ invite: "seat-link" });
    expect(store.read()).toBeNull();
  });
});
