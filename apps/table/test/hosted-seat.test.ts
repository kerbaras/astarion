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

  it("remembers a validated unclaimed invite and then the authenticated seat, scoped to one game", () => {
    hostedSeatStore("first").write({ invite: "seat-link" });
    expect(hostedSeatStore("first").read()).toEqual({ invite: "seat-link" });
    hostedSeatStore("first").write(seat);
    vi.stubGlobal("sessionStorage", storage());
    expect(hostedSeatStore("first").read()).toEqual(seat);
    expect(hostedSeatStore("second").read()).toBeNull();
  });

  it("remembers the table password with the credential it unlocked, and forgets only the password", () => {
    hostedSeatStore("first").write(seat, "private-table");
    expect(hostedSeatStore("first").read()).toEqual(seat);
    expect(hostedSeatStore("first").password()).toBe("private-table");
    hostedSeatStore("first").forgetPassword();
    expect(hostedSeatStore("first").read()).toEqual(seat);
    expect(hostedSeatStore("first").password()).toBeNull();
    hostedSeatStore("first").write({ invite: "seat-link" }, "private-table");
    expect(hostedSeatStore("first").password()).toBe("private-table");
    hostedSeatStore("first").clear({ invite: "seat-link" });
    expect(hostedSeatStore("first").password()).toBeNull();
  });

  it("returns a reloaded seat to the table instead of asking for the password again", () => {
    const game = "game_" + "a".repeat(32);
    vi.stubGlobal("location", { hash: "", pathname: `/play/${game}`, search: "" });
    const page = () => renderToStaticMarkup(createElement(HostedTable, { gameId: game }));
    hostedSeatStore(game).write(seat);
    expect(page()).toContain("Contraseña de la mesa");
    hostedSeatStore(game).write(seat, "private-table");
    expect(page()).not.toContain("Contraseña de la mesa");
    expect(page()).toContain("Volviendo a la mesa");
  });

  it.each([new HostedError(401, "Invalid link"), new HostedError(409, "Seat taken", "seat_taken")])(
    "keeps and returns the saved seat when the server rejects the URL invite (%s)", async (error) => {
      const store = hostedSeatStore("first");
      store.write(seat);
      const invitedSeat = vi.fn().mockRejectedValue(error);
      await expect(resolveHostedInvite({ invitedSeat }, "rejected-link", store.read())).resolves.toEqual(seat);
      expect(invitedSeat).toHaveBeenCalledWith("rejected-link", undefined);
      expect(store.read()).toEqual(seat);
    },
  );

  it("does not restore a saved seat when the table password is rejected", async () => {
    const error = new HostedError(401, "Wrong password", "invalid_password");
    const invitedSeat = vi.fn().mockRejectedValue(error);
    await expect(resolveHostedInvite({ invitedSeat }, "seat-link", seat)).rejects.toBe(error);
  });

  it("replaces the saved seat on a new invite and clears only a matching rejected credential", () => {
    const store = hostedSeatStore("first");
    store.write(seat);
    const replacement = { invite: "new-link" };
    store.write(replacement);
    store.clear(seat);
    expect(store.read()).toEqual(replacement);
    store.clear(replacement);
    expect(store.read()).toBeNull();
    store.write(seat);
    store.clear(seat);
    expect(store.read()).toBeNull();
  });

  it("migrates an existing tab seat and does not restore it after rejection", () => {
    const store = hostedSeatStore("first");
    sessionStorage.setItem("/games/first", JSON.stringify(seat));
    expect(store.read()).toEqual(seat);
    store.write(seat);
    expect(sessionStorage.getItem("/games/first")).toBeNull();
    store.clear(seat);
    expect(store.read()).toBeNull();
  });

  it("uses tab storage when local storage access is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("Blocked"); },
      setItem() { throw new Error("Blocked"); },
    });
    const store = hostedSeatStore("first");
    store.write(seat);
    expect(store.read()).toEqual(seat);
    store.clear(seat);
    expect(store.read()).toBeNull();
  });
});
