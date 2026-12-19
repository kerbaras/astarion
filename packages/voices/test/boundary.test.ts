import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Voices only speak and hear public table text, so they may not depend on canon, the engine or the Game Master team.
const allowed = new Set(["@astarion/narrator", "@astarion/sdk"]);
const root = new URL("../../", import.meta.url);

test("voices depend only on the narrator and the shared sdk", () => {
  const { dependencies = {} } = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(dependencies).filter((name) => !allowed.has(name)), []);
});

test("voices sources import only node builtins, allowed packages and their own files", () => {
  const sources = new URL("src/", root);
  for (const file of readdirSync(sources).filter((name) => name.endsWith(".ts"))) {
    const text = readFileSync(new URL(file, sources), "utf8");
    for (const [, specifier] of text.matchAll(/\bfrom\s+"([^"]+)"/gu)) {
      const ok = specifier.startsWith("node:") || /^\.\/[\w-]+\.js$/u.test(specifier)
        || [...allowed].some((name) => specifier === name || specifier.startsWith(`${name}/`));
      assert.ok(ok, `${file} imports ${specifier}`);
    }
  }
});
