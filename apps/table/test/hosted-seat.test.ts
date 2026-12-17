import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedSeatStore } from "../src/sources/hosted-seat";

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

  it("remembers an unclaimed invite and then the authenticated seat, scoped to one game", () => {
    hostedSeatStore("first").write({ invite: "seat-link" });
    expect(hostedSeatStore("first").read()).toEqual({ invite: "seat-link" });
    hostedSeatStore("first").write(seat);
    vi.stubGlobal("sessionStorage", storage());
    expect(hostedSeatStore("first").read()).toEqual(seat);
    expect(hostedSeatStore("second").read()).toBeNull();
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
