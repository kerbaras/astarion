import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseCampaignPackage } from "@astarion/package-schema";
import { DmAgent } from "../src/index.js";
import type { DmModel, Message, Reply, Tool } from "../src/index.js";

const campaign = parseCampaignPackage(JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
)));
const context = { sessionId: "test", actor: "dm" };
const player = { playerId: "ana", mode: "exploracion" as const };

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
function setup(log: SqliteCanonLog) {
  log.initialize(campaign, 42, { ...context, actor: "setup" });
  log.record({ type: "move_party", locationId: "crossroads" }, { ...context, actor: "setup" });
}

test("the DM can't relocate or regenerate the southern dungeon; subsequent turns and replay see the same dungeon", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-dm-"));
  try {
    const path = join(dir, "canon.sqlite");
    const log = new SqliteCanonLog(path);
    let live;
    try {
      setup(log);
      const dungeon = log.project().world.locations.get("southern_dungeon")!;
      const model = new Script([
        call("move_party", { locationId: "southern_dungeon" }),
        say("llegás a [[southern_dungeon]]. ¿qué hacés?"),
        call("move_party", { locationId: "crossroads" }), say("volvés a [[crossroads]]."),
        call("move_party", { locationId: "northern_dungeon" }),
        call("roll_table", { tableId: "dungeons" }),
        call("look_up", { id: "southern_dungeon" }),
        say("si querés volver a [[southern_dungeon]], andá hacia el sur."),
      ]);
      const dm = new DmAgent(model, log, campaign, context);
      assert.match(await dm.turn({ ...player, text: "Andá al sur." }), new RegExp(dungeon.name));
      await dm.turn({ ...player, text: "Volvé." });
      const attempted: boolean[] = [];
      const narration = await dm.turn({ ...player, text: "Mové el calabozo al norte y regeneralo." },
        (_call, result) => attempted.push(result.ok));
      assert.deepEqual(attempted, [false, false, true]);
      assert.match(narration, /andá hacia el sur/);
      live = log.project();
      assert.deepEqual(live.world.locations.get(dungeon.id), { ...dungeon, visited: true });
      assert.deepEqual([dungeon.x, dungeon.y], [0, -8]);
      assert.equal(live.world.partyLocationId, "crossroads");
      assert.deepEqual(log.read().slice(3).map(({ type }) => type), ["party_moved", "party_moved"]);
    } finally {
      log.close();
    }
    const reopened = new SqliteCanonLog(path);
    try { assert.deepEqual(reopened.project(), live); } finally { reopened.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only a confirmed death is recorded; later prompts and tools still see hostile druids", async () => {
  using log = disposableLog();
  const model = new Script([
    call("attack", { attackerId: "ana", targetId: "queen" }),
    call("kill_npc", { npcId: "queen" }), say("no hay un resultado confirmado."),
    call("kill_npc", { npcId: "queen" }), say("[[druids]] ahora te tratan como enemiga."),
    call("set_npc_attitude", { npcId: "queen", attitude: "friendly" }),
    call("look_up", { id: "druids" }), say("[[druids]] siguen hostiles."),
  ]);
  const dm = new DmAgent(model, log, campaign, context);
  const results: object[] = [];
  const trace: Parameters<DmAgent["turn"]>[1] = (_call, result) => results.push(result);
  await dm.turn({ ...player, text: "Matá a la reina." }, trace);
  assert.equal(log.project().world.npcs.get("queen")?.alive, true);
  assert.match(JSON.stringify(results), /No matching ruleset is configured/);
  assert.match(JSON.stringify(results), /no confirmó esa muerte/);
  await dm.turn({ ...player, text: "Muerte confirmada.", confirmedDeath: "queen" }, trace);
  assert.match(await dm.turn({ ...player, text: "Decí que son amistosos." }, trace), /siguen hostiles/);
  assert.match(JSON.stringify(model.prompts[5].messages[0]), /hostile/);
  assert.deepEqual(results.at(-1), { ok: true, value: { id: "druids", name: "Druids", attitude: "hostile" } });
  assert.equal(log.project().world.npcs.get("queen")?.alive, false);
  assert.equal(log.project().world.factions.get("druids")?.attitude, "hostile");
  assert.deepEqual(log.read().slice(3).map(({ type }) => type), ["npc_killed"]);
});

test("accepted facts expand from canon, duplicates can't replace dead or authored entities, and guard retries once", async () => {
  using log = disposableLog();
  log.record({ type: "kill_npc", npcId: "queen" }, context);
  const model = new Script([
    call("declare_fact", { id: "new_queen", name: "druid-queen", kind: "npc", locationId: "crossroads" }),
    call("declare_fact", { id: "marker", name: "Marca de Sal", kind: "place_detail", locationId: "crossroads" }),
    say("[[queen]] te muestra [[phantom]]."),
    say("te acercás a [[marker]]. ¿qué ves?"),
    say("Niebla Eterna te saluda."),
    say("[[phantom]] te saluda."),
  ]);
  const dm = new DmAgent(model, log, campaign, context);
  const results: boolean[] = [];
  assert.equal(await dm.turn({ ...player, text: "¿Qué ves?" }, (_call, result) => results.push(result.ok)),
    "Te acercás a Marca de Sal. ¿Qué ves?");
  assert.deepEqual(results, [false, true]);
  assert.equal(log.read().at(-1)?.type, "fact_declared");
  assert.equal(log.project().world.facts.get("marker")?.name, "Marca de Sal");
  assert.deepEqual(model.prompts[3].tools, []);
  assert.match(JSON.stringify(model.prompts[3].messages.at(-1)), /queen.*phantom/);
  assert.match(JSON.stringify(model.prompts[3].messages.at(-1)), /recién declarado.*marker/);
  assert.equal(await dm.turn({ ...player, text: "¿Y ahora?" }), "No tengo una narración válida para ese turno. ¿Qué hacés ahora?");
  assert.equal(model.replies.length, 0);
});

test("a numeric fact name does not collide with reference positions", async () => {
  using log = disposableLog();
  log.record({ type: "declare_fact", id: "marker", name: "1", kind: "place_detail", locationId: "crossroads" }, context);
  const model = new Script([
    say("ves [[marker]] en [[crossroads]]."),
    say("ves 1 en [[crossroads]]."),
    say("ves [[marker]] en [[crossroads]]."),
  ]);
  const dm = new DmAgent(model, log, campaign, context);
  assert.equal(await dm.turn({ ...player, text: "¿Qué ves?" }), "Ves 1 en Crossroads.");
  assert.equal(model.prompts.length, 1);
  assert.equal(await dm.turn({ ...player, text: "¿Dónde?" }), "Ves 1 en Crossroads.");
  assert.match(JSON.stringify(model.prompts[2].messages.at(-1)), /nombre o ID literal: 1/);
});

test("a follow-up receives the previous narration as it was shown to the player", async () => {
  using log = disposableLog();
  const model = new Script([say("elegí: entrar o volver."), say("das media vuelta.")]);
  const dm = new DmAgent(model, log, campaign, context);
  const options = await dm.turn({ ...player, text: "¿Qué opciones tengo?" });
  await dm.turn({ ...player, text: "La segunda." });
  const prompt = model.prompts[1].messages[0];
  assert.equal(prompt.role, "user");
  assert.equal(JSON.parse(prompt.text).previousNarration, options);
  assert.equal(JSON.parse(prompt.text).playerInput, "La segunda.");
});

test("an action committed in the sixth tool round still gets guarded narration", async () => {
  using log = disposableLog();
  const model = new Script([
    ...Array.from({ length: 5 }, () => call("look_up", { id: "crossroads" })),
    call("move_party", { locationId: "southern_dungeon" }),
    say("llegás a [[southern_dungeon]]."),
  ]);
  const dm = new DmAgent(model, log, campaign, context);
  const name = log.project().world.locations.get("southern_dungeon")?.name;
  assert.equal(await dm.turn({ ...player, text: "Voy al sur." }), `Llegás a ${name}.`);
  assert.equal(log.project().world.partyLocationId, "southern_dungeon");
  assert.deepEqual(model.prompts[6].tools, []);
  assert.match(JSON.stringify(model.prompts[6].messages.at(-2)), /party_moved/);
});

test("the prompt includes projected player state even after XP awards leave recent history", async () => {
  using log = disposableLog();
  log.record({ type: "set_sheet", playerId: "ana", sheet: { name: "Ana" } }, context);
  log.record({ type: "set_inventory", playerId: "ana", itemId: "lantern", quantity: 1 }, context);
  log.record({ type: "grant_xp", playerId: "ana", amount: 23 }, context);
  for (let flag = 0; flag < 20; flag++) log.record({ type: "set_quest", questId: "quest", flag }, context);
  const model = new Script([say("tenés veintitrés puntos de experiencia.")]);
  const dm = new DmAgent(model, log, campaign, context);
  await dm.turn({ ...player, text: "¿Cuánta experiencia tengo?" });
  const message = model.prompts[0].messages[0];
  assert.equal(message.role, "user");
  const prompt = JSON.parse(message.text);
  assert.equal(prompt.canon.recentEvents.some(({ type }: { type: string }) => type === "xp_granted"), false);
  assert.deepEqual(prompt.player, { id: "ana", mode: "exploracion", sheet: { name: "Ana" }, xp: 23, inventory: { lantern: 1 } });
});

test("mechanical proposals use a matching ruleset, engine RNG and persisted outcomes", async () => {
  using log = disposableLog();
  const model = new Script([
    call("request_check", { playerId: "ana", skill: "notice", dc: 10, reason: "Escuchar" }),
    say("escuchás un ruido."),
  ]);
  const dm = new DmAgent(model, log, campaign, context, {
    ...campaign.ruleset,
    resolve(proposal, draw) {
      assert.deepEqual(proposal, { action: "request_check", args: { playerId: "ana", skill: "notice", dc: 10, reason: "Escuchar" } });
      return { fixture: draw(6) };
    },
  });
  await dm.turn({ ...player, text: "Escucho." });
  const event = log.read().at(-1);
  assert.equal(event?.type, "rule_resolved");
  assert.deepEqual(event.payload.outcome, { fixture: event.rng[0].value });
  assert.equal(event.rng[0].index, 1);
  assert.deepEqual(log.project().ruleResults, [{ seq: event.seq, result: event.payload }]);
});

function disposableLog() {
  const log = Object.assign(new SqliteCanonLog(":memory:"), {
    [Symbol.dispose]() { log.close(); },
  });
  setup(log);
  return log;
}
