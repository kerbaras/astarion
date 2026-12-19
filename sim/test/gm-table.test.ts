import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { longScene } from "../src/eval-long-scene.js";
import { d20, readTranscript } from "../src/gm-table.js";

const script = (name: string) => fileURLToPath(new URL(`../src/${name}.js`, import.meta.url));
const run = (name: string, ...args: string[]) =>
  execFileSync(process.execPath, ["--no-warnings", script(name), ...args], { encoding: "utf8", env: { ...process.env, OPENAI_API_KEY: "" } });

test("d20 rolls are deterministic per seed and index and stay on the die", () => {
  const rolls = Array.from({ length: 400 }, (_, i) => d20(5142, i));
  assert.deepEqual(rolls, Array.from({ length: 400 }, (_, i) => d20(5142, i)));
  assert.ok(rolls.every((roll) => Number.isInteger(roll) && roll >= 1 && roll <= 20));
  assert.equal(new Set(rolls).size, 20);
});

test("a GM table records the scripted lines, rolls and beats, and derived plans replay through the hosted game", () => {
  const root = mkdtempSync(join(tmpdir(), "gm-table-"));
  const dir = join(root, "table");
  try {
    run("gm-table", "start", dir, "--long-horizon", "--turns", "2");
    const beat = join(root, "beat.json");
    writeFileSync(beat, JSON.stringify({ narration: "Inés levanta la vista del mostrador.", notes: "Opening in registro." }));
    run("gm-table", "narrate", dir, "--file", beat);
    assert.match(run("gm-table", "roll", dir, "--actor", "sora", "--check", "PER (percibir)", "--bonus", "3", "--dc", "12"), /vs CD 12/u);
    run("gm-table", "narrate", dir, "--file", beat);
    assert.throws(() => run("gm-table", "roll", dir, "--actor", "nadie", "--check", "PER", "--bonus", "0", "--dc", "10"));

    const lines = readTranscript(dir);
    assert.deepEqual(lines.map(({ turn, kind }) => `${turn}:${kind}`),
      ["0:gm", "1:player", "1:player", "1:roll", "1:gm", "2:player", "2:player"]);
    assert.deepEqual(lines.flatMap((line) => line.kind === "player" && line.turn === 1 ? [line.text] : []), longScene.scripted[0]);

    const talk = (id: string, actor: string, span: string) => ({ id, actor, kind: "talk", npcId: "ines", span });
    const plans = join(root, "plans.jsonl");
    writeFileSync(plans, JSON.stringify({ turn: 1, plan: { intents: [
      talk("k1", "kael", longScene.scripted[0][0]), talk("s1", "sora", longScene.scripted[0][1]),
    ] } }) + "\n");
    assert.match(run("gm-validate", dir, "--plans", plans), /^1\/1 derived plans accepted/u);

    writeFileSync(plans, JSON.stringify({ turn: 1, plan: { intents: [
      { ...talk("k1", "kael", longScene.scripted[0][0]), dialogueKind: "local_guidance" }, talk("s1", "sora", longScene.scripted[0][1]),
    ] } }) + "\n");
    assert.match(run("gm-validate", dir, "--plans", plans), /^0\/1 derived plans accepted/u);
    const report = JSON.parse(readFileSync(join(dir, "validate-report.json"), "utf8"));
    assert.equal(report.turns[0].fallback, true);
    assert.match(report.rejections[0].feedback, /local_guidance requiere/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
