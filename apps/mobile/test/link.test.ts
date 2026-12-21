import { describe, expect, it } from "vitest";
import { hostedGameId } from "@astarion/table/sources/hosted";
import { parseTableLink, tableCode } from "../src/table/link";

const code = "mXUgHmf5MXj4ENnyvsufCw";
const legacy = `game_${"3f2a".repeat(8)}`;

describe("parseTableLink", () => {
  it("reads the host, the game and the invite from a shared link", () => {
    expect(parseTableLink(`https://mesa.example/p/${code}/#seat=abc`)).toEqual({
      origin: "https://mesa.example", gameId: hostedGameId(`/p/${code}/`), invite: "abc", recovery: null,
    });
  });

  it("reads a recovery link and ignores any invite beside it", () => {
    expect(parseTableLink(`http://10.0.2.2:8787/play/${legacy}#recovery=xyz&seat=abc`)).toMatchObject({
      origin: "http://10.0.2.2:8787", gameId: legacy, recovery: "xyz", invite: null,
    });
  });

  it("adds https to a link pasted without a scheme", () => {
    expect(parseTableLink(`  mesa.example/p/${code}/  `)?.origin).toBe("https://mesa.example");
  });

  it("rejects text that is not a table link", () => {
    expect(parseTableLink("")).toBeNull();
    expect(parseTableLink("hola")).toBeNull();
    expect(parseTableLink("https://mesa.example/otra/cosa")).toBeNull();
    expect(parseTableLink(`ftp://mesa.example/p/${code}`)).toBeNull();
    expect(parseTableLink("https://mesa.example/p/abc")).toBeNull();
  });
});

describe("tableCode", () => {
  it("names a game by its first four characters", () => {
    expect(tableCode(legacy)).toBe("Mesa 3F2A");
  });
});
