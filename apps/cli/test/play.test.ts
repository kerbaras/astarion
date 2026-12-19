import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { characterSheetSchema, d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { d20Canon } from "@astarion/brain";
import type { DmModel, Message, Reply, Tool } from "@astarion/brain";
import { startTextSession, textSnapshot } from "@astarion/brain/text-session";

class Script implements DmModel {
  prompts: { messages: Message[]; tools: readonly Tool[] }[] = [];
  constructor(readonly replies: Reply[]) {}
  async generate(_system: string, messages: readonly Message[], tools: readonly Tool[]) {
    this.prompts.push({ messages: [...messages], tools });
    const reply = this.replies.shift();
    assert.ok(reply, "Unexpected model call");
    return reply;
  }
}

const call = (name: string, args: object): Reply => ({ calls: [{ id: "1", name, args }] });
const say = (text: string): Reply => ({ text });

test("text play reports terminal defeat when reopening a run where Ana lost her solo fight", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-text-defeat-"));
  const path = join(dir, "defeat.sqlite");
  try {
    const log = new SqliteCanonLog(path, d20Ruleset);
    let snapshot: string;
    try {
      const model = new Script([]);
      const { agent, playerId } = startTextSession(log, model, 42);
      const setupContext = { ...agent.context, actor: "arranque" };
      const hero = characterSheetSchema.parse(log.project().party.get(playerId)?.sheet);
      log.record({ type: "set_sheet", playerId, sheet: { ...hero, hp: 1, zone: "cuerpo_a_cuerpo" } }, setupContext);
      log.record({ type: "move_party", locationId: "southern_dungeon" }, setupContext);
      const view = () => d20Canon(log.project(), log.read(), agent.context.sessionId, agent.campaign);
      const turn = async (reply: Reply) => {
        model.replies.push(reply, say("la pelea sigue."));
        await agent.turn({ playerId, mode: "combate", text: "Sigo." }, (_call, result) => assert.equal(result.ok, true));
      };
      await turn(call("start_combat", { participants: [playerId, "queen"] }));
      for (let i = 0; view().combat.active && i < 8; i++) {
        if (view().combat.currentActor === "queen") {
          await turn(call("attack", { attackerId: "queen", targetId: playerId }));
        }
        if (view().combat.active) await turn(call("next_turn", {}));
      }
      assert.equal(view().combat.active, false);
      assert.equal(view().party[0]?.hp, 0);
      assert.equal(view().party[0]?.deathSaves.dead, false);
      snapshot = textSnapshot(log);
    } finally {
      log.close();
    }
    const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
    const play = spawnSync(process.execPath, [cli, "play", "--log", path], {
      encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "unused", OPENAI_API_KEY: "unused" }, input: "Me levanto.\n",
      timeout: 5000,
    });
    assert.equal(play.status, 0, play.stderr);
    assert.match(play.stdout, /^\[derrota\].*La partida terminó/m);
    assert.doesNotMatch(play.stdout, /^Ana>/m);
    assert.equal(play.stdout.trimEnd().split("\n").at(-1), `[estado] ${snapshot}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("the CLI replays canon-demo recorded before runtime pins without changing canon or its projection", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-legacy-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "legacy.sqlite");
  const log = new SqliteCanonLog(path);
  log.close();
  const db = new DatabaseSync(path);
  try {
    const fixture = readFileSync(new URL("../../test/legacy-canon-demo.jsonl", import.meta.url), "utf8");
    const insert = db.prepare("INSERT INTO canon_events (seq, event_json) VALUES (?, ?)");
    for (const [index, line] of fixture.trimEnd().split("\n").entries()) insert.run(index + 1, line);
  } finally {
    db.close();
  }
  const before = readFileSync(path);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "replay", "--log", path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const state = result.stdout.replace(/^\[estado\] /, "");
  assert.equal(createHash("sha256").update(state).digest("hex"),
    "37015cc2229b854ab38359d8854a6ce5883fa05e2f47f8923ec55a719492a699");
  assert.deepEqual(readFileSync(path), before);
});
