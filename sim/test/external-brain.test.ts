import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { DmModel } from "@astarion/dm-agent";
import { externalBrain } from "../src/external-brain.js";

const planTool = { name: "submit_turn_plan", description: "plan", parameters: { type: "object" } };

async function answer(dir: string, id: string, body: string) {
  while (!existsSync(join(dir, `${id}.request.json`))) await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(dir, `${id}.reply.json`), body);
}

test("external brain exchanges plan requests through files and delegates other calls", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "external-brain-")), "brain");
  const delegated: string[] = [];
  const fallback: DmModel = { async generate(system) { delegated.push(system); return { text: "SI" }; } };
  const brain = externalBrain(dir, fallback, { timeoutMs: 5_000, pollMs: 5 });

  assert.deepEqual(await brain.generate("intent check", [{ role: "user", text: "{}" }], []), { text: "SI" });
  assert.deepEqual(delegated, ["intent check"]);

  const plan = { decision: "advance", intents: [] };
  const [reply] = await Promise.all([
    brain.generate("planner", [{ role: "user", text: "{\"turn\":1}" }], [planTool]),
    answer(dir, "0001", JSON.stringify(plan)),
  ]);
  assert.deepEqual(reply.calls, [{ id: "external_1", name: "submit_turn_plan", args: plan }]);
  const request = JSON.parse(readFileSync(join(dir, "0001.request.json"), "utf8"));
  assert.equal(readFileSync(join(dir, request.system), "utf8"), "planner");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, request.tools), "utf8")), [planTool]);
  assert.deepEqual(request.messages, [{ role: "user", text: "{\"turn\":1}" }]);

  const [retry] = await Promise.all([
    brain.generate("planner", [{ role: "user", text: "{\"turn\":1}" }, { role: "user", text: "rechazado" }], [planTool]),
    answer(dir, "0002", "not json"),
  ]);
  assert.deepEqual(retry, { text: "not json", model: "external" });
  assert.equal(readdirSync(dir).filter((name) => name.startsWith("system-")).length, 1);
  assert.deepEqual(readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).event),
    ["request", "reply", "request", "reply"]);
});

test("external brain gives up after its timeout", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "external-brain-")), "brain");
  const brain = externalBrain(dir, { async generate() { return {}; } }, { timeoutMs: 30, pollMs: 5 });
  await assert.rejects(brain.generate("planner", [], [planTool]), /did not answer request 1/u);
});

test("external brain can call another offered tool", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "external-brain-")), "brain");
  const brain = externalBrain(dir, { async generate() { return {}; } }, { timeoutMs: 5_000, pollMs: 5 });
  const recall = { name: "recall_memory", description: "recall", parameters: { type: "object" } };
  const [reply] = await Promise.all([
    brain.generate("planner", [], [planTool, recall]),
    answer(dir, "0001", JSON.stringify({ call: "recall_memory", args: { query: "sello" } })),
  ]);
  assert.deepEqual(reply.calls, [{ id: "external_1", name: "recall_memory", args: { query: "sello" } }]);
});

test("external brain creates its directory lazily and refuses replies left by an earlier run", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "external-brain-")), "brain");
  const brain = externalBrain(dir, { async generate() { return {}; } }, { timeoutMs: 30, pollMs: 5 });
  assert.equal(existsSync(dir), false);
  mkdirSync(dir);
  writeFileSync(join(dir, "game.sqlite"), "");
  writeFileSync(join(dir, "0001.reply.json"), "{}");
  await assert.rejects(brain.generate("planner", [], [planTool]), /earlier run/u);
});

test("external brain shares a directory with other run output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "external-brain-"));
  writeFileSync(join(dir, "game.sqlite"), "");
  const brain = externalBrain(dir, { async generate() { return {}; } }, { timeoutMs: 5_000, pollMs: 5 });
  const [reply] = await Promise.all([brain.generate("planner", [], [planTool]), answer(dir, "0001", "{}")]);
  assert.equal(reply.calls?.[0]?.name, "submit_turn_plan");
});
