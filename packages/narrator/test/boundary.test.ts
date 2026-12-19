import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// The Narrator only sees public text, so it may not depend on canon, the engine or the Game Master team.
const allowed = new Set(["@astarion/sdk", "zod"]);
const root = new URL("../../", import.meta.url);

test("narrator depends only on the shared sdk and zod", () => {
  const { dependencies = {} } = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(Object.keys(dependencies).filter((name) => !allowed.has(name)), []);
});

test("narrator sources import only node builtins, allowed packages and their own files", () => {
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
