/// <reference types="node" />
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

function versionFrom(fromPackage: string, name: string): string {
  const fromRequire = createRequire(require.resolve(fromPackage));
  return (fromRequire(`${name}/package.json`) as { version: string }).version;
}

describe("react versions", () => {
  it("resolves the same react-dom as react for every package that loads it", () => {
    const react = (require("react/package.json") as { version: string }).version;
    expect(versionFrom("@clerk/expo", "react-dom")).toBe(react);
    expect(versionFrom("expo", "react-dom")).toBe(react);
  });
});
