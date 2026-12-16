import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { replay, rngDice } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import { characterSheetSchema, createMonster, d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { AttackOutcome, Combatant, D20Outcome } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseCampaignPackage } from "@astarion/package-schema";
import { resolveD20Tool } from "../src/d20.js";
import { guardNarration, leavesCheckUnresolved } from "../src/guard.js";
import { d20Canon, DmAgent } from "../src/index.js";
import type { DmModel, Message, Reply, Tool } from "../src/index.js";
import { withActionIntentCheck } from "../src/model.js";
import type { ActionIntent } from "../src/model.js";
import { startTextSession, textSnapshot } from "../src/text-session.js";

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
  assert.deepEqual(results.at(-1), { ok: true, value: { id: "druids", name: "Druidas", attitude: "hostile" } });
  assert.equal(log.project().world.npcs.get("queen")?.alive, false);
  assert.equal(log.project().world.factions.get("druids")?.attitude, "hostile");
  assert.deepEqual(log.read().slice(3).map(({ type }) => type), ["npc_killed", "scene_set"]);
});

test("accepted facts expand from canon, duplicates can't replace dead or authored entities, and guard retries once", async () => {
  using log = disposableLog();
  log.record({ type: "kill_npc", npcId: "queen" }, context);
  const model = new Script([
    call("declare_fact", { id: "new_queen", name: "reina-druida", kind: "npc", locationId: "crossroads" }),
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
  assert.equal(await dm.turn({ ...player, text: "¿Qué ves?" }), "Ves 1 en Encrucijada.");
  assert.equal(model.prompts.length, 1);
  assert.equal(await dm.turn({ ...player, text: "¿Dónde?" }), "Ves 1 en Encrucijada.");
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

test("a separate narrator gets confirmed tool results without provider history or tools", async () => {
  using log = disposableLog();
  const brain = new Script([
    { ...call("move_party", { locationId: "southern_dungeon" }), providerData: { reasoning: "private trace" } },
    say("llegás a [[southern_dungeon]]."),
  ]);
  const narrator = new Script([say("llegás a [[never_recorded]]."), say("llegás a [[southern_dungeon]].")]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, campaign, context);
  const name = log.project().world.locations.get("southern_dungeon")?.name;
  assert.equal(await dm.turn({ ...player, text: "Voy al sur." }), `Llegás a ${name}.`);
  assert.equal(log.project().world.partyLocationId, "southern_dungeon");
  assert.equal(brain.prompts.length, 2);
  assert.ok(brain.prompts.every(({ tools }) => tools.some(({ name }) => name === "move_party")));
  assert.equal(narrator.prompts.length, 2);
  for (const { messages, tools } of narrator.prompts) {
    assert.deepEqual(tools, []);
    assert.deepEqual(messages.map(({ role }) => role), ["user"]);
    assert.match(JSON.stringify(messages), /party_moved/);
    assert.doesNotMatch(JSON.stringify(messages), /private trace/);
  }
  assert.match(JSON.stringify(narrator.prompts[1].messages), /Reescribí la narración/);
});

test("when the narrator fails during repair, the brain can rewrite without foreign provider history", async () => {
  using log = disposableLog();
  const brain = new Script([
    { ...call("move_party", { locationId: "southern_dungeon" }), providerData: { brain: true } },
    say("llegás a [[southern_dungeon]]."),
    say("llegás a [[southern_dungeon]]."),
  ]);
  let attempts = 0;
  const narrator = { async generate() {
    if (attempts++) throw new Error("Narrator unavailable");
    return { text: "llegás a [[never_recorded]].", providerData: { foreign: true } };
  } };
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, campaign, context);
  const name = log.project().world.locations.get("southern_dungeon")?.name;
  assert.equal(await dm.turn({ ...player, text: "Voy al sur." }), `Llegás a ${name}.`);
  const retry = JSON.stringify(brain.prompts[2].messages);
  assert.match(retry, /"brain":true/);
  assert.match(retry, /never_recorded/);
  assert.doesNotMatch(retry, /"foreign":true/);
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
    resolve(proposal, dice) {
      assert.deepEqual(proposal, { action: "request_check", args: { playerId: "ana", skill: "notice", dc: 10, reason: "Escuchar" } });
      return { fixture: dice.roll({ roller: "engine", label: "fixture", count: 1, sides: 6, terms: [] }).total };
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

const d20Campaign = { ...campaign, ruleset: { id: d20Ruleset.id, version: d20Ruleset.version } };

test("shared persuasion stalls escalate in fiction and bring the threat into canon after a DM restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-stall-"));
  const path = join(dir, "canon.sqlite");
  let log = new SqliteCanonLog(path);
  t.after(() => {
    log.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const brain = new Script([]);
  const narrated = new Script([]);
  const model = Object.assign(brain, { narrator: narrated });
  let { agent, playerId } = startTextSession(log, model, 42);
  const actions = [{ playerId, text: "Intento negociar sin amenazar. ¿Alguien nos responde?" }];
  const dungeon = log.project(d20Ruleset).world.locations.get("southern_dungeon")!;
  const queen = campaign.npcs.find(({ id }) => id === "queen")!;
  const persuade = async (opening: string, lead = "", repeatedLead?: string) => {
    const draft = `[[${playerId}]] ${opening}, y su tono sereno rebaja la tensión en el grupo.`;
    brain.replies.push(
      call("request_check", { playerId, skill: "persuadir", dc: 1, reason: "Pedir una tregua" }),
      say(draft),
    );
    if (repeatedLead) narrated.replies.push(say(`${draft} ${repeatedLead}`));
    narrated.replies.push(say(`${draft}${lead && ` ${lead}`}`));
    const prose = await agent.turn({ actions });
    assert.equal(narrated.replies.length, 0);
    return prose;
  };
  assert.ok(!(await persuade("ofrece una tregua")).includes(dungeon.name));
  assert.ok(!(await persuade("baja su arma")).includes(dungeon.name));
  const hookLine = `un ruido de ramas se oye desde el sendero a [[${dungeon.id}]].`;
  const hook = await persuade("pide permiso para hablar", hookLine);
  assert.match(JSON.stringify(narrated.prompts.at(-1)?.messages), /gancho/iu);
  assert.ok(hook.includes(dungeon.name), hook);
  assert.ok(!(await persuade("guarda su arma")).includes(dungeon.name));
  assert.ok(!(await persuade("levanta las manos vacías")).includes(dungeon.name));
  log.close();
  log = new SqliteCanonLog(path);
  ({ agent } = startTextSession(log, model, 42));
  const next = await persuade("ofrece conversar", `el sendero a [[${dungeon.id}]] está despejado; pueden seguirlo.`, hookLine);
  assert.match(JSON.stringify(narrated.prompts.at(-1)?.messages), /próximo paso/iu);
  assert.match(JSON.stringify(narrated.prompts.at(-1)?.messages), /repite una frase del último avance/iu);
  assert.ok(next.includes(dungeon.name), next);
  assert.doesNotMatch(next, /ruido de ramas/iu);
  assert.equal(log.project(d20Ruleset).world.npcs.get(queen.id)?.locationId, dungeon.id);
  await persuade("se queda a la espera");
  await persuade("se hace a un lado");
  const arrival = await persuade("retrocede despacio", `en [[crossroads]], [[${queen.id}]] se planta ante el grupo.`);
  const narrationInput = narrated.prompts.at(-1)?.messages[0];
  assert.equal(narrationInput?.role, "user");
  const narratorContext = JSON.parse(narrationInput.text) as { input?: string }[];
  const arrivalCanon = JSON.parse(narratorContext[0].input!);
  assert.equal(arrivalCanon.canon.npcs.find(({ id }: { id: string }) => id === queen.id).locationId, "crossroads");
  assert.deepEqual(arrivalCanon.canon.exploration.encounterTargets, [{ id: queen.id, name: queen.name }]);
  assert.ok(narratorContext.some(({ input }) => input?.includes("npc_arrived")));
  assert.ok(arrival.includes(queen.name), arrival);
  assert.doesNotMatch(arrival, /sendero.*está despejado|ruido de ramas/iu);
  const projection = log.project(d20Ruleset);
  const checks = projection.ruleResults.flatMap(({ result }) => result.action === "check" ? [result.outcome] : []);
  assert.equal(checks.length, 9);
  assert.ok(checks.slice(0, 6).every((check) => (check as { success: boolean }).success));
  assert.equal(projection.world.partyLocationId, "crossroads");
  assert.equal(projection.world.npcs.get(queen.id)?.locationId, projection.world.partyLocationId);
  assert.equal(d20Canon(projection, log.read(), agent.context.sessionId, agent.campaign).combat.active, false);
});

test("successive pacing rounds can both require the same origin correction", async () => {
  using log = Object.assign(new SqliteCanonLog(":memory:"), { [Symbol.dispose]() { log.close(); } });
  const brain = new Script([]);
  const narrator = new Script([]);
  const { agent, playerId } = startTextSession(log, Object.assign(brain, { narrator }), 42);
  const actions = [{ playerId, text: "Me quedo donde estoy." }];
  const context = agent.context;
  const playPacedRound = async (reaction: string, freshLead: string) => {
    for (let index = 0; index < 2; index++) log.record({ type: "record_stalled_exploration" }, context);
    const invalid = say(`[[${playerId}]] llega a [[southern_dungeon]].`);
    brain.replies.push(invalid);
    const correction = `el grupo sigue en [[crossroads]]. [[${playerId}]] ${reaction}. ${freshLead}`;
    narrator.replies.push(invalid, say(correction), say(correction), say(correction));
    const result = await agent.turn({ actions });
    narrator.replies.length = 0;
    return result;
  };
  assert.match(await playPacedRound("escucha", "un crujido se oye sobre el camino a [[southern_dungeon]]."),
    /^El grupo sigue en Encrucijada\..*un crujido/iu);
  assert.match(await playPacedRound("aguarda", "el sendero hacia [[southern_dungeon]] queda al sur."),
    /^El grupo sigue en Encrucijada\..*sendero.*queda al sur/iu);
});

test("successive origin corrections cannot repeat the same narration body", async () => {
  using log = Object.assign(new SqliteCanonLog(":memory:"), { [Symbol.dispose]() { log.close(); } });
  const brain = new Script([]);
  const narrator = new Script([]);
  const { agent, playerId } = startTextSession(log, Object.assign(brain, { narrator }), 42);
  const actions = [{ playerId, text: "Me quedo donde estoy." }];
  const invalid = say(`[[${playerId}]] llega a [[southern_dungeon]].`);
  const correction = "el grupo sigue en [[crossroads]].";
  const repeated = say(`${correction} [[${playerId}]] escucha el viento entre las ramas. las hojas secas rozan las piedras.`);
  const fresh = say(`${correction} [[${playerId}]] observa motas de polvo girando sobre el sendero.`);
  brain.replies.push(invalid, invalid);
  narrator.replies.push(invalid, repeated);
  assert.match(await agent.turn({ actions }), /escucha el viento/iu);
  narrator.replies.push(invalid, repeated, fresh);
  assert.match(await agent.turn({ actions }), /^El grupo sigue en Encrucijada\..*motas de polvo/iu);
});

test("text play provisions a solo d20 hero who can check, fight and replay the run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-text-"));
  const path = join(dir, "play.sqlite");
  try {
    let live: string;
    const log = new SqliteCanonLog(path);
    try {
      const model = new Script([]);
      const { agent, playerId } = startTextSession(log, model, 24);
      const initial = log.project(d20Ruleset);
      assert.deepEqual(initial.run.ruleset, d20Campaign.ruleset);
      assert.equal(initial.world.partyLocationId, "crossroads");
      assert.equal(characterSheetSchema.parse(initial.party.get(playerId)?.sheet).job, "guerrero");
      const view = () => d20Canon(log.project(d20Ruleset), log.read(), agent.context.sessionId, agent.campaign);
      const turn = async (...replies: Reply[]) => {
        model.replies.push(...replies, say("seguís adelante."));
        const results: boolean[] = [];
        await agent.turn({ playerId, mode: view().combat.active ? "combate" : "exploracion", text: "Sigo." },
          (_call, result) => results.push(result.ok));
        assert.deepEqual(results, replies.map(() => true));
      };
      await turn(call("request_check", { playerId, skill: "percibir", dc: 12, reason: "Buscar el sendero" }));
      await turn(call("move_party", { locationId: "southern_dungeon" }));
      await turn(call("start_combat", { participants: [playerId, "queen"] }));
      for (let i = 0; view().combat.active && i < 30; i++) {
        const { combat, party: [hero] } = view();
        assert.ok(hero);
        if (combat.currentActor === playerId) {
          if (hero.zone !== "cuerpo_a_cuerpo") {
            await turn(call("combat_move", { actorId: playerId, action: "step", targetZone: "cuerpo_a_cuerpo" }));
          }
          await turn(call("attack", { attackerId: playerId, targetId: "queen" }));
        } else if (hero.zone === "cuerpo_a_cuerpo") {
          await turn(call("attack", { attackerId: "queen", targetId: playerId }));
        }
        if (view().combat.active) await turn(call("next_turn", {}));
      }
      const final = log.project(d20Ruleset);
      assert.ok(final.ruleResults.some(({ result }) => result.action === "check"));
      assert.equal(view().combat.active, false);
      assert.equal(final.world.npcs.get("queen")?.alive, false);
      assert.equal(final.world.factions.get("druids")?.attitude, "hostile");
      live = textSnapshot(log);
    } finally {
      log.close();
    }
    const reopened = new SqliteCanonLog(path);
    try {
      assert.equal(textSnapshot(reopened), live);
      startTextSession(reopened, new Script([]), 1);
      assert.equal(textSnapshot(reopened), live);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test("a solo combat opening guards the prose and narrates the recorded move", async () => {
  using log = disposableD20Log();
  const model = new Script([]);
  const { agent, playerId } = startTextSession(log, model, 42);
  const hero = characterSheetSchema.parse(log.project().party.get(playerId)?.sheet);
  log.record({ type: "set_sheet", playerId, sheet: { ...hero, zone: "cerca" } }, agent.context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, agent.context);
  model.replies.push(
    call("start_combat", { participants: [playerId, "queen"] }),
    call("next_turn", {}),
    call("combat_move", { actorId: playerId, action: "step", targetZone: "lejos" }),
    say("la [[queen]] da un paso atrás. el eco del acero llena la sala."),
  );
  const accepted: string[] = [];
  const narration = await agent.turn({ playerId, mode: "exploracion", text: "Desafío a la reina y me alejo." },
    (tool, result) => {
      assert.ok(result.ok, result.ok ? undefined : result.error);
      accepted.push(tool.name);
    });
  assert.deepEqual(accepted, ["start_combat", "next_turn", "combat_move"]);
  assert.equal(narration, "Te alejás. El eco del acero llena la sala.");
});

test("a solo combat opening preserves the recorded arrival and exploration prose", async () => {
  using log = disposableD20Log();
  const model = new Script([]);
  const { agent, playerId } = startTextSession(log, model, 42);
  model.replies.push(
    call("move_party", { locationId: "southern_dungeon" }),
    call("start_combat", { participants: [playerId, "queen"] }),
    say("avanzás entre las raíces húmedas. la [[queen]] avanza hacia vos. avanzás un poco y la [[queen]] avanza de nuevo. la reina te observa en silencio."),
  );
  const accepted: string[] = [];
  const narration = await agent.turn({ playerId, mode: "exploracion", text: "Avanzo hacia el calabozo y desafío a la reina." },
    (tool, result) => {
      assert.ok(result.ok, result.ok ? undefined : result.error);
      accepted.push(tool.name);
    });
  assert.deepEqual(accepted, ["move_party", "start_combat"]);
  assert.equal(narration, "Llegás a Puerta del Musgo. Avanzás entre las raíces húmedas. La reina te observa en silencio.");
});

test("Social seed 43: circling Bóveda de Raíces doesn't send the party to Encrucijada and back", async () => {
  using log = disposableD20Log();
  const script = new Script([
    call("move_party", { locationId: "crossroads" }),
    say("[[ana]] se mantiene alerta."),
    call("move_party", { locationId: "southern_dungeon" }),
    say("[[ana]] observa la pared."),
    call("move_party", { locationId: "crossroads" }),
    say("[[ana]] guía al grupo de vuelta a [[crossroads]]."),
  ]);
  const checked: object[] = [];
  const model = withActionIntentCheck({
    generate(system, messages, tools) {
      if (system.startsWith("Comprobá si el grupo pidió viajar")) {
        const message = messages[0];
        assert.equal(message.role, "user");
        checked.push(JSON.parse(message.text));
        return Promise.resolve(say(checked.length === 1 ? "NO" : "SI"));
      }
      return script.generate(system, messages, tools);
    },
  });
  const { agent, playerId } = startTextSession(log, model, 43);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, agent.context);
  assert.equal(log.project().world.locations.get("southern_dungeon")?.name, "Bóveda de Raíces");
  const before = log.read().length;
  const jaz = "Si nadie sale, yo me sumo a la idea de Inés de rodear la Bóveda de Raíces, capaz encontramos algo más accesible por el otro lado. ¿Les parece si vamos todos juntos hacia el norte para darle la vuelta?";
  await agent.turn({ actions: [{ playerId, text: jaz }] });
  const flank = await agent.turn({ actions: [{ playerId, text: "Vamos en silencio por el flanco norte de la bóveda." }] });
  assert.deepEqual(log.read().slice(before).filter(({ type }) => type === "party_moved"), []);
  assert.equal(log.project().world.partyLocationId, "southern_dungeon");
  await agent.turn({ actions: [{ playerId, text: "Volvamos todos a Encrucijada." }] });
  assert.equal(log.project().world.partyLocationId, "crossroads");
  assert.deepEqual(checked, [
    { from: { id: "southern_dungeon", name: "Bóveda de Raíces", x: 0, y: -8 },
      to: { id: "crossroads", name: "Encrucijada", x: 0, y: 0 }, partySize: 1, declarations: [jaz] },
    { from: { id: "southern_dungeon", name: "Bóveda de Raíces", x: 0, y: -8 },
      to: { id: "crossroads", name: "Encrucijada", x: 0, y: 0 }, partySize: 1,
      declarations: ["Volvamos todos a Encrucijada."], previousNarration: flank },
  ]);
});

test("a lone hero's direction-only travel moves the party", async () => {
  using log = disposableD20Log();
  const script = new Script([
    call("move_party", { locationId: "southern_dungeon" }),
    say("llegás a [[southern_dungeon]]."),
  ]);
  const model = withActionIntentCheck({
    generate(system, messages, tools) {
      if (system.startsWith("Comprobá si el grupo pidió viajar")) {
        const message = messages[0];
        assert.equal(message.role, "user");
        const { partySize, declarations } = JSON.parse(message.text);
        return Promise.resolve(say(partySize === 1 && declarations[0] === "Voy al sur."
          && system.includes("Si partySize es 1, el movimiento de ese héroe es el de todo el grupo.") ? "SI" : "NO"));
      }
      return script.generate(system, messages, tools);
    },
  });
  const { agent, playerId } = startTextSession(log, model, 43);
  await agent.turn({ playerId, mode: "exploracion", text: "Voy al sur." });
  assert.equal(log.read().at(-1)?.type, "party_moved");
  assert.equal(log.project().world.partyLocationId, "southern_dungeon");
});

test("accepting the DM's prior travel offer moves the party to the offered destination", async () => {
  using log = disposableD20Log();
  const script = new Script([
    say("[[ana]] ve el sendero. ¿van hacia [[southern_dungeon]]?"),
    call("move_party", { locationId: "southern_dungeon" }),
    say("[[ana]] guía al grupo a [[southern_dungeon]]."),
  ]);
  let offer: string;
  const model = withActionIntentCheck({
    generate(system, messages, tools) {
      if (system.startsWith("Comprobá si el grupo pidió viajar")) {
        const message = messages[0];
        assert.equal(message.role, "user");
        const { to, declarations, previousNarration } = JSON.parse(message.text);
        return Promise.resolve(say(previousNarration === offer && declarations[0] === "Sí, vamos."
          && to.id === "southern_dungeon" && system.includes("si el grupo acepta") ? "SI" : "NO"));
      }
      return script.generate(system, messages, tools);
    },
  });
  const { agent, playerId } = startTextSession(log, model, 43);
  offer = await agent.turn({ actions: [{ playerId, text: "¿A dónde podemos ir?" }] });
  assert.match(offer, /¿Van hacia Bóveda de Raíces\?/);
  assert.equal(log.project().world.partyLocationId, "crossroads");
  await agent.turn({ actions: [{ playerId, text: "Sí, vamos." }] });
  assert.equal(log.read().at(-1)?.type, "party_moved");
  assert.equal(log.project().world.partyLocationId, "southern_dungeon");
});

test("the DM cannot append canon after solo defeat, even within the same tool reply", async () => {
  using log = disposableD20Log();
  const model = new Script([]);
  const { agent, playerId } = startTextSession(log, model, 42);
  const hero = characterSheetSchema.parse(log.project().party.get(playerId)?.sheet);
  log.record({ type: "set_sheet", playerId, sheet: { ...hero, hp: 1, zone: "cuerpo_a_cuerpo" } }, agent.context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, agent.context);
  model.replies.push(
    call("request_check", { playerId, skill: "percibir", dc: 12, reason: "Escuchar" }),
    call("start_combat", { participants: [playerId, "queen"] }),
    call("next_turn", {}),
    say("la pelea empieza."),
  );
  await agent.turn({ playerId, mode: "exploracion", text: "Escucho y desafío a la reina." },
    (_call, result) => assert.equal(result.ok, true));
  const attack = { id: "attack", name: "attack", args: { attackerId: "queen", targetId: playerId } };
  const retreat = { id: "retreat", name: "move_party", args: { locationId: "crossroads" } };
  model.replies.push(
    { calls: [attack, retreat] },
    call("advance_beat", { beatId: "gate" }),
    call("look_up", { id: "queen" }),
    say("la pelea terminó."),
  );
  const results: boolean[] = [];
  let defeatSeq: number | undefined;
  await agent.turn({ playerId, mode: "combate", text: "Que responda la reina." }, (tool, result) => {
    results.push(result.ok);
    if (tool.name === "attack") defeatSeq = log.project().seq;
    if (!result.ok) assert.match(result.error, /terminó en derrota/);
  });
  assert.deepEqual(results, [true, false, false, true]);
  const state = log.project();
  assert.equal(state.party.get(playerId)?.sheet.hp, 0);
  assert.deepEqual(state.sessions.get(agent.context.sessionId)?.initiative, []);
  assert.equal(state.world.partyLocationId, "southern_dungeon");
  assert.equal(state.seq, defeatSeq);
});

test("legacy text logs can be replayed but are not silently converted for d20 play", () => {
  const log = new SqliteCanonLog(":memory:");
  try {
    setup(log);
    log.record({ type: "set_sheet", playerId: "ana", sheet: { name: "Ana" } }, context);
    const legacy = textSnapshot(log);
    assert.throws(() => startTextSession(log, new Script([]), 42), /no usa esta versión de d20/);
    assert.equal(textSnapshot(log), legacy);
  } finally {
    log.close();
  }
});

test("text restore uses the pinned package rather than today's package with the same campaign id", () => {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  try {
    const pinned = { ...d20Campaign, title: "El Portal Original", toneNotes: ["Un tono antiguo"] };
    log.initialize(pinned, 42, { sessionId: "texto", actor: "arranque" });
    const { agent } = startTextSession(log, new Script([]), 42);
    assert.deepEqual(agent.campaign, pinned);
  } finally {
    log.close();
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
    "1a063537d707dc5263f15e2df00e2aa6b9f556dec76b23ae638952312a5033df");
  assert.deepEqual(readFileSync(path), before);
});

test("text play refuses a d20 sim log without appending any text setup events", () => {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  try {
    const setupContext = { sessionId: "sim", actor: "setup" };
    log.initialize(d20Campaign, 42, setupContext);
    log.record({ type: "move_party", locationId: "crossroads" }, setupContext);
    const original = log.read();
    const snapshot = textSnapshot(log);
    assert.throws(() => startTextSession(log, new Script([]), 42), /no pertenece a una partida de texto/);
    assert.deepEqual(log.read(), original);
    assert.equal(textSnapshot(log), snapshot);
  } finally {
    log.close();
  }
});

test("d20 checks, turns and lethal attacks survive SQLite replay and apply the faction consequence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-d20-dm-"));
  const path = join(dir, "fight.sqlite");
  let log = new SqliteCanonLog(path, d20Ruleset);
  try {
    log.initialize(d20Campaign, 42, context);
    log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
    const created = d20Ruleset.resolve({
      kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
      stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
      trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
      consumables: { pocion_vida: 1, pocion_mana: 0 },
    }, rngDice(() => assert.fail("Character creation does not roll")));
    assert.equal(created.kind, "character_created");
    log.record({ type: "set_sheet", playerId: "ana", sheet: { ...created.character, zone: "cuerpo_a_cuerpo" } }, context);
    const model = new Script([
      call("request_check", { playerId: "ana", skill: "percibir", dc: 12, reason: "Escuchar" }),
      say("escuchás con atención."),
      call("start_combat", { participants: ["ana", "queen"] }),
      say("te preparás para defenderte."),
    ]);
    const run = async (model: Script, results: boolean[] = []) => {
      await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn(
        { ...player, mode: "combate", text: "Sigo." }, (_call, result) => results.push(result.ok),
      );
      assert.equal(model.replies.length, 0);
    };
    const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
    await run(new Script(model.replies.splice(0, 2)));
    const check = log.read().at(-1);
    assert.equal(check?.type, "rule_resolved");
    assert.equal(check.payload.action, "check");
    assert.equal(check.rng[0].bound, 20);
    await run(model);
    const beforeRestart = { state: log.project(), canon: view() };
    assert.equal(beforeRestart.canon.combat.active, true);
    assert.equal(beforeRestart.canon.combat.monsters[0]?.hp, 60);
    assert.equal(beforeRestart.canon.combat.currentActor, beforeRestart.canon.combat.initiative[0]);
    log.close();
    log = new SqliteCanonLog(path, d20Ruleset);
    assert.deepEqual({ state: log.project(), canon: view() }, beforeRestart);

    // Let the monster resolve an attack on the engine, then use and persist a real consumable.
    if (view().combat.currentActor !== "queen") await run(new Script([call("next_turn", {}), say("le toca atacar.")]));
    await run(new Script([
      call("attack", { attackerId: "queen", targetId: "ana" }), call("next_turn", {}), say("vuelve tu turno."),
    ]));
    const skillsBefore = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
    const rejects: boolean[] = [];
    const itemTurn = new Script([
      call("use_item", { actorId: "ana", itemId: "pocion_vida" }),
      call("attack", { attackerId: "ana", targetId: "queen" }),
      call("move_party", { locationId: "crossroads" }),
      say("guardás el frasco vacío."),
    ]);
    await run(itemTurn, rejects);
    assert.deepEqual(rejects, [true, false, false]);
    const { abilities, ...prompted } = JSON.parse((itemTurn.prompts[0].messages[0] as { text: string }).text).canon.party[0];
    assert.deepEqual(prompted, skillsBefore);
    assert.ok(abilities.some(({ id }: { id: string }) => id === "atacar"));
    assert.equal(view().party[0]?.inventory.consumables.pocion_vida, 0);

    for (let attempt = 0; view().combat.active && attempt < 20; attempt++) {
      const results: boolean[] = [];
      await run(new Script([
        call("next_turn", {}), call("next_turn", {}),
        call("attack", { attackerId: "ana", targetId: "queen" }), say("blandís tu arma."),
      ]), results);
      assert.deepEqual(results, [true, true, true]);
    }
    const final = log.project();
    assert.equal(view().combat.active, false);
    assert.equal(view().combat.monsters[0]?.hp, 0);
    assert.equal(final.world.npcs.get("queen")?.alive, false);
    assert.equal(final.world.factions.get("druids")?.attitude, "hostile");
    assert.equal(final.party.get("ana")?.xp, 25);
    assert.equal(final.party.get("ana")?.sheet.xp, 0);
    assert.equal(final.party.get("ana")?.inventory.get("coins"), 1);
    assert.equal(view().party[0]?.xp, 25);
    assert.equal(view().party[0]?.inventory.coins, 1);
    assert.equal(log.read().filter(({ type }) => type === "npc_killed").length, 1);
    assert.deepEqual(replay(log.read(), d20Ruleset), final);
    using reopened = disposableD20Log(path);
    assert.deepEqual(reopened.project(), final);
  } finally {
    log.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("d20 rejects invalid or empty combat tools without changing canon", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "crossroads" }, context);
  const before = log.read();
  const model = new Script([
    call("next_turn", {}),
    call("start_combat", { participants: ["queen", "phantom"] }),
    call("request_check", { playerId: "ana", stat: "PER", dc: 12, reason: "Escuchar" }),
    call("apply_damage", { targetId: "queen", amount: 100 }),
    say("todavía no hay combate."),
  ]);
  const results: object[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn(
    { ...player, text: "Empecemos." }, (_call, result) => results.push(result),
  );
  assert.match(JSON.stringify(results), /No hay combate activo.*no está vivo en la ubicación actual.*No hay ficha d20.*Herramienta desconocida/);
  assert.deepEqual(log.read(), before);
  assert.equal(model.prompts[0].tools.some(({ name }) => name === "apply_damage"), false);
});

function disposableD20Log(path = ":memory:") {
  const log = Object.assign(new SqliteCanonLog(path, d20Ruleset), { [Symbol.dispose]() { log.close(); } });
  return log;
}

function setCanonWriteFault(path: string, eventType: string | null) {
  const db = new DatabaseSync(path);
  try {
    db.exec("DROP TRIGGER IF EXISTS inject_write_failure");
    if (eventType) {
      db.exec(`CREATE TRIGGER inject_write_failure BEFORE INSERT ON canon_events
        WHEN json_extract(NEW.event_json, '$.type') = '${eventType}'
        BEGIN SELECT RAISE(ABORT, 'injected canon write failure'); END`);
    }
  } finally {
    db.close();
  }
}

test("a short rest rolls back if the healed sheet cannot be saved", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-rest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "canon.sqlite");
  const rest = () => new Script([call("rest", { playerId: "ana", restKind: "corto" }), say("descansás.")]);
  const turn = { ...player, text: "Tomo un descanso corto." };
  {
    using log = disposableD20Log(path);
    const { agent } = startTextSession(log, rest(), 42);
    const sheet = characterSheetSchema.parse(log.project().party.get(player.playerId)?.sheet);
    log.record({ type: "set_sheet", playerId: player.playerId, sheet: { ...sheet, hp: 1 } }, agent.context);
    setCanonWriteFault(path, "sheet_set");
    await agent.turn(turn, (_call, result) => assert.match(JSON.stringify(result), /injected canon write failure/));
  }
  using reopened = disposableD20Log(path);
  assert.equal(resolvedRule(reopened, "rest"), undefined);
  assert.equal(characterSheetSchema.parse(reopened.project().party.get(player.playerId)?.sheet).hp, 1);
  setCanonWriteFault(path, null);
  const { agent } = startTextSession(reopened, rest(), 42);
  await agent.turn(turn, (_call, result) => assert.equal(result.ok, true));
  assert.ok(characterSheetSchema.parse(reopened.project().party.get(player.playerId)?.sheet).hp > 1);
});

test("a shared round does not start pending combat after reaching a terminal scene", async () => {
  using log = disposableD20Log();
  const terminalCampaign = structuredClone(d20Campaign);
  const gate = terminalCampaign.spine.acts.flatMap(({ chapters }) => chapters.flatMap(({ beats }) => beats))
    .find(({ id }) => id === "gate")!;
  gate.entryConditions = [];
  log.initialize(terminalCampaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  log.record({ type: "set_sheet", playerId: "ana", sheet: created.character }, context);
  const model = new Script([
    { calls: [
      { id: "combat", name: "start_combat", args: { participants: ["ana", "queen"] } },
      { id: "gate", name: "advance_beat", args: { beatId: "gate" } },
    ] },
    say("[[ana]] llega al final de la aventura."),
  ]);
  const accepted: string[] = [];
  const narration = await new DmAgent(model, log, terminalCampaign, context, d20Ruleset)
    .turn({ actions: [{ playerId: "ana", text: "Avanzo al hito final." }] }, (tool, result) => {
      if (result.ok) accepted.push(tool.name);
    });
  assert.equal(narration, "Ana llega al final de la aventura.");
  assert.deepEqual(accepted, ["advance_beat"]);
  const state = log.project();
  assert.equal(state.sessions.get(context.sessionId)?.sceneId, "gate");
  assert.equal(d20Canon(state, log.read(), context.sessionId, terminalCampaign).combat.active, false);
});

test("a standing hero can help a living downed ally take a short rest outside combat", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const ana = created.character;
  const downed = { ...ana, id: "beto", name: "Beto", hp: 0, mp: 0, caido: true,
    deathSaves: { ...ana.deathSaves, failures: 1 } };
  const standing = { ...ana, id: "lena", name: "Lena" };
  const dead = { ...downed, id: "ivan", name: "Iván", deathSaves: { ...downed.deathSaves, failures: 3, dead: true } };
  for (const sheet of [ana, downed, standing, dead]) {
    log.record({ type: "set_sheet", playerId: sheet.id, sheet }, context);
  }
  const model = new Script([
    call("rest", { playerId: standing.id, restKind: "corto" }),
    call("rest", { playerId: dead.id, restKind: "corto" }),
    call("rest", { playerId: downed.id, restKind: "largo" }),
    call("rest", { playerId: downed.id, restKind: "corto" }),
    say("tu aliado se recupera con un descanso corto."),
  ]);
  const accepted: boolean[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, text: "Ayudo a descansar a mi aliado." }, (_call, result) => accepted.push(result.ok));
  assert.deepEqual(accepted, [false, false, false, true]);
  const state = log.project();
  const rested = characterSheetSchema.parse(state.party.get(downed.id)?.sheet);
  assert.equal(rested.hp, Math.floor(downed.maxHp / 2));
  assert.equal(rested.mp, Math.floor(downed.maxMp / 2));
  assert.equal(rested.caido, false);
  assert.deepEqual(rested.deathSaves, ana.deathSaves);
  assert.deepEqual(state.party.get(standing.id)?.sheet, standing);
  assert.deepEqual(state.party.get(dead.id)?.sheet, dead);
});

test("a managed combat turn waits for the current hero's action and advances once", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  log.record({ type: "set_sheet", playerId: "ana", sheet: created.character }, context);
  await new DmAgent(new Script([
    call("start_combat", { participants: ["ana", "queen"] }), say("empieza el combate."),
  ]), log, d20Campaign, context, d20Ruleset).turn({ ...player, text: "Empieza la pelea." });
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  if (view().combat.currentActor !== "ana") {
    await new DmAgent(new Script([call("next_turn", {}), say("te toca.")]), log, d20Campaign, context, d20Ruleset)
      .turn({ ...player, text: "Pasá." });
  }
  const model = new Script([
    say("observás con cuidado."),
    call("request_check", { playerId: "ana", skill: "percibir", dc: 12, reason: "Mirar" }),
    say("examinás a tu adversaria."),
  ]);
  const calls: string[] = [];
  const result = await new DmAgent(model, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, text: "¿Veo algo?", autoAdvanceCombat: true }, (call, result) => {
      assert.equal(result.ok, true);
      calls.push(call.name);
    });
  assert.deepEqual(calls, ["request_check", "next_turn"]);
  assert.equal(model.prompts[0].tools.some(({ name }) => name === "next_turn"), false);
  assert.equal(view().combat.currentActor, "queen");
  const check = log.read().find((event) => event.type === "rule_resolved" && event.payload.action === "check");
  assert.equal(check?.type, "rule_resolved");
  assert.equal(result, `${(check.payload.outcome as { success: boolean }).success ? "Superás" : "No superás"} la prueba. Examinás a tu adversaria.`);
});

test("combat Ayuda uses the helper's action but leaves their move and resets next round", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const heroes = [
    created.character, { ...created.character, id: "beto", name: "Beto" }, { ...created.character, id: "lena", name: "Lena" },
  ];
  for (const sheet of heroes) log.record({ type: "set_sheet", playerId: sheet.id, sheet }, context);
  const queen = createMonster("E", { id: "queen", name: "Reina Druida" });
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    ...heroes.map(({ id, stats }) => ({ id, isPlayer: true, agi: stats.AGI })),
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] } }, context);
  log.record({ type: "start_combat", order: [...heroes.map(({ id }) => id), queen.id]
    .map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: heroes[0] } } }, context);

  const check = (playerId: string, helpedBy: string) => call("request_check",
    { playerId, helpedBy, stat: "FUE", dc: 12, reason: "empujar la roca" });
  const next = () => call("next_turn", {});
  const turn = async (playerId: string, text: string, ...replies: Reply[]) => {
    const dm = new DmAgent(new Script([...replies, say("el combate continúa.")]), log, d20Campaign, context, d20Ruleset);
    const results: (true | string)[] = [];
    await dm.turn({ playerId, text, mode: "combate" }, (_call, result) => results.push(result.ok || result.error));
    return results;
  };
  assert.deepEqual(await turn("ana", "Esquivo.", call("dodge", { actorId: "ana" }), next()), [true, true]);
  assert.deepEqual(await turn("beto", "Empujo la roca con ayuda.", check("beto", "ana"), check("beto", "lena"), next()),
    ["No le queda una acción para ayudar: ana", true, true]);
  const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(combat.currentActor, "lena");
  assert.equal(combat.actionsRemaining, 0);
  assert.equal(combat.actionSpentHelping, true);
  assert.equal(combat.movementUsed, false);
  assert.deepEqual(await turn("lena", "Esquivo y me alejo.", call("dodge", { actorId: "lena" }),
    call("combat_move", { actorId: "lena", action: "step", targetZone: "lejos" }), next(), next()),
  ["No le quedan acciones en este turno", true, true, true]);
  assert.deepEqual(await turn("ana", "Empujo la roca con Lena.", check("ana", "lena")), [true]);
});

test("a stun after combat Ayuda costs the helper an additional action", () => {
  using log = queenAtRange();
  const ana = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  const helper = { ...ana, id: "lena", name: "Lena" };
  log.record({ type: "set_sheet", playerId: helper.id, sheet: helper }, context);
  log.record({ type: "join_combat", id: helper.id, initiative: -2 }, context);
  const run = (name: "request_check" | "next_turn" | "dodge", args: object = {}) => {
    const events = log.read();
    return resolveD20Tool(name, args, events, replay(events), d20Campaign, context.sessionId,
      (command) => log.record(command, context));
  };
  const help = () => run("request_check", { playerId: "ana", helpedBy: helper.id, stat: "FUE", dc: 12, reason: "empujar la roca" });
  const remaining = () => {
    const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
    assert.equal(combat.currentActor, helper.id);
    return combat.actionsRemaining;
  };

  assert.equal(help().event.type, "rule_resolved");
  run("next_turn");
  log.record({
    type: "set_sheet", playerId: helper.id,
    sheet: { ...helper, conditions: [{ kind: "aturdido", sourceId: "queen" }] },
  }, context);
  run("next_turn");
  assert.equal(remaining(), 0);
  assert.deepEqual(characterSheetSchema.parse(log.project().party.get(helper.id)?.sheet).conditions, []);
  run("next_turn");
  assert.throws(help, /No le queda una acción para ayudar/);
  run("next_turn");
  run("next_turn");
  assert.equal(remaining(), 0);
  assert.throws(() => run("dodge", { actorId: helper.id }), /No le quedan acciones/);
  run("next_turn");
  run("next_turn");
  run("next_turn");
  assert.equal(remaining(), 1);
});

test("an automatic downed turn narrates only the recorded death save and advances", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const ana = created.character;
  const beto = {
    ...ana, id: "beto", name: "Beto", hp: 0, caido: true,
    deathSaves: { ...ana.deathSaves, failures: 1 },
  };
  for (const sheet of [ana, beto]) log.record({ type: "set_sheet", playerId: sheet.id, sheet }, context);
  const queen = createMonster("E", { id: "queen", name: "Reina Druida" });
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: ana.id, isPlayer: true, agi: ana.stats.AGI },
    { id: beto.id, isPlayer: true, agi: beto.stats.AGI },
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] } }, context);
  log.record({ type: "start_combat", order: [ana.id, beto.id, queen.id].map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: ana } } }, context);
  const model = new Script([
    call("request_check", { playerId: "ana", skill: "percibir", dc: 12, reason: "Mirar" }),
    say("mirás con atención."),
    say("la [[queen]] se abalanza sobre [[ana]], pero sus ataques no logran encontrar el blanco. el hombre yace en el suelo, incapaz de moverse tras los ataques, y ella observa qué hacer. el hombre yace en el suelo, incapaz de moverse o luchar mientras su vida se desvanece y el turno pasa a la siguiente persona. la magia que intentó canalizar se disipa sin efecto alguno. el guerrero logra estabilizarse por un momento. el eco queda suspendido en la sala."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const turn = { mode: "combate", autoAdvanceCombat: true } as const;
  await dm.turn({ ...turn, playerId: ana.id, text: "¿Qué veo?" });
  const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  const narration = await dm.turn({ ...turn, playerId: beto.id, text: "Estoy caído." });
  assert.equal(combat.currentActor, "beto");
  assert.equal(combat.deathSave?.failures, 2);
  assert.equal(combat.deathSave?.deathWarning, true);
  assert.equal(narration, `Beto falla la tirada de salvación contra la muerte (sacó ${combat.deathSave?.roll}). Lleva 0 éxitos y 2 fallos. Ojo: un fallo más sería mortal.`);
  assert.equal(model.prompts.length, 2);
  const next = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat;
  assert.equal(next.currentActor, queen.id);
  assert.equal(next.deathSave, null);
});

test("d20 repairs narration in a tool-free editor and still validates the result", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  const model = new Script([
    say("La Reina Druida está ahí."),
    say("Ves a [[desconocido]]."),
    say("Ves a [[desconocido]]."),
    say("El sendero queda al sur."),
  ]);
  const before = log.read();
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, text: "¿Dónde está el sendero?" });
  assert.equal(narration, "El sendero queda al sur.");
  assert.deepEqual(model.prompts[2].tools, []);
  assert.deepEqual(model.prompts[3].tools, []);
  assert.match(JSON.stringify(model.prompts[3].messages), /Referencia desconocida o muerta: desconocido/);
  assert.deepEqual(log.read(), before);
});

test("d20 narration can reference heroes whose IDs are also Spanish words", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "mira", name: "Mira", job: "sanador",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "maza",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  log.record({ type: "set_sheet", playerId: "mira", sheet: created.character }, context);
  const model = new Script([say("mira el sendero con [[mira]].")]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, text: "¿Quién te acompaña?" });
  assert.equal(narration, "Mira el sendero con Mira.");
});

test("d20 guard rejects lowercase literal hero names, hero IDs, and misgendered job titles", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  for (const [id, name, job, gender, startingWeapon] of [
    ["hero_1", "Mira", "sanador", "femenino", "maza"],
    ["hero_2", "Tomás", "guerrero", "masculino", "mandoble"],
    ["hero_3", "Lena", "mago", "femenino", "baston"],
  ] as const) {
    const created = d20Ruleset.resolve({
      kind: "create_character", id, name, job, gender,
      stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
      trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon,
    }, rngDice(() => assert.fail("Character creation does not roll")));
    assert.equal(created.kind, "character_created");
    log.record({ type: "set_sheet", playerId: id, sheet: created.character }, context);
  }
  const model = new Script([
    say("tomás y lena avanzan junto a el sanador y hero_1."),
    say("[[hero_2]] y [[hero_3]] avanzan junto a la sanadora [[hero_1]] en [[crossroads]]."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({ playerId: "hero_1", mode: "exploracion", text: "Avanzamos." });
  assert.equal(narration, "Tomás y Lena avanzan junto a la sanadora Mira en Encrucijada.");
  const retryFeedback = (model.prompts[1].messages.at(-1) as { text: string }).text;
  assert.match(retryFeedback, /Tomás/);
  assert.match(retryFeedback, /Lena/);
  assert.match(retryFeedback, /hero_1/);
  assert.match(retryFeedback, /sanadora/);
});

test("guardNarration checks gender per named hero, allows NPC job titles, and validates neutral heroes", () => {
  const mixed = new Map([
    ["hero_1", { id: "hero_1", name: "Mira", job: "sanador" as const, gender: "femenino" as const, allowLiteralName: true }],
    ["hero_2", { id: "hero_2", name: "Beto", job: "sanador" as const, gender: "masculino" as const }],
    ["hero_3", { id: "hero_3", name: "Ana", job: "guerrero" as const, gender: "femenino" as const }],
    ["npc_1", { id: "npc_1", name: "Galdor" }],
  ]);
  const badPaired = guardNarration("el sanador [[hero_1]] cura a [[hero_2]].", mixed, new Set());
  assert.match(badPaired.error ?? "", /hero_1.*sanadora/);

  const okNpc = guardNarration("un guerrero del bosque y el guerrero [[npc_1]] saludan a [[hero_3]].", mixed, new Set());
  assert.deepEqual(okNpc, { text: "Un guerrero del bosque y el guerrero Galdor saludan a Ana." });

  const okClause = guardNarration("cuando cae el sanador, [[hero_1]] corre a ayudarlo.", mixed, new Set());
  assert.deepEqual(okClause, { text: "Cuando cae el sanador, Mira corre a ayudarlo." });

  const neutral = new Map([
    ["hero_1", { id: "hero_1", name: "Alex", job: "sanador" as const, gender: "neutro" as const }],
  ]);
  const badNeutralMasc = guardNarration("el sanador avanza en silencio.", neutral, new Set());
  assert.match(badNeutralMasc.error ?? "", /sanadore/);

  const badNeutralFem = guardNarration("la sanadora [[hero_1]] prepara la maza.", neutral, new Set());
  assert.match(badNeutralFem.error ?? "", /sanadore/);

  const okNeutral = guardNarration("[[hero_1]] avanza en silencio.", neutral, new Set());
  assert.deepEqual(okNeutral, { text: "Alex avanza en silencio." });
});

test("d20 boss spreads multi-attacks across standing heroes in its zone", async () => {
  const bossCampaign = parseCampaignPackage({
    ...d20Campaign,
    encounters: [...d20Campaign.encounters, {
      id: "queen_boss", name: "Reina Druida",
      statBlocks: [{ id: "queen", name: "Reina Druida", rank: "E", isBoss: true, zone: "cuerpo_a_cuerpo" }],
    }],
  });
  using log = disposableD20Log();
  log.initialize(bossCampaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  for (const [id, name] of [["ana", "Ana"], ["luis", "Luis"]] as const) {
    const created = d20Ruleset.resolve({
      kind: "create_character", id, name, job: "guerrero",
      stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
      trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
    }, rngDice(() => assert.fail("Character creation does not roll")));
    assert.equal(created.kind, "character_created");
    log.record({ type: "set_sheet", playerId: id, sheet: { ...created.character, zone: "cuerpo_a_cuerpo" } }, context);
  }
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, bossCampaign);
  const run = async (model: Script, results: boolean[] = []) => {
    await new DmAgent(model, log, bossCampaign, context, d20Ruleset).turn(
      { ...player, mode: "combate", text: "Sigo." }, (_call, result) => results.push(result.ok),
    );
    assert.equal(model.replies.length, 0);
  };
  await run(new Script([call("start_combat", { participants: ["ana", "luis", "queen"] }), say("empieza el combate.")]));
  for (let i = 0; i < 3 && view().combat.currentActor !== "queen"; i++) {
    await run(new Script([call("next_turn", {}), say("sigue el turno.")]));
  }
  assert.equal(view().combat.currentActor, "queen");
  const results: boolean[] = [];
  await run(new Script([
    call("attack", { attackerId: "queen", targetId: "ana" }),
    call("attack", { attackerId: "queen", targetId: "ana" }), // rejected: luis is standing in zone
    call("attack", { attackerId: "queen", targetId: "luis" }),
    call("attack", { attackerId: "queen", targetId: "ana" }), // allowed once all standing heroes were targeted
    say("la reina barre a ambos guerreros."),
  ]), results);
  assert.deepEqual(results, [true, false, true, true]);
});

function queenAtRange(
  heroZone: "cerca" | "cuerpo_a_cuerpo" | "lejos" = "cerca", queenZone: typeof heroZone = heroZone, seed = 42, queenHp?: number,
  caster: boolean | "mago" = false, path?: string, name = caster ? "Mira" : "Ana",
) {
  const log = disposableD20Log(path);
  log.initialize(d20Campaign, seed, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name, job: caster === "mago" ? caster : caster ? "sanador" : "guerrero",
    stats: caster === "mago" ? { FUE: -1, AGI: 2, PER: 1, INT: 3, VIT: 0 }
      : caster ? { FUE: -1, AGI: 0, PER: 2, INT: 3, VIT: 1 } : { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: caster === "mago" ? ["saber_arcano", "investigar", "percibir"]
      : caster ? ["medicina", "persuadir", "percibir"] : ["atletismo", "percibir", "supervivencia"],
    startingWeapon: caster === "mago" ? "baston" : caster ? "maza" : "mandoble",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const hero = { ...created.character, zone: heroZone, hp: created.character.hp - (caster === true ? 5 : 0) };
  const queen = {
    ...createMonster("E", { id: "queen", name: "Reina Druida", isBoss: true, zone: queenZone }),
    ...(queenHp && { hp: queenHp }),
  };
  log.record({ type: "set_sheet", playerId: hero.id, sheet: hero }, context);
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: hero.id, isPlayer: true, agi: hero.stats.AGI },
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] } }, context);
  log.record({ type: "start_combat", order: [hero.id, queen.id].map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: hero } } }, context);
  return log;
}

for (const isBoss of [true, false]) {
  test(`the hosted ${isBoss ? "boss" : "monster"} turn replay targets standing Lena instead of downed Tomás`, async (t) => {
    using log = disposableD20Log();
    log.initialize(d20Campaign, 42, context);
    log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
    const created = d20Ruleset.resolve({
      kind: "create_character", id: "lena", name: "Lena", job: "mago",
      stats: { FUE: -1, AGI: 2, PER: 1, VIT: 0, INT: 3 },
      trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston",
    }, rngDice(() => assert.fail("Character creation does not roll")));
    assert.equal(created.kind, "character_created");
    const lena = { ...created.character, zone: "cuerpo_a_cuerpo" as const };
    const queen = createMonster("E", { id: "queen", name: "Reina Druida", isBoss, zone: "cuerpo_a_cuerpo" });
    for (const [id, name] of [["tomas", "Tomás"], ["mira", "Mira"]] as const) {
      log.record({ type: "set_sheet", playerId: id, sheet: { ...lena, id, name, hp: 0, caido: true } }, context);
    }
    log.record({ type: "set_sheet", playerId: lena.id, sheet: lena }, context);
    log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      ...["tomas", "mira", "lena"].map((id) => ({ id, isPlayer: true, agi: lena.stats.AGI })),
      { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
    ] } }, context);
    log.record({ type: "start_combat", order: ["tomas", "mira", "queen", "lena"].map((id, i) => ({ id, initiative: -i })) }, context);
    for (let turn = 0; turn < 3; turn++) log.record({ type: "next_turn" }, context);
    log.record({
      type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "monster", sheet: queen } },
    }, context);
    const dm = new DmAgent(new Script([
      call("attack", { attackerId: "queen", targetId: "tomas" }),
      say("la reina se prepara."),
    ]), log, d20Campaign, context, d20Ruleset);

    const narration = await dm.turn({
      playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
    });
    const events = log.read();
    const targets = events.flatMap((event) => {
      if (event.type !== "rule_resolved" || event.payload.action !== "attack") return [];
      return [(event.payload.outcome as { targetId: string }).targetId];
    });
    assert.ok(targets.length > 0);
    assert.deepEqual([...new Set(targets)], ["lena"]);
    assert.match(narration, /Reina Druida ataca a Lena/);
    const projected = replay(events, d20Ruleset);
    assert.equal(characterSheetSchema.parse(projected.party.get("tomas")?.sheet).hp, 0);
    t.diagnostic(narration);
  });
}

test("a hero in cerca can approach and use embestida after the Queen retreats to cerca", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const script = new Script([
    call("next_turn", {}),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cerca" }),
    call("next_turn", {}),
    say("la reina retrocede."),
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    call("use_skill", { actorId: "ana", skillId: "embestida", targetId: "queen" }),
    say("te acercás a la reina."),
  ]);
  const dm = new DmAgent(script, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso el turno." });
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(view().party[0].zone, "cerca");
  assert.equal(view().combat.monsters[0].zone, "cerca");
  const successes: boolean[] = [];
  await dm.turn(
    { ...player, mode: "combate", text: "Me acerco a la reina y uso embestida." },
    (_, result) => successes.push(result.ok),
  );
  assert.deepEqual(successes, [true, true]);
  const { combat, party } = view();
  assert.equal(party[0].zone, "cuerpo_a_cuerpo");
  assert.equal(combat.monsters[0].zone, "cerca");
});

test("the Queen can close on a retreated archer at lejos and attack on her following turn", async () => {
  for (const queenZone of ["cerca", "cuerpo_a_cuerpo"] as const) {
    using log = queenAtRange("cerca", queenZone);
    const ana = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
    log.record({ type: "set_sheet", playerId: "ana", sheet: { ...ana, weapon: "arco" } }, context);
    const dm = new DmAgent(new Script([
      call("combat_move", { actorId: "ana", action: "step", targetZone: "lejos" }),
      call("next_turn", {}),
      say("te alejás."),
      ...(queenZone === "cerca" ? [
        call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" }),
        call("attack", { attackerId: "queen", targetId: "ana" }),
      ] : []),
      say("la reina se acerca."),
      call("attack", { attackerId: "ana", targetId: "queen" }),
      call("next_turn", {}),
      say("disparás una flecha."),
      say("la reina ataca."),
    ]), log, d20Campaign, context, d20Ruleset);
    const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
    const bossTurn = { playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina." } as const;
    await dm.turn({ ...player, mode: "combate", text: "Retrocedo a lejos." });
    const closingCalls: [string, boolean][] = [];
    await dm.turn(bossTurn, (call, result) => closingCalls.push([call.name, result.ok]));
    assert.deepEqual(closingCalls, queenZone === "cerca"
      ? [["combat_move", true], ["attack", false], ["next_turn", true]]
      : [["combat_move", true], ["next_turn", true]]);
    assert.equal(view().party[0].zone, "lejos");
    assert.equal(view().party[0].hp, ana.hp);
    assert.equal(view().combat.monsters[0].zone, "cuerpo_a_cuerpo");
    assert.deepEqual(view().combat.engagements, [["queen", "ana"]]);
    await dm.turn({ ...player, mode: "combate", text: "Disparo mi arco sin moverme." },
      (_, result) => assert.equal(result.ok, true));
    const hp = view().party[0].hp;
    assert.match(await dm.turn(bossTurn), /le causa \d+ puntos de daño/);
    assert.ok(view().party[0].hp < hp);
  }
});

for (const zone of ["cuerpo_a_cuerpo", "lejos"] as const) {
  test(`a hero engaged by the Queen retreats safely from ${zone}`, async () => {
    using log = queenAtRange(zone, "cerca");
    const script = new Script([
      call("next_turn", {}),
      call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" }),
      call("next_turn", {}),
      say("la reina se acerca."),
    ]);
    const dm = new DmAgent(script, log, d20Campaign, context, d20Ruleset);
    const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
    await dm.turn({ ...player, mode: "combate", text: "Paso." });
    assert.equal(view().combat.currentActor, "ana");
    assert.deepEqual(view().combat.engagements, [["queen", "ana"]]);
    assert.equal(view().party[0].zone, zone);
    const moves: boolean[] = [];
    const narration = await dm.turn({
      ...player, mode: "combate", text: "Retrocedo.", autoAdvanceCombat: true,
    }, (tool, result) => { if (tool.name === "combat_move") moves.push(result.ok); });
    if (zone === "lejos") {
      assert.equal(view().party[0].zone, "lejos");
      assert.deepEqual(view().combat.engagements, [["queen", "ana"]]);
      assert.deepEqual(moves, []);
      assert.match(narration, /no podés retroceder más/i);
    } else {
      assert.equal(view().party[0].zone, "cerca");
      assert.deepEqual(view().combat.engagements, []);
      assert.deepEqual(moves, [true]);
    }
  });
}

for (const [turn, declaration, proposal, recap] of [
  ["T3", "¡Vámonos todos para Encrucijada de una, no se queden boludeando!",
    call("move_party", { locationId: "crossroads" }), "el combate sigue abierto y el grupo todavía no puede volver a [[crossroads]]."],
  ["T6", "¡Me mando a correr hacia Encrucijada, ni da quedarse a pelear contra eso!",
    call("combat_move", { actorId: "ana", action: "step", targetZone: "lejos" }), "te alejás. el aire húmedo te deja un aroma a tierra en la piel."],
] as const) {
  test(`seed 43 ${turn} explains why Rolo cannot flee to Encrucijada instead of repositioning`, async () => {
    using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 43, undefined, false, undefined, "Rolo");
    const baseline = new Script([proposal, say(recap), say(recap)]);
    const model: DmModel = {
      async generate(system, messages, tools) {
        if (messages.some((message) => message.role === "user" && message.text.includes("No conviertas la huida en movimiento"))) return say("");
        return baseline.generate(system, messages, tools);
      },
    };
    const before = log.read().length;
    const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
      ...player, mode: "combate", autoAdvanceCombat: true, text: declaration,
    });
    const state = log.project();
    const { combat, party } = d20Canon(state, log.read(), context.sessionId, d20Campaign);
    assert.equal(state.world.partyLocationId, "southern_dungeon");
    assert.equal(combat.active, true);
    assert.equal(party[0].zone, "cerca");
    assert.ok(!log.read().slice(before).some((event) => event.type === "rule_resolved" && event.payload.action === "move"));
    assert.match(narration, /no podés huir de la escena/i);
    assert.match(narration, /retroceder un paso sin salir del lugar/i);
  });
}

test("a flight refusal leaves the declared fallback dodge available", async () => {
  using log = queenAtRange();
  const model = new Script([call("dodge", { actorId: "ana" }), say("te preparás para esquivar.")]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Huyo. Si no puedo, esquivo.",
  });
  assert.match(narration, /no podés huir de la escena/i);
  assert.match(narration, /te preparás para esquivar/i);
  assert.ok(model.prompts[0].messages.some((message) => message.role === "user" && message.text.includes("No podés huir de la escena")));
  assert.ok(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.dodging.includes("ana"));
});

test("seed 44 T7 keeps Lena at cerca and dodges when the brain proposes a step to lejos", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 44, undefined, false, undefined, "Lena");
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  const [hero] = view().party;
  assert.deepEqual(view().combat.engagements, []);
  assert.equal(view().combat.currentActor, hero.id);
  assert.equal(view().party[0].zone, "cerca");
  const model = new Script([
    { calls: [
      { id: "step", name: "combat_move", args: { actorId: hero.id, action: "step", targetZone: "lejos" } },
      { id: "dodge", name: "dodge", args: { actorId: hero.id } },
    ] },
    say("el paso debe respetar la zona solicitada por el jugador: cerca."),
    say("te preparás para esquivar."),
  ]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true,
    text: "Me separo un paso de la Reina Druida para que quede cerca y le digo: «¿Ni tus zarzas mágicas me alcanzan acá?». Por ahora me cubro detrás de una raíz, no ataco.",
  });
  const actions = log.read().flatMap((event) => event.type === "rule_resolved" ? [event.payload.action] : []);
  assert.equal(actions.includes("move"), false, "no move to lejos may be committed");
  assert.equal(view().party[0].zone, "cerca");
  assert.ok(actions.includes("dodge"));
  assert.match(narration, /esquivar/i);
  assert.doesNotMatch(narration, /targetZone|zona solicitada|no lográs llevar a cabo/i);
});

test("a requested same-zone step still breaks engagement at cerca", async () => {
  using log = queenAtRange();
  const model = new Script([
    call("next_turn", {}),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" }),
    call("next_turn", {}),
    say("la reina se acerca."),
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cerca" }),
    call("dodge", { actorId: "ana" }),
    say("te preparás para esquivar."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  assert.deepEqual(view().combat.engagements, [["queen", "ana"]]);
  await dm.turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Me separo para quedar cerca y esquivo.",
  });
  assert.equal(view().party[0].zone, "cerca");
  assert.deepEqual(view().combat.engagements, []);
  assert.deepEqual(view().combat.dodging, ["ana"]);
});

test("a standalone retreat without a requested zone still moves from cerca to lejos", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const model = new Script([]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Me alejo de la Reina Druida." });
  const view = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(view.party[0].zone, "lejos");
  assert.equal(log.read().filter((event) => event.type === "rule_resolved" && event.payload.action === "move").length, 1);
  assert.equal(model.prompts.length, 0);
});

test("a hero engaged by the Queen can spend their move to disengage while staying in cerca", async () => {
  using log = queenAtRange();
  const dm = new DmAgent(new Script([
    call("next_turn", {}),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" }),
    call("next_turn", {}),
    say("la reina se acerca."),
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cerca" }),
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say("retrocedés fuera de su alcance."),
  ]), log, d20Campaign, context, d20Ruleset);
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  assert.deepEqual(view().combat.engagements, [["queen", "ana"]]);
  assert.equal(view().party[0].zone, "cerca");
  const successes: boolean[] = [];
  await dm.turn({ ...player, mode: "combate", text: "Me separo de la reina sin irme lejos." },
    (_, result) => successes.push(result.ok));
  assert.deepEqual(successes, [true, false]);
  assert.equal(view().party[0].zone, "cerca");
  assert.equal(view().combat.movementUsed, true);
  assert.equal(view().combat.actionsRemaining, 1);
  assert.deepEqual(view().combat.engagements, []);
});

test("an engaged mage with an action left resolves a staff attack despite an invalid model-chosen stat", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "hero_2", name: "Lena", job: "mago", gender: "femenino",
    stats: { FUE: -1, AGI: 2, PER: 1, VIT: 0, INT: 3 },
    trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const lena = { ...created.character, hp: 4, mp: 0, zone: "lejos" };
  const queen = { ...createMonster("E", { id: "queen", name: "Reina Druida", isBoss: true, zone: "cuerpo_a_cuerpo" }), hp: 1 };
  const recordRule = (action: string, args: Extract<Command, { type: "resolve_rule" }>["args"]) =>
    log.record({ type: "resolve_rule", action, args }, context);
  log.record({ type: "set_sheet", playerId: lena.id, sheet: lena }, context);
  recordRule("roll_initiative", { combatants: [
    { id: lena.id, isPlayer: true, agi: lena.stats.AGI },
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] });
  log.record({ type: "start_combat", order: [queen.id, lena.id].map((id, i) => ({ id, initiative: -i })) }, context);
  const boss = { actorKind: "monster", sheet: queen };
  log.record({ type: "next_turn" }, context);
  recordRule("start_turn", { actor: boss });
  recordRule("move", { actor: boss, action: "step", targetZone: queen.zone, engageTargetId: lena.id, engageTargetZone: lena.zone });
  log.record({ type: "next_turn" }, context);
  recordRule("start_turn", { actor: { actorKind: "character", sheet: lena } });

  const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(combat.currentActor, lena.id);
  assert.equal(combat.actionsRemaining, 1);
  assert.equal(combat.movementUsed, false);
  assert.deepEqual(combat.engagements, [[queen.id, lena.id]]);
  assert.equal(combat.deferredEngagementTarget, null);

  const model: DmModel = { async generate(_system, messages) {
    if (messages.length === 1) return call("attack", { attackerId: lena.id, targetId: queen.id, stat: "AGI" });
    const last = messages.at(-1);
    if (last?.role === "tool" && last.call.name === "attack" && "ok" in last.result && last.result.ok === false) {
      return call("combat_move", { actorId: lena.id, action: "step", targetZone: queen.zone, targetId: queen.id });
    }
    return say("[[hero_2]] intenta golpear.");
  } };
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const rejections: string[] = [];
  await dm.turn({
    playerId: lena.id, mode: "combate", autoAdvanceCombat: true,
    text: "Ya no me queda energía para hechizos, así que te voy a bajar de un bastonazo antes de que te recuperes. ¡Se terminó tu reinado, bruja!",
  }, (call, result) => { if (!result.ok) rejections.push(`${call.name}: ${result.error}`); });
  const attack = log.read().find((event) => event.type === "rule_resolved" && event.payload.action === "attack");
  assert.ok(attack?.type === "rule_resolved", rejections.join("\n"));
  const outcome = attack.payload.outcome as AttackOutcome;
  assert.deepEqual([outcome.kind, outcome.attackerId, outcome.targetId, outcome.stat], ["attack_resolved", lena.id, queen.id, "INT"]);
});

test("a same-zone step does not consume the hero's only movement", async () => {
  using log = queenAtRange();
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cerca" }),
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    say("te acercás a la reina."),
  ]);
  const successes: boolean[] = [];
  await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn(
    { ...player, mode: "combate", text: "Me acerco a la reina." },
    (_, result) => successes.push(result.ok),
  );
  assert.deepEqual(successes, [false, true]);
});

test("managed combat holds position and spends the action when the player explicitly dodges", async () => {
  using log = queenAtRange();
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say("te acercás y atacás."), say("te acercás y atacás."),
  ]);
  await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true,
    text: "me quedo a distancia y uso mi acción para esquivar",
  });
  const { combat, party } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(party[0].zone, "cerca");
  assert.equal(combat.currentActor, "queen");
  assert.equal(combat.movementUsed, false);
  assert.deepEqual(combat.dodging, ["ana"]);
  const actions = log.read().filter((entry) => entry.type === "rule_resolved").map((entry) => entry.payload.action);
  assert.deepEqual(actions, ["roll_initiative", "start_turn", "dodge", "start_turn"]);
  await new DmAgent(new Script([
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "ana" }),
    call("attack", { attackerId: "queen", targetId: "ana" }),
    say("la reina ataca."),
  ]), log, d20Campaign, context, d20Ruleset).turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  });
  const attack = log.read().find((entry) => entry.type === "rule_resolved" && entry.payload.action === "attack");
  assert.equal(attack?.type, "rule_resolved");
  assert.equal((attack.payload.outcome as { roll: { mode: string } }).roll.mode, "desventaja");
  assert.deepEqual(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.dodging, []);
});

test("an explicit attack without moving does not let the model approach", async () => {
  using log = queenAtRange();
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say("la reina queda fuera de alcance."), say("la reina queda fuera de alcance."),
  ]);
  await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true,
    text: "Sin moverme, ataco a la Reina Druida con la maza",
  });
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).party[0].zone, "cerca");
});

test("a rejected hero attack cannot invite another action before advancing initiative", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const draft = "el guerrero retrocede un paso, pero no logra atacar, así que decime si preferís esquivar o realizar otra acción antes de terminar tu turno.";
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "lejos" }),
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say(draft), say(draft),
  ]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Retrocedo y trato de atacar.",
  }, (call, result) => results.push([call.name, result.ok]));
  assert.deepEqual(results, [["combat_move", true], ["attack", false], ["next_turn", true]]);
  assert.doesNotMatch(narration, /decime si preferís|antes de terminar tu turno/i);
  assert.match(narration, /en tu próximo turno/i);
  assert.match(narration, /te alejás.*en tu próximo turno/i);
  const { combat, party } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(party[0].zone, "lejos");
  assert.equal(combat.currentActor, "queen");
});

test("a deferred engagement is narrated as closing the distance, not entering melee", async () => {
  using log = queenAtRange("cerca", "lejos");
  const draft = "te acercás a la reina, pero el golpe no llega.";
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "queen" }),
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say(draft), say(draft),
  ]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Cargo contra la reina y trato de atacarla.",
  }, (call, result) => results.push([call.name, result.ok]));
  assert.deepEqual(results, [["combat_move", true], ["attack", false], ["next_turn", true]]);
  const move = log.read().find((entry) => entry.type === "rule_resolved" && entry.payload.action === "move");
  assert.equal(move?.type, "rule_resolved");
  assert.equal((move.payload.outcome as { deferredEngagement?: boolean }).deferredEngagement, true);
  assert.match(narration, /te acercás.*no llegás a trabarte.*en tu próximo turno/i);
  assert.doesNotMatch(narration, /te movés a cuerpo a cuerpo/i);
});

test("seed 42 T8 a rejected attack after a valid move is not narrated as a miss", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const draft = "el acero apenas corta el aire. el musgo cruje.";
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "lejos" }),
    call("attack", { attackerId: "ana", targetId: "ana" }),
    say(draft), say(draft),
  ]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Retrocedo y trato de atacar.",
  }, (call, result) => results.push([call.name, result.ok]));
  assert.deepEqual(results, [["combat_move", true], ["attack", false], ["next_turn", true]]);
  assert.match(narration, /te alejás.*El musgo cruje\. No lográs llevar a cabo la maniobra\.$/i);
  assert.doesNotMatch(narration, /El acero apenas corta el aire|no encontrás una oportunidad/i);
});

test("a regular combat turn draft that copies the refusal boilerplate is retold in-story", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const echo = say("el musgo cruje. no encontrás una oportunidad para esa maniobra. podés intentar otra táctica.");
  const script = new Script([
    call("combat_move", { actorId: "ana", action: "step", targetZone: "lejos" }),
    call("attack", { attackerId: "ana", targetId: "ana" }),
    echo, echo, echo, echo, echo,
  ]);
  const narration = await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Retrocedo y trato de atacar.",
  });
  assert.match(narration, /^Te alejás.*No lográs llevar a cabo la maniobra\.$/);
  assert.doesNotMatch(narration, /no encontrás una oportunidad|podés intentar otra táctica/i);
});

test("seed 44 T3 a refused maneuver in a regular combat turn is told in-story", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const script = new Script([
    call("improvise", {
      actorId: "ana", targetId: "queen", id: "nube_de_tierra", name: "Nube de tierra", target: "enemy", roll: "none",
    }),
    say(""), say(""),
  ]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent(script, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true,
    text: "Pego una patada seca al borde del terreno para levantar una nube de tierra hacia los ojos de la Reina.",
  }, (tool, result) => results.push([tool.name, result.ok]));
  assert.deepEqual(results, [["improvise", false], ["next_turn", true]]);
  assert.doesNotMatch(narration, /no encontrás una oportunidad|podés intentar otra táctica/i);
  assert.match(narration, /^No lográs llevar a cabo la maniobra\.$/);
});

test("a resolved weapon attack only narrates its recorded effects", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([
    call("attack", { attackerId: "ana", targetId: "queen" }),
    say("tu mandoblazo impacta con fuerza en el pecho de la [[queen]], logrando que retroceda un paso mientras la sangre brota de su túnica. el golpe parece haberla desestabilizado, pero la amenaza de su ataque especial sigue latente. ante la imposibilidad de moverse, se mantiene firme. mientras tanto, el eco del acero llena la sala."),
  ]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Ataco con mi mandoble.",
  });
  const attack = log.read().find((entry) => entry.type === "rule_resolved" && entry.payload.action === "attack");
  assert.equal(attack?.type, "rule_resolved");
  const outcome = attack.payload.outcome as { hit: boolean; damage: number };
  assert.ok(outcome.hit);
  assert.doesNotMatch(narration, /retroced|desestabiliz/i);
  assert.equal(narration, `Atacás a Reina Druida y le causás ${outcome.damage} puntos de daño. El eco del acero llena la sala.`);
});

test("the engine narrates a recorded hit when pruning its quoted ending leaves an unfinished lead", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([call("attack", { attackerId: "ana", targetId: "queen" })]);
  let attack: AttackOutcome | undefined;
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Ataco con mi mandoble.",
  }, (_call, result) => {
    if (result.ok && result.event?.type === "rule_resolved" && result.event.payload.action === "attack") {
      attack = result.event.payload.outcome as AttackOutcome;
      model.replies.push(say(`[[ana]] golpea a la [[queen]] y le causa ${attack.damage} puntos de daño, dejando a la [[queen]] a merced de su grito «¡Caé!»`));
    }
  });
  assert.ok(attack?.hit);
  assert.equal(narration, `Atacás a Reina Druida y le causás ${attack.damage} puntos de daño.`);
});

test("a recorded combat heal is narrated once, even when the model restates it", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 44);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({
    type: "set_sheet", playerId: hero.id, sheet: {
      ...hero, name: "Tomás", gender: "masculino", hp: hero.maxHp - 5,
      inventory: { ...hero.inventory, consumables: { ...hero.inventory.consumables, pocion_vida: 1 } },
    },
  }, context);
  const model = new Script([
    call("use_item", { actorId: hero.id, itemId: "pocion_vida" }),
    say("el guerrero recupera 5 puntos de vida, quedando en plena forma. el vidrio tintinea contra su armadura."),
  ]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Tomo una poción de vida.",
  });
  assert.equal(characterSheetSchema.parse(log.project().party.get(hero.id)?.sheet).hp, hero.maxHp);
  assert.equal(narration, "Usás una poción de vida. Tomás recupera 5 de vida. El vidrio tintinea contra su armadura.");
});

function guerrerosAtTheQueen(hpLost = 0, seed = 44) {
  const log = disposableD20Log();
  log.initialize(d20Campaign, seed, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  for (const [id, name] of [["tomas", "Tomás"], ["beto", "Beto"]] as const) {
    const created = d20Ruleset.resolve({
      kind: "create_character", id, name, job: "guerrero",
      stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
      trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
      consumables: { pocion_vida: 1, pocion_mana: 0 },
    }, rngDice(() => assert.fail("Character creation does not roll")));
    assert.equal(created.kind, "character_created");
    const hero = created.character;
    log.record({ type: "set_sheet", playerId: id, sheet: { ...hero, hp: hero.maxHp - hpLost } }, context);
  }
  return log;
}

test("a successful check answers what it tested instead of leaving it unconfirmed", async () => {
  using log = guerrerosAtTheQueen(0, 43);
  const reason = "Presionar la baldosa del umbral para ver si cede o hace clic";
  const model = new Script([
    call("request_check", { playerId: "tomas", stat: "FUE", dc: 16, reason }),
    say("[[tomas]] presiona la baldosa con el talón y presta atención. supera la prueba, pero todavía no está confirmado si cedió o hizo clic. la maniobra de [[beto]] queda pendiente de esa respuesta."),
    say("la baldosa cede bajo el talón de [[tomas]] con un clic seco y la puerta se entreabre. [[beto]] apoya el hombro en la hoja."),
  ]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({ actions: [
    { playerId: "tomas", text: "Presiono la baldosa con el talón a ver si cede o hace clic." },
    { playerId: "beto", text: "Si la baldosa cede, empujo la puerta." },
  ] });
  const check = resolvedRule(log, "check");
  assert.equal(check?.type, "rule_resolved");
  assert.equal((check.payload.outcome as { success: boolean }).success, true);
  assert.doesNotMatch(narration, /confirmad|pendiente/iu);
  assert.match(narration, /La baldosa cede bajo el talón de Tomás con un clic seco/);
  assert.match(JSON.stringify(model.prompts.at(-1)!.messages.at(-1)), new RegExp(reason));
});

test("leavesCheckUnresolved follows the hero across object references and unnamed address", () => {
  assert.ok(leavesCheckUnresolved("Superás la prueba, pero todavía no está confirmado si cedió.", ["ana"], []));
  assert.ok(leavesCheckUnresolved("[[jaz]] pisa [[baldosa]]. no está confirmado que haya cedido.", ["jaz"], []));
  assert.ok(!leavesCheckUnresolved("[[jaz]] la hunde. [[rolo]] empuja [[puerta]], sin confirmar si se abre.", ["jaz"], ["rolo"]));
  assert.ok(!leavesCheckUnresolved("la baldosa cede con un clic y la puerta se entreabre.", ["jaz"], []));
  assert.ok(!leavesCheckUnresolved("todavía no se sabe quién dejó estas marcas. [[jaz]] presiona la baldosa y cede.", ["jaz"], []));
});

test("a failed check in the same round may stay uncertain", async () => {
  using log = guerrerosAtTheQueen(0, 43);
  const narration = "la baldosa cede bajo el talón de [[tomas]] con un clic seco. [[beto]] empuja la puerta, pero sin confirmar si el mecanismo la destrabó.";
  const model = new Script([
    call("request_check", { playerId: "tomas", stat: "FUE", dc: 16, reason: "Presionar la baldosa del umbral" }),
    call("request_check", { playerId: "beto", stat: "FUE", dc: 30, reason: "Empujar la puerta" }),
    say(narration),
  ]);
  const text = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({ actions: [
    { playerId: "tomas", text: "Presiono la baldosa con el talón." },
    { playerId: "beto", text: "Empujo la puerta." },
  ] });
  const checks = log.read().flatMap((event) => event.type === "rule_resolved" && event.payload.action === "check"
    ? [(event.payload.outcome as { success: boolean }).success]
    : []);
  assert.deepEqual(checks, [true, false]);
  assert.match(text, /Beto empuja la puerta, pero sin confirmar/);
});

test("a shared round announces a recorded heal before deferred initiative", async () => {
  using log = guerrerosAtTheQueen(5);
  const model = new Script([
    call("start_combat", { participants: ["tomas", "beto", "queen"] }),
    call("use_item", { actorId: "tomas", itemId: "pocion_vida" }),
    say("[[tomas]] recupera 5 puntos de vida. [[beto]] desafía a la soberana."),
  ]);
  const resolved: string[] = [];
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "tomas", text: "Tomo una poción de vida." }, { playerId: "beto", text: "Desafío a la reina." }],
  }, (tool, result) => { if (result.ok) resolved.push(tool.name); });
  assert.deepEqual(resolved, ["use_item", "start_combat"]);
  const hero = characterSheetSchema.parse(log.project().party.get("tomas")?.sheet);
  assert.equal(hero.hp, hero.maxHp);
  assert.equal([...narration.matchAll(/recupera 5 (?:puntos )?de vida/g)].length, 1, narration);
  assert.match(narration, /Tomás recupera 5 (?:puntos )?de vida\. .*El enfrentamiento estalla:/);
});

test("the shared combat opening reports a hero's preceding rest to the narrator and the table", async () => {
  using log = guerrerosAtTheQueen(5);
  const beto = characterSheetSchema.parse(log.project().party.get("beto")?.sheet);
  log.record({ type: "set_sheet", playerId: beto.id, sheet: { ...beto, mp: beto.maxMp - 1 } }, context);
  const brain = new Script([
    call("rest", { playerId: "beto", restKind: "corto" }),
    call("combat_move", { actorId: "tomas", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "queen" }),
    call("attack", { attackerId: "tomas", targetId: "queen" }),
    say(""),
  ]);
  const narrator = new Script([say("[[beto]] respira hondo. el aire vibra alrededor de [[tomas]].")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "beto", text: "Hago un descanso corto." }, { playerId: "tomas", text: "Me acerco a la Reina Druida y la ataco con mi mandoble." }],
  });
  assert.ok(resolvedRule(log, "rest"));
  assert.ok(resolvedRule(log, "attack"));
  assert.match(JSON.stringify(narrator.prompts[0].messages), /Beto hace un descanso corto y recupera 5 de vida y 1 de energía mágica/u);
  assert.match(narration, /Beto hace un descanso corto y recupera 5 de vida y 1 de energía mágica.*El enfrentamiento estalla:/u);
});

test("the shared opening does not repeat a rest whose recovery the narrator already described", async () => {
  using log = guerrerosAtTheQueen(5);
  const brain = new Script([
    call("rest", { playerId: "beto", restKind: "corto" }),
    call("start_combat", { participants: ["tomas", "beto", "queen"] }), say(""),
  ]);
  const narrator = new Script([say("[[beto]] hace un descanso corto y recupera parte de su vida. [[tomas]] desafía a la soberana.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "beto", text: "Hago un descanso corto." }, { playerId: "tomas", text: "Desafío a la reina." }],
  });
  assert.ok(resolvedRule(log, "rest"));
  assert.match(narration, /Beto hace un descanso corto y recupera parte de su vida\./u);
  assert.equal(narration.match(/descanso corto/gu)?.length, 1, narration);
});

test("an opening attack omitted by the narrator follows the earlier narrated rest", async () => {
  using log = guerrerosAtTheQueen(5);
  const brain = new Script([
    call("rest", { playerId: "beto", restKind: "corto" }),
    call("combat_move", { actorId: "tomas", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "queen" }),
    call("attack", { attackerId: "tomas", targetId: "queen" }),
    say(""),
  ]);
  const narrator = new Script([say("[[beto]] hace un descanso corto y recupera parte de su vida. el aire vibra alrededor de [[tomas]].")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "beto", text: "Hago un descanso corto." }, { playerId: "tomas", text: "Me acerco a la Reina Druida y la ataco con mi mandoble." }],
  });
  assert.ok(resolvedRule(log, "rest"));
  assert.ok(resolvedRule(log, "attack"));
  assert.match(narration, /Beto hace un descanso corto y recupera parte de su vida\..*Tomás ataca a Reina Druida.*El enfrentamiento estalla:/u);
  assert.equal(narration.match(/descanso corto/gu)?.length, 1, narration);
});

test("a combat lookup keeps the brain's guarded answer without handing the transcript to the narrator", async () => {
  using log = queenAtRange();
  const brain = new Script([
    call("look_up", { id: "druids" }),
    say("los [[druids]] mantienen una actitud neutral hacia el grupo."),
    say("los [[druids]] mantienen una actitud neutral hacia el grupo."),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Qué piensan los druidas del grupo?" });
  assert.match(narration, /Los Druidas mantienen una actitud neutral hacia el grupo\./u);
  assert.match(JSON.stringify(brain.prompts[1].messages.at(-1)), /"attitude":"neutral"/u);
  assert.equal(narrator.prompts.length, 0);
});

test("combat look_up returns built-in d20 ability mechanics for Curar, Reanimar, potions, atacar and registered abilities", async () => {
  using log = queenAtRange();
  const brain = new Script([
    call("register_ability", {
      id: "salto_arriesgado",
      name: "Salto arriesgado",
      target: "enemy",
      range: "cerca",
      roll: "check",
      stat: "AGI",
      difficulty: "dificil",
      condition: "derribado",
    }),
    {
      calls: [
        { id: "1", name: "look_up", args: { id: "curar" } },
        { id: "2", name: "look_up", args: { id: "reanimar" } },
        { id: "3", name: "look_up", args: { id: "atacar" } },
        { id: "4", name: "look_up", args: { id: "pocion_vida" } },
        { id: "5", name: "look_up", args: { id: "punalada_letal" } },
        { id: "6", name: "look_up", args: { id: "salto_arriesgado" } },
      ],
    },
    say("curar cuesta 1 punto de maná y llega a corta distancia; reanimar exige una prueba de medicina con dificultad media sobre un aliado caído."),
    say("curar cuesta 1 punto de maná y llega a corta distancia; reanimar exige una prueba de medicina con dificultad media sobre un aliado caído."),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const results = new Map<string, { ok: boolean; value?: Record<string, unknown>; error?: string }>();
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Cuánto maná cuesta Curar y cómo funciona Reanimar?" }, (toolCall, result) => {
      if (toolCall.name === "look_up") {
        const id = (toolCall.args as { id: string }).id;
        results.set(id, result as { ok: boolean; value?: Record<string, unknown>; error?: string });
      }
    });

  const curar = results.get("curar");
  assert.equal(curar?.ok, true, curar?.error);
  assert.deepEqual(curar?.value?.cost, [{ stat: "mp", amount: 1 }]);
  assert.equal(curar?.value?.range, "cerca");
  assert.equal(curar?.value?.target, "ally");
  assert.equal(curar?.value?.job, "sanador");
  assert.deepEqual(curar?.value?.effects, [{ when: "always", to: "target", stat: "hp", op: "add", value: "2d6 + @INT" }]);
  assert.deepEqual(curar?.value?.downedTargetEffect, { when: "always", to: "target", stat: "hp", op: "set", value: 1 });
  assert.equal(curar?.value?.summary, undefined);

  const reanimar = results.get("reanimar");
  assert.equal(reanimar?.ok, true, reanimar?.error);
  assert.equal(reanimar?.value?.range, "lejos");
  assert.equal(reanimar?.value?.target, "ally");
  assert.deepEqual(reanimar?.value?.requires, { target: "downed" });
  assert.deepEqual(reanimar?.value?.roll, { kind: "check", stat: "INT", skill: "medicina", difficulty: "media", dc: 12 });
  assert.deepEqual(reanimar?.value?.effects, [{ when: "success", to: "target", stat: "hp", op: "set", value: 1 }]);

  const atacar = results.get("atacar");
  assert.equal(atacar?.ok, true, atacar?.error);
  assert.equal(atacar?.value?.kind, "weapon");
  assert.equal(atacar?.value?.range, "weapon");

  const potion = results.get("pocion_vida");
  assert.equal(potion?.ok, true, potion?.error);
  assert.deepEqual(potion?.value?.cost, [{ stat: "item:pocion_vida", amount: 1 }]);
  assert.deepEqual(potion?.value?.downedTargetEffect, { when: "always", to: "target", stat: "hp", op: "set", value: 1 });

  const backstab = results.get("punalada_letal");
  assert.equal(backstab?.ok, true, backstab?.error);
  assert.equal(backstab?.value?.requires, undefined);
  assert.equal(backstab?.value?.summary, undefined);

  const custom = results.get("salto_arriesgado");
  assert.equal(custom?.ok, true, custom?.error);
  assert.deepEqual(custom?.value?.roll, { kind: "check", stat: "AGI", difficulty: "dificil", dc: 16 });

  assert.match(narration, /Curar cuesta 1 punto de maná/u);
  assert.equal(narrator.prompts.length, 0);
});

test("Mili's repeated status question gives recorded Queen HP and own mana without ending her combat turn", async () => {
  using log = queenAtRange("cerca", "cerca", 42, 17, "mago", undefined, "Mili");
  const sheet = characterSheetSchema.parse(log.project().party.get("ana")!.sheet);
  log.record({ type: "set_sheet", playerId: sheet.id, sheet: { ...sheet, mp: 3 } }, context);
  const events = log.read();
  const brain = new Script(Array.from({ length: 3 }, () => [
    call("report_status", { heroId: "ana", fields: ["mp"], target: { id: "queen", detail: "hp" } }), say(""),
  ]).flat());
  const narrator = new Script([say("las ramas crujen.")]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  for (let i = 0; i < 3; i++) {
    const narration = await dm.turn({
      ...player, mode: "combate", autoAdvanceCombat: true,
      text: "¿Cuánta vida le queda a la Reina y cuánto maná me queda a mí?",
    });
    assert.match(narration, /Reina Druida[^.]*17.*puntos de vida/u);
    assert.match(narration, /Tenés 3 de \d+ puntos de maná/u);
    assert.deepEqual(log.read(), events);
  }
  assert.ok(brain.prompts[0].tools.some(({ name }) => name === "report_status"));
  assert.equal(brain.prompts.length, 6);
  assert.equal(narrator.prompts.length, 0);
});

test("Vero's question about interrupting a telegraphed blow answers from the current threat without spending an action", async () => {
  using log = queenAtRange("cerca", "cerca", 42, undefined, false, undefined, "Vero");
  const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  const queen = combat.monsters[0];
  const startTurn = (actor: Combatant) => {
    log.record({ type: "next_turn" }, context);
    log.record({ type: "resolve_rule", action: "start_turn", args: { actor } }, context);
  };
  const recordedQueen = createMonster("E", { id: queen.id, name: queen.name, isBoss: true });
  startTurn({ actorKind: "monster", sheet: recordedQueen });
  startTurn({ actorKind: "character", sheet: characterSheetSchema.parse(log.project().party.get("ana")!.sheet) });
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.monsters[0].specialReady, true);
  const events = log.read();
  const brain = new Script([call("report_status", { heroId: "ana", target: { id: "queen", detail: "interrupt" } }), say("")]);
  const narrator = new Script([say("las ramas crujen.")]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Se puede interrumpir el golpe devastador?",
  });
  assert.match(narration, /Reina Druida tiene preparado «Golpe devastador telegrafiado»/u);
  assert.match(narration, /Si queda fuera de combate antes de atacar, no lo ejecuta/u);
  assert.match(narration, /Aturdir al enemigo le quita una acción, pero no cancela el especial/u);
  assert.deepEqual(log.read(), events);
  assert.ok(brain.prompts[0].tools.some(({ name }) => name === "report_status"));
});

test("a healer asking about Curar gets its recorded mana cost without spending an action", async () => {
  using log = queenAtRange("cerca", "cerca", 42, undefined, true);
  const events = log.read();
  const brain = new Script([call("report_status", { heroId: "ana", fields: ["spells"] }), say("")]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Cuánto maná cuesta Curar?" });
  assert.match(narration, /Curar \(1 punto de maná\)/u);
  assert.deepEqual(log.read(), events);
});

test("Luli gets her recorded spell list immediately in a shared exploration round", async () => {
  using log = queenAtRange("cerca", "cerca", 42, undefined, "mago", undefined, "Luli");
  log.record({ type: "end_combat", reason: "ended" }, context);
  const events = log.read();
  const brain = new Script([call("report_status", { heroId: "ana", fields: ["spells"] }), say("")]);
  const narrator = new Script([say("[[ana]] observa su entorno.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ actions: [{ playerId: "ana", text: "¿Qué hechizos tengo?" }] });
  assert.match(narration, /Luli, conocés estas habilidades: Proyectil arcano \(1 punto de maná\)/u);
  assert.doesNotMatch(narration, /Tormenta arcana/u);
  assert.deepEqual(log.read(), events);
  assert.ok(brain.prompts[0].tools.some(({ name }) => name === "report_status"));
  assert.equal(narrator.prompts.length, 0);
});

test("shared status reports don't hide an opening charge the brain omitted", async () => {
  using log = guerrerosAtTheQueen();
  const brain = new Script([
    { calls: [
      { id: "tomas-status", name: "report_status", args: { heroId: "tomas", fields: ["hp"] } },
      { id: "beto-status", name: "report_status", args: { heroId: "beto", fields: ["hp"] } },
    ] },
    say(""),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ actions: [
      { playerId: "tomas", text: "Cargo contra la Reina Druida. Decime cuánta vida tengo." },
      { playerId: "beto", text: "Decime cuánta vida tengo." },
    ] });
  assert.match(narration, /Tomás, tenés \d+ de \d+ puntos de vida/u);
  assert.match(narration, /Beto, tenés \d+ de \d+ puntos de vida/u);
  assert.ok(resolvedRule(log, "attack"));
  assert.match(narration, /El enfrentamiento estalla/u);
});

test("a read-only status turn also delivers the brain's guarded location answer", async () => {
  using log = queenAtRange();
  const events = log.read();
  const [{ mp, maxMp }] = d20Canon(log.project(), events, context.sessionId, d20Campaign).party;
  const brain = new Script([call("report_status", { heroId: "ana", fields: ["mp"] }), say("estás en [[southern_dungeon]].")]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Cuánto maná me queda y dónde estoy?" });
  assert.equal(narration, `Tenés ${mp} de ${maxMp} puntos de maná. Estás en Puerta del Musgo.`);
  assert.deepEqual(log.read(), events);
  assert.equal(narrator.prompts.length, 0);
});

test("the brain receives the exact grounded status line and can answer a related rules question", async () => {
  using log = queenAtRange("cerca", "cerca", 42, 17, true);
  const events = log.read();
  const [{ mp, maxMp }] = d20Canon(log.project(), events, context.sessionId, d20Campaign).party;
  const brain = new Script([
    call("report_status", { heroId: "ana", fields: ["mp", "spells"], target: { id: "queen", detail: "hp" } }),
    say("curar consume una acción. si te quedás sin maná, no podés usar habilidades que lo requieran."),
  ]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true,
      text: "¿Cuánto maná tengo, qué cuesta Curar y cuánta vida le queda a la Reina? ¿Curar gasta una acción y qué pasa si me quedo sin maná?" });
  const grounded = `Tenés ${mp} de ${maxMp} puntos de maná. Conocés estas habilidades: Curar (1 punto de maná). Reina Druida tiene 17 de 60 puntos de vida.`;
  const result = brain.prompts[1].messages.find((message) => message.role === "tool" && message.call.name === "report_status");
  assert.equal(result?.role, "tool");
  assert.deepEqual(result.result, { ok: true, value: grounded });
  assert.equal(narration, `${grounded} Curar consume una acción. Si te quedás sin maná, no podés usar habilidades que lo requieran.`);
  assert.deepEqual(log.read(), events);
});

test("a mana report preserves a separate numeric answer about advantage", async () => {
  using log = queenAtRange();
  const events = log.read();
  const brain = new Script([
    call("report_status", { heroId: "ana", fields: ["mp"] }),
    say("con ventaja tirás 2 dados."),
  ]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Cuánto maná tengo y cuántos dados tiro con ventaja?" });
  assert.match(narration, /Tenés 2 de 2 puntos de maná\. Con ventaja tirás 2 dados\./u);
  assert.deepEqual(log.read(), events);
});

test("a status question accompanying a refused flight keeps the refusal and the turn", async () => {
  using log = queenAtRange();
  const events = log.read();
  const brain = new Script([call("report_status", { heroId: "ana", fields: ["mp"] }), say("")]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Huyo y ¿cuánto maná me queda?" });
  assert.match(narration, /Tenés 2 de 2 puntos de maná\. No podés huir de la escena/u);
  assert.deepEqual(log.read(), events);
});

test("a flight declaration followed immediately by an opening question mark still gets a status answer", async () => {
  using log = queenAtRange();
  const events = log.read();
  const brain = new Script([call("report_status", { heroId: "ana", fields: ["mp"] }), say("")]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Huyo y¿cuánto maná me queda?" });
  assert.match(narration, /Tenés 2 de 2 puntos de maná\. No podés huir de la escena/u);
  assert.deepEqual(log.read(), events);
});

test("a status report leaves room to retry a declared step proposed to the wrong zone", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo");
  const brain = new Script([
    { calls: [
      { id: "status", name: "report_status", args: { heroId: "ana", fields: ["mp"] } },
      { id: "wrong-step", name: "combat_move", args: { actorId: "ana", action: "step", targetZone: "lejos" } },
    ] },
    say(""),
    call("combat_move", { actorId: "ana", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    say("las ramas crujen."),
  ]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Doy un paso a cuerpo a cuerpo. ¿Cuánto maná me queda?" });
  assert.match(narration, /Tenés 2 de 2 puntos de maná/u);
  assert.ok(brain.prompts[2].messages.some((message) => message.role === "user" && message.text.includes("Todavía quedan acciones")));
  assert.ok(resolvedRule(log, "move"));
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).party[0].zone, "cuerpo_a_cuerpo");
});

test("a status report explains a rejected step if the brain never corrects it", async () => {
  using log = queenAtRange();
  const events = log.read();
  const brain = new Script([
    { calls: [
      { id: "status", name: "report_status", args: { heroId: "ana", fields: ["mp"] } },
      { id: "wrong-step", name: "combat_move", args: { actorId: "ana", action: "step", targetZone: "lejos" } },
    ] },
    say(""),
    say(""),
  ]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Doy un paso a cuerpo a cuerpo. ¿Cuánto maná me queda?" });
  assert.match(narration, /Tenés 2 de 2 puntos de maná\. No diste el paso que pediste/u);
  assert.deepEqual(log.read(), events);
});

test("a status report in the same batch reads health at its position relative to a rest", async () => {
  for (const restFirst of [true, false]) {
    using log = guerrerosAtTheQueen(5);
    const before = characterSheetSchema.parse(log.project().party.get("beto")?.sheet);
    const rest = { id: "rest", name: "rest", args: { playerId: "beto", restKind: "corto" } };
    const status = { id: "status", name: "report_status", args: { heroId: "beto", fields: ["hp"] } };
    const model = new Script([{ calls: restFirst ? [rest, status] : [status, rest] }, say("descansás.")]);
    const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
      ...player, playerId: "beto", text: restFirst
        ? "Hago un descanso corto y después decime cuánta vida tengo."
        : "Decime cuánta vida tengo y después hago un descanso corto.",
    });
    const after = characterSheetSchema.parse(log.project().party.get("beto")?.sheet);
    assert.ok(after.hp > before.hp);
    assert.ok(resolvedRule(log, "rest"));
    assert.match(narration, new RegExp(`^Tenés ${restFirst ? after.hp : before.hp} de ${before.maxHp} puntos de vida\\.`, "u"));
  }
});

test("a paraphrased status question and a declared attack deliver both the grounded answer and the action", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo");
  const [{ mp, maxMp }] = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).party;
  const brain = new Script([
    { calls: [
      { id: "status", name: "report_status", args: { heroId: "ana", fields: ["mp"] } },
      { id: "attack", name: "act", args: { actorId: "ana", abilityId: "atacar", targetId: "queen" } },
    ] },
    say(""),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Me queda maná? Ataco a la Reina Druida con mi mandoble." });
  assert.match(narration, new RegExp(`Tenés ${mp} de ${maxMp} puntos de maná\\.`, "u"));
  assert.match(narration, /atacás a Reina Druida/iu);
  assert.ok(resolvedRule(log, "attack"));
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.currentActor, "queen");
});

test("a combat lookup does not skip the attack declared alongside the question", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo");
  const answer = say("los [[druids]] mantienen una actitud neutral hacia el grupo.");
  const brain = new Script([
    call("look_up", { id: "druids" }), answer,
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }), answer,
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿Qué piensan los druidas del grupo? Ataco a la Reina Druida con mi mandoble." });
  assert.ok(resolvedRule(log, "attack"));
  assert.match(narration, /Los Druidas mantienen una actitud neutral hacia el grupo\./u);
  assert.equal(narrator.prompts.length, 0);
});

test("a successful combat Persuasion check keeps the NPC's answer without a lookup", async () => {
  using log = queenAtRange("cerca", "cerca", 43, undefined, true);
  const brain = new Script([
    call("request_check", { playerId: "ana", skill: "persuadir", dc: 12, reason: "Que Reina Druida diga por qué pelea" }),
    say("[[queen]] te responde: «protejo a quienes viven en el bosque»."),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Reina, intento persuadirte: ¿por qué estás peleando?" });
  assert.match(JSON.stringify(resolvedRule(log, "check")?.payload), /"success":true/u);
  assert.match(narration, /Superás la prueba\./u);
  assert.match(narration, /Reina Druida te responde: «protejo a quienes viven en el bosque»/iu);
  assert.equal(narrator.prompts.length, 0);
});

test("an observation question without a combat maneuver keeps the brain's guarded answer", async () => {
  using log = queenAtRange();
  const brain = new Script([say("estás en [[southern_dungeon]]."), say("estás en [[southern_dungeon]].")]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿En qué lugar estoy?" });
  assert.equal(narration, "Estás en Puerta del Musgo.");
  assert.equal(narrator.prompts.length, 0);
});

test("a combat question with no valid brain answer does not fall through to generic flavor", async () => {
  using log = queenAtRange();
  const brain = new Script([call("look_up", { id: "missing" }), say(""), say(""), say(""), say(""), say("")]);
  const narrator = new Script([say("las ramas crujen.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "¿En qué lugar estoy?" });
  assert.equal(narration, "No tengo una respuesta confirmada para esa pregunta.");
  assert.equal(narrator.prompts.length, 0);
});

test("a monster's recorded movement uses natural Spanish without a zone ID", async () => {
  using log = queenAtRange("cerca", "lejos");
  const dm = new DmAgent(new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cerca" }),
    say("la reina se mueve a cerca."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narration = await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  });
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.monsters[0].zone, "cerca");
  assert.match(narration, /Reina Druida se acerca\./);
  assert.doesNotMatch(narration, /se mueve a cerca|cuerpo_a_cuerpo/i);
});

test("combat-chaotic-vs-coward T14–15: the Queen must engage Santi or Mili before striking them in melee", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 44, undefined, false, undefined, "Santi");
  const santi = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: "ana", sheet: { ...santi, hp: 60, maxHp: 60 } }, context);
  log.record({
    type: "set_sheet", playerId: "mili", sheet: { ...santi, id: "mili", name: "Mili" },
  }, context);
  log.record({ type: "join_combat", id: "mili", initiative: -2 }, context);
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("act", { actorId: "queen", abilityId: "atacar", targetId: "ana" }),
    call("improvise", {
      actorId: "queen", targetId: "mili", id: "golpe_de_baston", name: "Golpe de bastón",
      target: "enemy", range: "cerca", roll: "attack", damage: "leve",
    }),
    say("la reina se acerca a mili."),
  ]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narrator = new Script([say("[[queen]] se acerca a [[mili]].")]);
  Object.assign(brain, { narrator });
  const results: [string, boolean][] = [];
  const narration = await dm.turn({ playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno." },
    (tool, result) => results.push([tool.name, result.ok]));
  assert.deepEqual(results, [
    ["attack", false], ["improvise", false], ["combat_move", true],
    ["attack", true], ["attack", true], ["attack", true], ["next_turn", true],
  ]);
  const retry = brain.prompts.at(-1)?.messages.find((message) =>
    message.role === "tool" && message.call.name === "improvise");
  assert.ok(retry?.role === "tool" && "error" in retry.result && typeof retry.result.error === "string");
  assert.match(retry.result.error, /combat_move.*ranged: true/u);
  assert.doesNotMatch(JSON.stringify(narrator.prompts[0].messages), /combat_move|ranged: true/u);
  const { combat, party } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.deepEqual(combat.engagements, [["queen", "ana"]]);
  assert.equal(combat.monsters[0].zone, "cuerpo_a_cuerpo");
  assert.deepEqual(party.map(({ zone }) => zone), ["cerca", "cerca"]);
  assert.equal(party.find(({ id }) => id === "mili")?.hp, santi.hp);
  assert.match(narration, /Reina Druida se traba en combate con Santi\./u);
  assert.doesNotMatch(narration, /Mili/u);
});

test("combat-chaotic-vs-coward T20: approaching Mili does not undo melee with Beto and Santi", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, undefined, false, undefined, "Santi");
  const santi = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: "ana", sheet: { ...santi, hp: 60, maxHp: 60 } }, context);
  for (const [id, name, zone, initiative] of [
    ["beto", "Beto", "cuerpo_a_cuerpo", -2], ["mili", "Mili", "lejos", -3],
  ] as const) {
    log.record({ type: "set_sheet", playerId: id, sheet: { ...santi, id, name, zone, hp: 60, maxHp: 60 } }, context);
    log.record({ type: "join_combat", id, initiative }, context);
  }
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "mili" }),
    say("la reina se acerca, pero todavía no llega a trabarse en combate."),
  ]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narrator = new Script([say("[[queen]] se acerca, pero todavía no llega a trabarse en combate.")]);
  Object.assign(brain, { narrator });
  const narration = await dm.turn({ playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno." });
  assert.match(narration, /Reina Druida se acerca a Mili, pero aún no queda a su alcance\./u);
  assert.match(narration, /Reina Druida ataca a Santi/u);
  assert.match(narration, /Reina Druida ataca a Beto/u);
  assert.doesNotMatch(narration, /ataca a Mili|todavía no llega a trabarse en combate/u);
  const message = narrator.prompts[0].messages[0];
  assert.equal(message.role, "user");
  assert.deepEqual(JSON.parse(message.text).meleeOpponents, ["ana", "beto"]);
  assert.equal(JSON.parse(message.text).deferredEngagementTarget, "mili");
});

test("seed 44 T12 narrates both the Queen's retreat and Zarzas mágicas hitting Lena", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: hero.id, sheet: { ...hero, name: "Lena", armor: "ninguna", hp: 10, maxHp: 10 } }, context);
  log.record({ type: "roll_dice", count: 17 - log.project().nextDrawIndex, sides: 20 }, context);
  const dm = new DmAgent(new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "lejos" }),
    call("improvise", {
      actorId: "queen", targetId: hero.id, id: "zarzas_magicas", name: "Zarzas mágicas",
      target: "enemy", range: "lejos", ranged: true, roll: "attack", damage: "leve",
    }),
    say("la reina se aleja."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narration = await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  });
  const entry = resolvedRule(log, "improvise");
  assert.equal(entry?.type, "rule_resolved");
  assert.equal((entry.payload.outcome as { kind: string }).kind, "acted");
  assert.equal(characterSheetSchema.parse(log.project().party.get(hero.id)?.sheet).hp, 6, JSON.stringify(entry.rng));
  assert.match(narration, /Reina Druida se aleja\./u);
  assert.match(narration, /«Zarzas mágicas» contra Lena\. Lena recibe 4 puntos de daño\./u);
});

test("a managed monster doesn't add automatic strikes after a recorded improvised attack", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44);
  const dm = new DmAgent(new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("improvise", {
      actorId: "queen", targetId: "ana", id: "zarzas_magicas", name: "Zarzas mágicas",
      target: "enemy", roll: "attack", damage: "leve",
    }),
    say("la reina usa sus zarzas."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const actions: string[] = [];
  await dm.turn({ playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina." },
    (tool, result) => { if (result.ok) actions.push(tool.name); });
  assert.deepEqual(actions, ["improvise", "next_turn"]);
});

test("seed 42 T6 tells the recorded Embestida hit and knockdown once", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 42);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: hero.id, sheet: { ...hero, name: "Tomás" } }, context);
  log.record({ type: "roll_dice", count: 15 - log.project().nextDrawIndex, sides: 20 }, context);
  const brain = new Script([
    call("use_skill", { actorId: hero.id, skillId: "embestida", targetId: "queen" }),
    say("el golpe derriba a [[queen]]."),
  ]);
  const narrator = new Script([say("usás embestida contra [[queen]] y le causás daño. [[queen]] cae al suelo. el eco resuena entre las raíces.")]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    ...player, mode: "combate", autoAdvanceCombat: true,
    text: "Si hace falta, me acerco un paso a la reina antes de actuar. Uso Embestida contra la Reina Druida.",
  });
  const { combat } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.equal(combat.monsters[0].hp, 50);
  assert.deepEqual(combat.monsters[0].conditions.map(({ kind }) => kind), ["derribado"]);
  assert.equal(narrator.prompts.length, 1);
  assert.equal(narration, "Usás «Embestida» contra Reina Druida y le causás 10 puntos de daño. Reina Druida cae al suelo. El eco resuena entre las raíces.");
});

test("empty combat atmosphere keeps the recorded outcome without retrying", async () => {
  using log = queenAtRange();
  const brain = new Script([call("dodge", { actorId: "ana" }), say("")]);
  const narrator = new Script([say(" "), say("el aire huele a musgo.")]);
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Me pongo en guardia." });

  assert.ok(resolvedRule(log, "dodge"));
  assert.equal(narrator.prompts.length, 1);
  assert.equal(narration, "Te preparás para esquivar.");
});

test("seed 42 combat atmosphere doesn't keep returning to the damp earth", async () => {
  using log = queenAtRange();
  const brain = new Script([1, 2, 3].flatMap(() => [call("dodge", { actorId: "ana" }), say("")]));
  const lines = new Script([
    say("te llega un olor a tierra húmeda y musgo."),
    say("el aire huele a tierra húmeda. sentís un gusto terroso en la boca."),
    say("el aire húmedo roza tu piel. flota un olor a tierra y musgo."),
    say("un búho chista a lo lejos."),
  ]);
  const systems: string[] = [];
  const narrator: DmModel = { generate: (system, messages, tools) => (systems.push(system), lines.generate(system, messages, tools)) };
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const guard = { ...player, mode: "combate", autoAdvanceCombat: true, text: "Me pongo en guardia." } as const;
  const heroTurn = () => {
    log.record({ type: "next_turn" }, context);
    const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
    log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: hero } } }, context);
    return dm.turn(guard);
  };
  const first = await dm.turn(guard);
  const second = await heroTurn();
  const third = await heroTurn();

  assert.equal(first, "Te preparás para esquivar. Te llega un olor a tierra húmeda y musgo.");
  assert.equal(second, "Te preparás para esquivar. Sentís un gusto terroso en la boca.");
  assert.match(JSON.stringify(lines.prompts[1].messages), /recentAmbience.*olor a tierra húmeda y musgo/u);
  assert.equal(third, "Te preparás para esquivar. Un búho chista a lo lejos.");
  assert.match(systems[3], /Estas imágenes ya se usaron: \["el aire húmedo roza tu piel\.","flota un olor a tierra y musgo\."\]/u);
});

test("atmosphere the guard cut is not held against later turns", async () => {
  using log = queenAtRange();
  const brain = new Script([1, 2].flatMap(() => [call("dodge", { actorId: "ana" }), say("")]));
  const narrator = new Script([say("[[queen]] cae al suelo. el eco resuena entre las raíces."), say("el suelo tiembla bajo tus pies.")]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const guard = { ...player, mode: "combate", autoAdvanceCombat: true, text: "Me pongo en guardia." } as const;
  const first = await dm.turn(guard);
  log.record({ type: "next_turn" }, context);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: hero } } }, context);

  assert.equal(first, "Te preparás para esquivar. El eco resuena entre las raíces.");
  assert.equal(await dm.turn(guard), "Te preparás para esquivar. El suelo tiembla bajo tus pies.");
});

test("the combat narrator sees the Queen's settled retreat and improvised attack, not the brain's draft", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: hero.id, sheet: { ...hero, name: "Lena", armor: "ninguna", hp: 10, maxHp: 10 } }, context);
  log.record({ type: "roll_dice", count: 17 - log.project().nextDrawIndex, sides: 20 }, context);
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "lejos" }),
    call("improvise", {
      actorId: "queen", targetId: hero.id, id: "zarzas_magicas", name: "Zarzas mágicas",
      target: "enemy", range: "lejos", ranged: true, roll: "attack", damage: "leve",
    }),
    say("borrador secreto de la reina."),
  ]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narrator = new Script([say("[[queen]] se aleja. crujen las hojas secas entre las raíces. la salud de [[ana]] baja a 2. sentís el impacto en tu armadura."
    + " [[queen]] golpea a [[ana]]. después, [[queen]] se aleja.")]);
  const seenHp: number[] = [];
  Object.assign(brain, { narrator: { generate: async (...args: Parameters<DmModel["generate"]>) => {
    seenHp.push(characterSheetSchema.parse(log.project().party.get(hero.id)?.sheet).hp);
    return narrator.generate(...args);
  } } });
  const narration = await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  });
  assert.deepEqual(seenHp, [6]);
  assert.equal(narrator.prompts.length, 1);
  assert.deepEqual(narrator.prompts[0].tools, []);
  assert.match(JSON.stringify(narrator.prompts[0].messages), /Reina Druida se aleja.*Zarzas mágicas.*Lena recibe 4 puntos de daño/u);
  assert.doesNotMatch(JSON.stringify(narrator.prompts[0].messages), /Dirigí el turno|borrador secreto|zarzas_magicas/u);
  assert.match(narration, /Reina Druida se aleja\..*«Zarzas mágicas» contra Lena\. Lena recibe 4 puntos de daño\./u);
  assert.equal(narration.match(/Reina Druida se aleja\./gu)?.length, 1);
  assert.match(narration, /Crujen las hojas secas entre las raíces\./u);
  assert.doesNotMatch(narration, /baja a 2|sentís el impacto/u);
  assert.doesNotMatch(narration, /golpea a Lena|después, Reina Druida se aleja/iu);
});

test("the monster narrator receives automatic attacks and a provider failure preserves them", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo");
  const ana = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: "ana", sheet: { ...ana, hp: 60, maxHp: 60 } }, context);
  const brain = new Script([call("next_turn", {}), say("sigue el combate."), say("la reina se prepara.")]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const drafts: string[] = [];
  Object.assign(brain, { narrator: { generate: async (_system: string, messages: readonly Message[]) => {
    drafts.push(JSON.stringify(messages));
    throw new Error("narrator unavailable");
  } } });
  const narration = await dm.turn({ playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno." });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].match(/Reina Druida ataca a Ana/gu)?.length, 3);
  assert.equal(narration.match(/Reina Druida ataca a Ana/gu)?.length, 3);
});

test("a monster recap falls back to chronological records when covered actions straddle an omitted attack", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "lejos" }),
    call("improvise", {
      actorId: "queen", targetId: "ana", id: "zarzas_magicas", name: "Zarzas mágicas",
      target: "enemy", range: "lejos", ranged: true, roll: "attack", damage: "leve",
    }),
    call("dodge", { actorId: "queen" }),
    say("la reina se prepara."),
  ]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const narrator = new Script([say("[[queen]] retrocede. crujen las ramas. [[queen]] se pone en guardia.")]);
  Object.assign(brain, { narrator });
  const narration = await dm.turn({ playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno." });
  assert.match(JSON.stringify(narrator.prompts[0].messages), /Reina Druida se aleja.*Zarzas mágicas.*Reina Druida se prepara para esquivar/u);
  assert.match(narration, /Reina Druida se aleja\..*«Zarzas mágicas».*Reina Druida se prepara para esquivar\./u);
  assert.doesNotMatch(narration, /crujen las ramas/iu);
});

test("seed 44 T17 keeps a successful check and flavor without stabilizing Tomás", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({
    type: "set_sheet", playerId: "tomas",
    sheet: { ...hero, id: "tomas", name: "Tomás", gender: "masculino", hp: 0, caido: true },
  }, context);
  const dm = new DmAgent(new Script([
    call("request_check", { playerId: hero.id, skill: "percibir", dc: 10, reason: "Mirar" }),
    say("el guerrero deja de desangrarse. el eco resuena entre las raíces."),
  ]), log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "Miro alrededor." });
  const entry = resolvedRule(log, "check");
  assert.equal(entry?.type, "rule_resolved");
  assert.equal((entry.payload.outcome as { success: boolean }).success, true);
  const tomas = characterSheetSchema.parse(log.project().party.get("tomas")?.sheet);
  assert.equal(tomas.caido, true);
  assert.equal(tomas.deathSaves.stabilized, false);
  assert.match(narration, /Superás la prueba\./u);
  assert.match(narration, /El eco resuena entre las raíces\./u);
  assert.doesNotMatch(narration, /deja de desangrarse/u);
});

test("combat narration retries with only canon and keeps Tomás down after a generic success", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({
    type: "set_sheet", playerId: "tomas",
    sheet: { ...hero, id: "tomas", name: "Tomás", gender: "masculino", hp: 0, caido: true },
  }, context);
  const brain = new Script([
    call("combat_move", { actorId: "inexistente", action: "step", targetZone: "lejos" }),
    call("request_check", { playerId: hero.id, skill: "percibir", dc: 10, reason: "motivo privado" }),
    say("borrador privado del director."),
  ]);
  const narrator = new Script([
    call("attack", {}),
    say("es tu turno, [[ana]]. el guerrero deja de desangrarse. [[tomas]] está estable por ahora. el eco resuena entre las raíces.\nla mesa anuncia el turno de [[ana]]. iniciativa: [[ana]], [[queen]].\npróximo ataque: [[queen]] prepara un golpe contra [[tomas]]."),
  ]);
  const systems: string[] = [];
  const dm = new DmAgent({
    generate: brain.generate.bind(brain),
    narrator: { generate: (system, messages, tools) => {
      systems.push(system);
      return narrator.generate(system, messages, tools);
    } },
  }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({ ...player, mode: "combate", autoAdvanceCombat: true, text: "quiero una victoria secreta." });
  assert.equal(narrator.prompts.length, 2);
  assert.ok(brain.prompts.every(({ tools }) => tools.length > 0));
  for (const { messages, tools } of narrator.prompts) {
    assert.deepEqual(tools, []);
    assert.deepEqual(messages.map(({ role }) => role), ["user"]);
    const prompt = JSON.stringify(messages);
    assert.match(prompt, /Superás la prueba/);
    assert.doesNotMatch(prompt, /victoria secreta|motivo privado|borrador privado|inexistente|request_check|combat_move|rule_resolved|\\"error\\"/u);
    const message = messages[0];
    assert.equal(message.role, "user");
    const { combatants, entities } = JSON.parse(message.text);
    assert.ok(combatants.some(({ id, downed, stabilized }: { id: string; downed: boolean; stabilized: boolean }) =>
      id === "tomas" && downed && !stabilized));
    assert.equal(entities.tomas.name, "Tomás");
    assert.ok(Object.values(entities).every((entity) =>
      Object.keys(entity as object).every((key) => ["name", "gender", "alive"].includes(key))));
  }
  assert.ok(systems.every((system) => /español rioplatense, con voseo/.test(system)));
  assert.match(narration, /Superás la prueba\./u);
  assert.match(narration, /El eco resuena entre las raíces\./u);
  assert.doesNotMatch(narration, /desangrarse|está estable|tu turno|la mesa anuncia|iniciativa|próximo ataque|prepara un golpe/iu);
});

test("a text-only first monster turn still resolves attacks against an eligible hero in reach", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo");
  const ana = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: "ana", sheet: { ...ana, hp: 60, maxHp: 60 } }, context);
  const dm = new DmAgent(new Script([
    call("next_turn", {}), say("sigue el combate."), say("la reina se prepara."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const results: [string, boolean][] = [];
  const narration = await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  }, (call, result) => results.push([call.name, result.ok]));
  assert.deepEqual(results, [["attack", true], ["attack", true], ["attack", true], ["next_turn", true]]);
  assert.match(narration, /ataca a Ana/i);
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.currentActor, "ana");
});

test("the separate narrator cannot trigger monster movement at the tool-round limit", async () => {
  using log = queenAtRange();
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."),
    ...Array.from({ length: 6 }, () => call("look_up", { id: "queen" })),
    say("la reina espera."),
  ]);
  const narrator = new Script([say("¿qué hacés?")]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  assert.equal(view().combat.currentActor, "queen");
  assert.equal(view().combat.monsters[0].specialReady, false);
  const split = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const actions: string[] = [];
  await split.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  }, ({ name }) => actions.push(name));
  assert.equal(view().combat.monsters[0].zone, "cerca");
  assert.equal(view().combat.currentActor, "ana");
  assert.deepEqual(actions, [...Array(6).fill("look_up"), "next_turn"]);
  assert.deepEqual(brain.prompts.at(-1)?.tools, []);
  assert.equal(narrator.prompts.length, 0);
});

test("the hosted Queen finishes her attacks before advancing even if the model narrates after one", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo");
  const ana = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: "ana", sheet: { ...ana, hp: 30, maxHp: 30 } }, context);
  log.record({ type: "set_sheet", playerId: "beto", sheet: { ...ana, id: "beto", name: "Beto" } }, context);
  log.record({ type: "join_combat", id: "beto", initiative: -2 }, context);
  const dm = new DmAgent(new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("attack", { attackerId: "queen", targetId: "ana" }),
    say("la reina ataca y termina su turno."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  const actions: string[] = [];
  await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  }, (call, result) => {
    assert.equal(result.ok, true);
    actions.push(call.name === "attack" ? (call.args as { targetId: string }).targetId : call.name);
  });
  assert.deepEqual(actions, ["ana", "beto", "ana", "next_turn"]);
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.currentActor, "beto");
});

test("the hosted boss warns, approaches through the engine, then deals special damage even if the model omits its attack", async () => {
  using log = queenAtRange();
  const view = () => d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  const model = new Script([
    call("next_turn", {}), say("sigue el combate."),
    call("combat_move", { actorId: "queen", action: "step", targetZone: "cuerpo_a_cuerpo" }),
    call("attack", { attackerId: "queen", targetId: "ana" }),
    say("la reina se acerca."),
    call("next_turn", {}), say("sigue el combate."),
    say("la reina se prepara."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const pass = () => dm.turn({ ...player, mode: "combate", text: "Paso." });
  const boss = () => dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true,
    text: "Dirigí solo el turno del monstruo actual.",
  });
  await pass();
  assert.match(await boss(), /golpe devastador/i);
  assert.equal(view().combat.monsters[0].zone, "cuerpo_a_cuerpo");
  assert.equal(view().combat.monsters[0].telegraphedSpecial, "Golpe devastador telegrafiado");
  const startHp = view().party[0].hp;
  await pass();
  assert.match(await boss(), /usa «golpe devastador telegrafiado».*puntos de daño/i);
  assert.equal(view().combat.monsters[0].telegraphedSpecial, null);
  assert.ok(view().party[0].hp < startHp);
});

test("an offensive improvisation does not replace an in-range boss's pending special", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo");
  const hero = characterSheetSchema.parse(log.project().party.get("ana")?.sheet);
  log.record({ type: "set_sheet", playerId: hero.id, sheet: { ...hero, hp: 60, maxHp: 60 } }, context);
  const brain = new Script([
    call("next_turn", {}), say("sigue el combate."), say("la reina se prepara."),
    call("next_turn", {}), say("sigue el combate."),
    call("improvise", {
      actorId: "queen", targetId: hero.id, id: "golpe_de_raiz", name: "Golpe de raíz",
      target: "enemy", roll: "attack", damage: "leve",
    }),
    say("la reina ataca."),
  ]);
  const dm = new DmAgent(brain, log, d20Campaign, context, d20Ruleset);
  const pass = () => dm.turn({ ...player, mode: "combate", text: "Paso." });
  const monsterTurn = { playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno." } as const;
  await pass();
  assert.match(await dm.turn(monsterTurn), /prepara «Golpe devastador telegrafiado»/u);
  await pass();
  assert.equal(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.monsters[0].specialReady, true);
  const actions: string[] = [];
  const narration = await dm.turn(monsterTurn, (tool, result) => { if (result.ok) actions.push(tool.name); });
  assert.deepEqual(actions, ["improvise", "attack", "next_turn"]);
  assert.match(narration, /«Golpe de raíz».*usa «Golpe devastador telegrafiado»/u);
});

const torch = {
  id: "antorcha", name: "Antorcha encendida", target: "enemy", roll: "attack", stat: "AGI", damage: "leve",
};
const resolvedRule = (log: { read(): readonly CanonEvent[] }, action: string) =>
  log.read().find((entry) => entry.type === "rule_resolved" && entry.payload.action === action);

for (const [abilityId, targetId, routedName] of [["curar", "ana", "use_skill"], ["atacar", "queen", "attack"]] as const) {
  test(`the sacred-ash declaration rejects ${abilityId} before committing, then resolves the improvised action`, async () => {
    using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, 20, true);
    const declaration = "Le arrojo un puñado de ceniza sagrada a los ojos de la Reina Druida para cegarla y dejarla vulnerable.";
    const checked: ActionIntent[] = [];
    const script = new Script([
      call("act", { actorId: "ana", abilityId, targetId }),
      call("improvise", {
        actorId: "ana", targetId, id: "otra_maniobra", name: "Golpe con maza", target: "enemy",
        roll: "attack", damage: "leve",
      }),
      call("improvise", {
        actorId: "ana", targetId: "queen", id: "ceniza_sagrada", name: "Ceniza sagrada", target: "enemy",
        roll: "check", stat: "AGI", difficulty: "media", condition: "aturdido",
      }),
      say("la ceniza le nubla la vista a la [[queen]]."),
    ]);
    const verifier = withActionIntentCheck({
      async generate(_system, messages, tools) {
        assert.equal(tools.length, 0);
        const input = messages[0];
        assert.equal(input.role, "user");
        checked.push(JSON.parse(input.text));
        return say(checked.at(-1)?.maneuver.id === "ceniza_sagrada" ? "SÍ" : "NO");
      },
    });
    const model = Object.assign(script, { verifyActionIntent: verifier.verifyActionIntent?.bind(verifier) });
    const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
    const turn = { ...player, mode: "combate", autoAdvanceCombat: true, manualRolls: true } as const;
    const prompt = await dm.turn({ ...turn, text: declaration });
    const pending = log.read().find(({ type }) => type === "roll_requested");
    assert.ok(pending?.type === "roll_requested", prompt);
    assert.equal(pending.payload.pending.action, "improvise", prompt);
    assert.equal((pending.payload.pending.args.improvisation as { id?: string })?.id, "ceniza_sagrada");
    assert.equal(resolvedRule(log, routedName), undefined);
    const narration = await dm.turn({ ...turn, text: "/tirar 18" });
    const event = resolvedRule(log, "improvise");
    assert.equal(event?.type, "rule_resolved");
    assert.match(narration, /ceniza sagrada/i);
    assert.equal(checked.length, 3);
    assert.deepEqual([checked[0].declaration, checked[0].maneuver.id, checked[0].target?.id], [declaration, abilityId, targetId]);
    const rejection = model.prompts[1].messages.at(-1);
    assert.equal(rejection?.role, "tool");
    assert.match(JSON.stringify(rejection.result), /improvise/u);
  });
}

test("an improvisation with a fitting name and target is checked against its actual effects", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, 20, true);
  const args = { actorId: "ana", targetId: "queen", id: "ceniza", name: "Cegar con ceniza", target: "enemy" };
  const model = Object.assign(new Script([
    call("improvise", { ...args, roll: "attack", damage: "leve" }),
    call("improvise", { ...args, roll: "check", stat: "AGI", difficulty: "media", condition: "aturdido" }),
    say("la ceniza le nubla la vista."),
  ]), {
    async verifyActionIntent({ maneuver }: ActionIntent) {
      return !("damage" in maneuver && maneuver.damage === "leve");
    },
  });
  const results: boolean[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Tiro ceniza a los ojos de la Reina Druida para cegarla.",
  }, (tool, result) => { if (tool.name === "improvise") results.push(result.ok); });
  assert.deepEqual(results, [false, true]);
  assert.ok(resolvedRule(log, "improvise"));
});

test("a matching named preset still resolves normally", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, 20, true);
  const script = new Script([
    call("act", { actorId: "ana", abilityId: "curar", targetId: "ana" }), say("la plegaria resuena."),
  ]);
  const verifier = withActionIntentCheck({
    async generate(_system, messages) {
      const input = messages[0];
      assert.equal(input.role, "user");
      const intent: ActionIntent = JSON.parse(input.text);
      return say(intent.maneuver.id === "curar" && intent.target?.id === "ana" ? "SÍ" : "NO");
    },
  });
  const model = Object.assign(script, { verifyActionIntent: verifier.verifyActionIntent?.bind(verifier) });
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Uso Curar sobre mí misma.",
  });
  assert.ok(resolvedRule(log, "use_skill"));
  assert.match(narration, /Curar/u);
});

for (const [scenario, declaration, verifyCalls] of [
  ["there is no declaration", "", 0],
  ["the provider throws", "Ataco con mi mandoble.", 1],
  ["the verifier gives no definite answer", "Ataco con mi mandoble.", 1],
] as const) {
  test(`the intent check fails open when ${scenario}`, async () => {
    using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
    let verifications = 0;
    const verifier = withActionIntentCheck({
      async generate() {
        verifications++;
        if (scenario === "the provider throws") throw new Error("Gemini: HTTP 503");
        return say("No estoy seguro.");
      },
    });
    const script = new Script([call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }), say("golpeás.")]);
    const model = Object.assign(script, { verifyActionIntent: verifier.verifyActionIntent?.bind(verifier) });
    await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
      ...player, mode: "combate", autoAdvanceCombat: true, text: declaration,
    });
    assert.ok(resolvedRule(log, "attack"));
    assert.equal(verifications, verifyCalls);
  });
}

test("an overlong improvisation name returns actionable feedback for retrying the same maneuver", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44);
  const declaration = "Agito mi capa a la distancia como una silueta fantasmal para asustar a la Reina Druida.";
  const args = {
    actorId: "ana", targetId: "queen", id: "asustar_reina", target: "enemy", range: "cerca",
    condition: "asustado", roll: "check", stat: "INT",
  };
  const model = Object.assign(new Script([
    call("improvise", { ...args, name: "agitar la capa como una silueta fantasmal para asustar a la reina druida" }),
    call("improvise", { ...args, name: "Agitar la capa para asustar", difficulty: "media" }),
    say("agitás la capa."),
  ]), { async verifyActionIntent() { return true; } });
  const rejections: string[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: declaration,
  }, (_, result) => { if (!result.ok) rejections.push(result.error); });
  assert.match(rejections[0], /expected string to have <=60 characters/u);
  const feedback = model.prompts[1].messages.at(-1);
  assert.equal(feedback?.role, "tool");
  assert.match(JSON.stringify(feedback.result), /name.*60.*stat.*difficulty/u);
  assert.ok(resolvedRule(log, "improvise"));
});

const refusedOpening = call("improvise", {
  actorId: "tomas", targetId: "queen", id: "quemar_raices", name: "Quemar raíces", target: "enemy", roll: "none",
});

test("the opening fallback does not queue a weapon attack rejected by the intent check", async () => {
  using log = guerrerosAtTheQueen();
  const declaration = "Cargo contra la Reina Druida. No, mejor le tiro ceniza a los ojos para cegarla.";
  const model = Object.assign(new Script([
    call("act", { actorId: "tomas", abilityId: "atacar", targetId: "queen" }),
    say("[[tomas]] prepara la ceniza."), say("[[tomas]] prepara la ceniza."),
  ]), {
    async verifyActionIntent(intent: ActionIntent) {
      return intent.declaration !== declaration || intent.maneuver.id !== "atacar";
    },
  });
  const attacks: boolean[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "tomas", text: declaration }],
  }, (tool, result) => { if (tool.name === "attack") attacks.push(result.ok); });
  assert.deepEqual(attacks, [false]);
  assert.equal(resolvedRule(log, "start_combat"), undefined);
});

const facingTheQueen = {
  actions: [{ playerId: "tomas", text: "Intento prender fuego a las raíces." }, { playerId: "beto", text: "Me mantengo alerta." }],
};

test("an incomplete improvised check gets tool feedback before combat opens", async () => {
  using log = guerrerosAtTheQueen();
  const args = {
    actorId: "tomas", targetId: "queen", id: "ceniza", name: "Cegar con ceniza", target: "enemy",
    range: "lejos", roll: "check", condition: "aturdido",
  };
  const model = new Script([
    call("improvise", args),
    call("improvise", { ...args, stat: "AGI", difficulty: "media" }),
    say(""), say("[[tomas]] arroja ceniza a los ojos de la [[queen]]."),
  ]);
  const results: [string, boolean][] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "tomas", text: "Tiro ceniza a los ojos de la Reina Druida para cegarla." }],
  }, (tool, result) => { results.push([tool.name, result.ok]); });
  assert.deepEqual(results.slice(0, 3), [["improvise", false], ["start_combat", true], ["improvise", true]]);
  const feedback = model.prompts[1].messages.at(-1);
  assert.equal(feedback?.role, "tool");
  assert.match(JSON.stringify(feedback.result), /stat y difficulty.*misma maniobra/u);
  assert.ok(resolvedRule(log, "improvise"));
});

test("a refused improvisation in a shared combat opening is narrated only in-story", async () => {
  using log = guerrerosAtTheQueen();
  const model = new Script([
    refusedOpening, say(""),
    say("[[tomas]] no logra encender las raíces húmedas. [[beto]] se mantiene alerta."),
  ]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset)
    .turn(facingTheQueen, (tool, result) => results.push([tool.name, result.ok]));

  assert.deepEqual(results, [["start_combat", true], ["improvise", false], ["next_turn", true]]);
  assert.match(narration, /^Tomás no logra encender las raíces húmedas\. Beto se mantiene alerta\. El enfrentamiento estalla:/);
  assert.doesNotMatch(narration, /maniobra de|no encontrás una oportunidad|podés intentar otra táctica/i);
});

test("chronological opening fallback still reports a refused maneuver when it drops the draft", async () => {
  using log = guerrerosAtTheQueen(5);
  const brain = new Script([
    call("rest", { playerId: "beto", restKind: "corto" }),
    call("combat_move", { actorId: "tomas", action: "step", targetZone: "cuerpo_a_cuerpo", targetId: "queen" }),
    call("dodge", { actorId: "tomas" }),
    call("improvise", {
      actorId: "beto", targetId: "queen", id: "quemar_raices", name: "Quemar raíces", target: "enemy", roll: "none",
    }),
    say(""),
  ]);
  const narrator = new Script([say("[[beto]] hace un descanso corto y recupera parte de su vida. [[tomas]] se pone en guardia. [[beto]] no logra encender las raíces húmedas.")]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "beto", text: "Descanso y luego intento prender fuego a las raíces." }, { playerId: "tomas", text: "Me acerco a la Reina Druida y me pongo en guardia." }],
  }, (tool, result) => results.push([tool.name, result.ok]));
  assert.deepEqual(results, [["rest", true], ["start_combat", true], ["combat_move", true], ["dodge", true], ["improvise", false], ["next_turn", true]]);
  assert.match(narration, /Beto hace un descanso corto y recupera 5 de vida\. Tomás se acerca a Reina Druida\. Tomás se prepara para esquivar\./u);
  assert.doesNotMatch(narration, /encender las raíces húmedas/u);
  assert.match(narration, /Beto no logra llevar a cabo la maniobra\. El enfrentamiento estalla:/u);
});

test("an opening refusal is still reported when only atmosphere survives the recap", async () => {
  using log = guerrerosAtTheQueen();
  const brain = new Script([refusedOpening, say("")]);
  const narrator = new Script([say("[[tomas]] no logra encender las raíces húmedas. [[beto]] se mantiene alerta. el aire huele a musgo.")]);
  const results: [string, boolean][] = [];
  const narration = await new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset)
    .turn(facingTheQueen, (tool, result) => results.push([tool.name, result.ok]));

  assert.deepEqual(results, [["start_combat", true], ["improvise", false], ["next_turn", true]]);
  assert.match(narration, /^El aire huele a musgo\. Tomás no logra llevar a cabo la maniobra\. El enfrentamiento estalla:/u);
  assert.equal(narration.match(/no logra/gu)?.length, 1);
});

test("a shared opening keeps both an NPC's social-check reply and one refusal", async (t) => {
  await t.test("draft omits the hero whose maneuver was rejected", () => sharedOpeningWithSocialReply(""));
  await t.test("draft describes an unrelated obstacle", () =>
    sharedOpeningWithSocialReply("[[tomas]] no consigue oír la respuesta. "));
  await t.test("the rejected hero also succeeds at Persuasion", () => sharedOpeningWithSocialReply("", "tomas"));
});

async function sharedOpeningWithSocialReply(openingDraft: string, speaker = "beto") {
  using log = guerrerosAtTheQueen(0, 43);
  const answer = `[[queen]] le responde a [[${speaker}]]: «protejo a quienes viven en el bosque».`;
  const brain = new Script([
    call("request_check", { playerId: speaker, skill: "persuadir", dc: 12, reason: "Que Reina Druida diga por qué pelea" }),
    refusedOpening, say(""),
    ...(speaker === "tomas" ? [say("[[beto]] se mantiene alerta.")] : []),
    say(`${openingDraft}${speaker === "tomas" ? "[[beto]] se mantiene alerta. " : ""}${answer}`),
  ]);
  const narrator = new Script([say("las ramas crujen.")]);
  const results: [string, boolean][] = [];
  const prompts: string[] = [];
  const generate: DmModel["generate"] = (system, messages, tools) => {
    prompts.push(system);
    return brain.generate(system, messages, tools);
  };
  const question = "Reina, intento persuadirte: ¿por qué estás peleando?";
  const narration = await new DmAgent({ generate, narrator }, log, d20Campaign, context, d20Ruleset).turn({
    actions: facingTheQueen.actions.map((action) => action.playerId === speaker
      ? { ...action, text: `${question} ${action.text}` } : action),
  }, (tool, result) => results.push([tool.name, result.ok]));
  assert.deepEqual(results, [["request_check", true], ["start_combat", true], ["improvise", false], ["next_turn", true]]);
  assert.match(JSON.stringify(resolvedRule(log, "check")?.payload), /"success":true/u);
  assert.ok(narration.includes(`Reina Druida le responde a ${speaker === "tomas" ? "Tomás" : "Beto"}: «protejo a quienes viven en el bosque»`), narration);
  assert.match(narration, /Tomás no logra llevar a cabo la maniobra\. El enfrentamiento estalla:/u);
  assert.equal(narration.match(/Tomás no logra llevar a cabo la maniobra\./gu)?.length, 1, narration);
  assert.match(prompts.at(-1) ?? "", /No narres las maniobras rechazadas en la apertura/);
}

test("a refused opening improvisation has an in-story fallback when the draft echoes boilerplate", async () => {
  using log = guerrerosAtTheQueen();
  const echo = say("maniobra de [[tomas]]: no encontrás una oportunidad para esa maniobra. podés intentar otra táctica. [[beto]] se mantiene alerta.");
  const model = new Script([refusedOpening, say(""), echo, echo, echo, echo]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn(facingTheQueen);

  assert.match(narration, /^Tomás no logra llevar a cabo la maniobra\. El enfrentamiento estalla:/);
  assert.doesNotMatch(narration, /maniobra de|no encontrás una oportunidad|podés intentar otra táctica/i);
});

test("a shared combat opening leaves the announcement to the initiative line", async () => {
  using log = guerrerosAtTheQueen();
  const scene = "[[tomas]] arroja la antorcha contra la [[queen]]. [[beto]] se mantiene alerta.";
  const model = new Script([
    call("improvise", { actorId: "tomas", targetId: "queen", ...torch, range: "lejos" }),
    say(""), say(`${scene} el enfrentamiento ha comenzado.`), say(scene),
  ]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn(facingTheQueen);

  assert.ok(resolvedRule(log, "improvise"));
  assert.match(narration, /Beto se mantiene alerta\. El enfrentamiento estalla: .+ toma la delantera/);
  assert.equal(narration.match(/el enfrentamiento (?:ha comenzado|estalla)/gi)?.length, 1, narration);
});

test("the model acts through act and improvise instead of per-kind action tools", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }), say("golpeás.")]);
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Ataco con mi mandoble.",
  });
  const tools = model.prompts[0].tools.map(({ name }) => name);
  for (const name of ["act", "improvise", "register_ability"]) assert.ok(tools.includes(name), name);
  for (const name of ["attack", "use_skill", "use_item", "medicina_revive"]) assert.ok(!tools.includes(name), name);
  assert.ok(resolvedRule(log, "attack"), "act with atacar resolves the weapon attack");
  const answered = model.prompts[1].messages.find((message) => message.role === "tool");
  assert.equal(answered?.role === "tool" && answered.call.name, "act");
});

test("an improvised action is priced and resolved by the engine and narrated by name", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([call("improvise", { actorId: "ana", targetId: "queen", ...torch }), say("la antorcha vuela.")]);
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Le tiro la antorcha a la reina.",
  });
  const event = resolvedRule(log, "improvise");
  assert.equal(event?.type, "rule_resolved");
  const outcome = event.payload.outcome as { kind: string; preset: { name: string }; attack: { hit: boolean } };
  assert.equal(outcome.kind, "acted");
  assert.match(narration, /«Antorcha encendida» contra/u);
  assert.match(narration, outcome.attack.hit ? /recibe \d+ puntos? de daño/u : /fallás/u);
});

test("seed 44: Jaz's spent potion cannot revive Rolo again through improvisation", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 44, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "jaz", name: "Jaz", job: "guerrero",
    stats: { FUE: 3, AGI: 2, PER: 0, INT: -1, VIT: 1 },
    trainedSkills: ["atletismo", "percibir", "supervivencia"], startingWeapon: "mandoble",
    consumables: { pocion_vida: 1, pocion_mana: 0 },
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const jaz = { ...created.character, zone: "cerca" as const };
  const rolo = { ...jaz, id: "rolo", name: "Rolo", hp: 0, caido: true };
  for (const sheet of [jaz, rolo]) log.record({ type: "set_sheet", playerId: sheet.id, sheet }, context);
  const spend = call("act", { actorId: jaz.id, abilityId: "pocion_vida", targetId: rolo.id });
  const heal = {
    actorId: jaz.id, targetId: rolo.id, id: "asistir_caido", name: "darle la poción de vida a un aliado caído",
    target: "ally", roll: "none", healing: "leve",
  };
  const model = new Script([
    spend, say("el frasco queda vacío."),
    spend, say("el frasco tintinea."),
    call("improvise", heal), say("el viento agita las hojas."),
    call("improvise", { ...heal, name: "Auxiliar al caído" }), say("la tierra tiembla."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const sheet = (id: string) => characterSheetSchema.parse(log.project().party.get(id)?.sheet);
  await dm.turn({ playerId: jaz.id, mode: "exploracion", text: "Le doy mi poción de vida a Rolo." });
  assert.equal(sheet(jaz.id).inventory.consumables.pocion_vida, 0);
  assert.equal(sheet(rolo.id).hp, 1);
  log.record({ type: "set_sheet", playerId: rolo.id, sheet: rolo }, context);
  const queen = createMonster("E", { id: "queen", name: "Reina Druida", isBoss: true, zone: "cerca" });
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    ...[jaz, rolo].map(({ id, stats }) => ({ id, isPlayer: true, agi: stats.AGI })),
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] } }, context);
  log.record({ type: "start_combat", order: [jaz.id, queen.id, rolo.id].map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({
    type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: sheet(jaz.id) } },
  }, context);

  const since = log.read().length;
  const turn = { playerId: jaz.id, mode: "combate", manualRolls: true } as const;
  const retryText = "Intento darle mi poción de vida a Rolo, que está caído.";
  const refusals = [
    await dm.turn({ ...turn, text: "Voy a tratar de usar mi última poción de vida en Rolo." }),
    await dm.turn({ ...turn, text: retryText }),
  ];
  assert.ok(!log.read().slice(since).some(({ type }) => type === "roll_requested"), "Neither attempt may request a roll");
  refusals.push(await dm.turn({ ...turn, text: retryText }));
  assert.ok(!log.read().slice(since).some(({ type }) => type === "roll_requested"), "Renaming the heal must not request a roll");
  assert.equal(resolvedRule(log, "improvise"), undefined);
  assert.equal(sheet(rolo.id).hp, 0);
  assert.equal(sheet(rolo.id).caido, true);
  for (const refusal of refusals) assert.match(refusal, /no te queda.*poción de vida/iu);
  const { party } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.ok(!party.find(({ id }) => id === jaz.id)?.abilities.some(({ id }) => id === "pocion_vida"));
});

for (const text of ["Uso mi última poción de vida en Rolo.", "Le doy la poción de vida a Rolo."]) {
  test(`a skipped spent-potion request gets a plain refusal: ${text}`, async () => {
    using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, undefined, true);
    const hero = characterSheetSchema.parse(log.project().party.get(player.playerId)?.sheet);
    const rolo = { ...hero, id: "rolo", name: "Rolo", hp: 0, caido: true };
    log.record({ type: "set_sheet", playerId: rolo.id, sheet: rolo }, context);
    assert.equal(hero.inventory.consumables.pocion_vida, 0);
    const brain = new Script([say("una luz verdosa baña la piedra."), say("una luz verdosa baña la piedra.")]);
    const narrator = new Script([say("la piedra está fría.")]);
    const narration = await new DmAgent(Object.assign(brain, { narrator }), log, d20Campaign, context, d20Ruleset).turn({
      ...player, mode: "combate", autoAdvanceCombat: true, manualRolls: true, text,
    });
    assert.match(narration, /no te queda ninguna poción de vida/iu);
    assert.ok(!log.read().some(({ type }) => type === "roll_requested"));
    assert.equal(characterSheetSchema.parse(log.project().party.get(rolo.id)?.sheet).hp, 0);
    assert.equal(characterSheetSchema.parse(log.project().party.get(hero.id)?.sheet).hp, hero.hp);
  });
}

test("moving and registering an ability do not hide a skipped spent-potion refusal", async () => {
  using log = queenAtRange("lejos", "cerca", 44, undefined, true);
  const hero = characterSheetSchema.parse(log.project().party.get(player.playerId)?.sheet);
  const rolo = { ...hero, id: "rolo", name: "Rolo", zone: "cerca" as const, hp: 0, caido: true };
  log.record({ type: "set_sheet", playerId: rolo.id, sheet: rolo }, context);
  assert.equal(hero.inventory.consumables.pocion_vida, 0);
  const brain = new Script([
    call("combat_move", { actorId: hero.id, action: "step", targetZone: "cerca" }),
    call("register_ability", { id: "auxilio", name: "Auxilio", target: "ally", roll: "none", healing: "leve" }),
    say("una luz verdosa baña la piedra."), say("una luz verdosa baña la piedra."),
  ]);
  const narrator = new Script([say("la piedra está fría.")]);
  const narration = await new DmAgent(Object.assign(brain, { narrator }), log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, manualRolls: true,
    text: "Me acerco a Rolo y le doy mi poción de vida.",
  });
  assert.ok(resolvedRule(log, "move"));
  assert.ok(resolvedRule(log, "register_preset"));
  assert.match(narration, /no te queda ninguna poción de vida/iu);
  assert.ok(!log.read().some(({ type }) => type === "roll_requested"));
  assert.equal(characterSheetSchema.parse(log.project().party.get(rolo.id)?.sheet).hp, 0);
});

test("an attack that explicitly saves a spent potion still asks for its attack roll", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 44, undefined, true);
  const brain = new Script([call("act", { actorId: player.playerId, abilityId: "atacar", targetId: "queen" })]);
  const narration = await new DmAgent(brain, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, manualRolls: true,
    text: "Sin usar la poción de vida, ataco a la Reina con la maza.",
  });
  assert.doesNotMatch(narration, /no te queda ninguna poción/iu);
  assert.ok(log.read().some(({ type }) => type === "roll_requested"));
});

test("a refused Embestida cannot be retried as the same damage and knockdown with a different name", async () => {
  using log = queenAtRange("cerca", "cerca", 44);
  const model = new Script([
    call("act", { actorId: "ana", targetId: "queen", abilityId: "embestida" }),
    call("improvise", {
      actorId: "ana", targetId: "queen", id: "choque", name: "Choque y mandoblazo",
      target: "enemy", range: "cerca", roll: "check", stat: "FUE", difficulty: "dificil",
      damage: "media", condition: "derribado",
    }),
    say("el viento agita las hojas."),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const results: string[] = [];
  await dm.turn({ ...player, mode: "combate", manualRolls: true, text: "Cargo contra la Reina y la derribo con el mandoble." },
    (tool, result) => { if (!result.ok) results.push(`${tool.name}: ${result.error}`); });
  assert.equal(results.length, 2);
  assert.match(results[0], /^use_skill: .*out of range/i);
  assert.equal(results[1], results[0].replace("use_skill:", "improvise:"));
  assert.ok(!log.read().some(({ type }) => type === "roll_requested"));
  assert.equal(resolvedRule(log, "improvise"), undefined);
});

test("a registered ability is listed for the party and used with act", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([
    call("register_ability", torch),
    call("act", { actorId: "ana", abilityId: "antorcha", targetId: "queen" }),
    say("la antorcha vuela."),
  ]);
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Le tiro la antorcha a la reina.",
  });
  assert.ok(resolvedRule(log, "register_preset"));
  const acted = resolvedRule(log, "act");
  assert.equal(acted?.type, "rule_resolved");
  assert.equal((acted.payload.outcome as { kind: string }).kind, "acted");
  const { party } = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign);
  assert.ok(party[0].abilities.some(({ id }) => id === "antorcha"));
});

test("registration prices a generic ability using the player's potion declaration", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const model = new Script([
    call("register_ability", { id: "auxilio", name: "Auxilio rápido", target: "self", roll: "none", healing: "leve" }),
    call("act", { actorId: "ana", abilityId: "auxilio" }),
    say("el viento agita las hojas."),
  ]);
  const errors: string[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", manualRolls: true, text: "Bebo mi poción de vida para recuperarme.",
  }, (tool, result) => { if (!result.ok) errors.push(`${tool.name}: ${result.error}`); });
  const event = resolvedRule(log, "register_preset");
  assert.equal(event?.type, "rule_resolved");
  const outcome = event.payload.outcome as D20Outcome;
  assert.equal(outcome?.kind, "preset_registered");
  assert.deepEqual(outcome.preset.cost, [{ stat: "item:pocion_vida", amount: 1 }]);
  assert.match(errors.join("\n"), /act: .*no 'pocion_vida' left/);
  assert.ok(!log.read().some(({ type }) => type === "roll_requested"));
});

test("a registered ability aimed at an enemy opens combat in a shared round", async () => {
  using log = guerrerosAtTheQueen();
  const thrown = { ...torch, range: "lejos" };
  const model = new Script([
    call("register_ability", thrown),
    call("act", { actorId: "tomas", abilityId: "antorcha", targetId: "queen" }),
    ...Array.from({ length: 12 }, () => say("[[tomas]] arroja la antorcha.")),
  ]);
  const resolved: string[] = [];
  await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    actions: [{ playerId: "tomas", text: "Le tiro la antorcha a la reina." }, { playerId: "beto", text: "Observo." }],
  }, (tool, result) => { if (result.ok) resolved.push(tool.name); });
  assert.ok(resolved.includes("start_combat"), resolved.join());
  const acted = resolvedRule(log, "act");
  assert.equal(acted?.type, "rule_resolved");
  assert.equal((acted.payload.outcome as { kind: string }).kind, "acted");
});

test("a dodging target imposes disadvantage on attacks, not on checks against it", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const glare = { id: "mirada", name: "Mirada feroz", target: "enemy", roll: "check", stat: "PER", difficulty: "media", condition: "asustado" };
  const dm = new DmAgent(new Script([
    call("next_turn", {}), call("dodge", { actorId: "queen" }), call("next_turn", {}), say("la reina se cubre."),
    call("register_ability", glare),
    call("act", { actorId: "ana", abilityId: "mirada", targetId: "queen" }),
    say("la mirás fijo."),
  ]), log, d20Campaign, context, d20Ruleset);
  await dm.turn({ ...player, mode: "combate", text: "Paso." });
  assert.ok(d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).combat.dodging.includes("queen"));
  await dm.turn({ ...player, mode: "combate", text: "Le clavo una mirada feroz a la reina." });
  const acted = resolvedRule(log, "act");
  assert.equal(acted?.type, "rule_resolved");
  assert.equal(acted.payload.args.disadvantage, undefined);
});

test("a manual roller answers the attack and damage rolls with /tirar", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const dm = new DmAgent(new Script([
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }),
    say("tu golpe alcanza a la reina."),
    say("tu golpe alcanza a la reina."),
  ]), log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({ ...player, mode: "combate", text, manualRolls: true });
  assert.match(await turn("Ataco a la reina."), /^Ana, tirá .*roll\(1d20 \+ .*\/tirar/);
  assert.equal(log.read().at(-1)?.type, "roll_requested");
  assert.match(await turn("Espero."), /roll\(1d20/);
  assert.match(await turn("/tirar 25"), /Esa tirada no vale para roll\(1d20/);
  assert.match(await turn("/tirar -20"), /Esa tirada no vale para roll\(1d20/);
  assert.match(await turn("/tirar 12.5"), /Esa tirada no vale para roll\(1d20/);
  assert.match(await turn("/tirar 24"), /^Ana, tirá .*roll\(\d+d\d+/);
  await turn("/tirar");
  const answers = log.read().flatMap((event) => event.type === "roll_answered" ? [event.payload] : []);
  assert.deepEqual(answers.map(({ by }) => by), ["player", "engine"]);
  assert.deepEqual(answers[0].answer, { faces: [20] });
  const attack = resolvedRule(log, "attack");
  assert.equal(attack?.type, "rule_resolved");
  assert.equal(attack.payload.rolls?.length, 2);
  assert.equal((attack.payload.outcome as AttackOutcome).hit, true);
  assert.doesNotThrow(() => replay(log.read(), d20Ruleset));
});

test("/tirar without an open roll is answered before the model runs", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const dm = new DmAgent(new Script([]), log, d20Campaign, context, d20Ruleset);
  assert.equal(await dm.turn({ ...player, mode: "combate", text: "/tirar 12", manualRolls: true }), "No hay ninguna tirada pendiente.");
});

test("seed 42: Matii's /tirar 9 answers the 1d6 + 3 (INT) staff damage roll", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 42, undefined, "mago", undefined, "Matii");
  const dm = new DmAgent(new Script([
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen", stat: "INT" }),
    say("tu bastón alcanza a la reina."),
  ]), log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({ ...player, mode: "combate", text, manualRolls: true });
  await turn("Golpeo a la reina con mi bastón.");
  const damagePrompt = await turn("/tirar 19");
  assert.match(damagePrompt, /^Matii, tirá daño: roll\(1d6 \+ 3 \(INT\)\)\./);
  const seq = log.read().at(-1)?.seq;
  const refusal = await turn("/tirar 20");
  assert.equal(log.read().at(-1)?.seq, seq);
  const narration = await turn("/tirar 9");
  const attack = resolvedRule(log, "attack");
  assert.equal(attack?.type, "rule_resolved", narration);
  const outcome = attack.payload.outcome as AttackOutcome;
  assert.deepEqual(outcome.damageRolls?.faces, [6]);
  assert.equal(outcome.damage, 9);
  assert.match(damagePrompt, /Respondé \/tirar con el total, incluido el modificador/);
  assert.match(refusal, /Esa tirada no vale.*entre 4 y 9/);
  assert.doesNotMatch(refusal, /Each die|must be/);
  const answered = log.read().find((event) => event.type === "roll_answered" && event.seq === (seq ?? 0) + 1);
  assert.ok(answered?.type === "roll_answered");
  assert.deepEqual(answered.payload.answer, { faces: [6] });
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("combat-chaotic-vs-coward T7-10: Mili's roll replies are accepted or told why not", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 42, undefined, "mago", undefined, "Mili");
  const dm = new DmAgent(new Script([
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen", stat: "INT" }),
    say("tu bastón alcanza a la reina."),
  ]), log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({ ...player, mode: "combate", text, manualRolls: true });
  assert.match(await turn("Golpeo a la reina con mi bastón."), /roll\(1d20 \+ 3 \(INT\) \+ 1 \(rango\)\)/);
  const seq = log.read().at(-1)?.seq;
  assert.equal(await turn("saqué 12 en el dado"),
    "Para anotar tu tirada usá /tirar: si el dado marcó 12, respondé /tirar 16; "
    + "si 12 ya incluye el modificador, respondé /tirar 12, o /tirar solo para que tire la mesa.");
  assert.match(await turn("No sé qué hacer."), /^Tu tirada sigue pendiente\. Mili, tirá ataque: roll\(/);
  assert.equal(await turn("/tirar 12 + 3"), "Esa tirada no vale para roll(1d20 + 3 (INT) + 1 (rango)): "
    + "Sumaste +3, pero el modificador es +4. Si el dado marcó 12, respondé /tirar 16, o /tirar solo para que tire la mesa.");
  assert.match(await turn("/tirar 30"), /: 30 supera el máximo posible \(24\)\. Respondé \/tirar con el total, incluido el modificador \(entre 5 y 24\)/);
  assert.equal(log.read().at(-1)?.seq, seq);
  assert.match(await turn("/tirar 12 + 4"), /^Mili, tirá daño: roll\(1d6 \+ 3 \(INT\)\)/);
  const answered = log.read().find((event) => event.type === "roll_answered");
  assert.ok(answered?.type === "roll_answered");
  assert.deepEqual(answered.payload.answer, { faces: [12] });
  await turn("9");
  const attack = resolvedRule(log, "attack");
  assert.equal(attack?.type, "rule_resolved");
  assert.deepEqual((attack.payload.outcome as AttackOutcome).damageRolls?.faces, [6]);
  assert.deepEqual(replay(log.read(), d20Ruleset), log.project());
});

test("a killing blow answered with /tirar is narrated as combat", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52, 1);
  const dm = new DmAgent(new Script([
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }),
    ...Array.from({ length: 4 }, () => say("La batalla termina.")),
  ]), log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({ ...player, mode: "combate", text, manualRolls: true });
  await turn("Ataco a la reina.");
  await turn("/tirar 20");
  const narration = await turn("/tirar");
  assert.equal(log.read().some((event) => event.type === "combat_ended"), true);
  assert.match(narration, /Reina Druida/);
  assert.match(narration, /daño|cae|derrot/);
});

test("an answered roll rolls back if the consuming rule cannot be saved", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-roll-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "canon.sqlite");
  const check = () => call("request_check", { playerId: "ana", stat: "FUE", dc: 12, reason: "empujar la roca" });
  const checkTurn = { ...player, mode: "combate" as const, text: "Empujo la roca.", manualRolls: true };
  const answer = { ...checkTurn, text: "/tirar 15" };
  let rollId: string;
  {
    using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52, undefined, false, path);
    const dm = new DmAgent(new Script([check()]), log, d20Campaign, context, d20Ruleset);
    await dm.turn(checkTurn);
    const requested = log.read().at(-1);
    assert.equal(requested?.type, "roll_requested");
    rollId = requested.payload.rollId;
    setCanonWriteFault(path, "rule_resolved");
    await assert.rejects(dm.turn(answer), /injected canon write failure/);
  }
  using reopened = disposableD20Log(path);
  assert.equal(reopened.read().at(-1)?.type, "roll_requested");
  assert.equal(reopened.project().rolls.get(rollId)?.status, "pending");
  setCanonWriteFault(path, null);
  const dm = new DmAgent(new Script([
    say("empujás la roca."), call("next_turn", {}), call("next_turn", {}), check(),
  ]), reopened, d20Campaign, context, d20Ruleset);
  await dm.turn(answer);
  assert.equal(reopened.project().rolls.get(rollId)?.status, "consumed");
  await dm.turn(checkTurn);
  assert.equal(reopened.read().at(-1)?.type, "roll_requested");
});

test("a hosted killing blow answered with /tirar leaves the epilogue to the table", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52, 1);
  const model = new Script([
    call("act", { actorId: "ana", abilityId: "atacar", targetId: "queen" }),
    say("entre las raíces se abre el portal. ¿qué vas a hacer, [[ana]]?"),
  ]);
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({
    ...player, mode: "combate", text, manualRolls: true, autoAdvanceCombat: true, deferClosingNarration: true,
  });
  assert.match(await turn("Ataco a la reina."), /roll\(1d20/);
  assert.match(await turn("/tirar 20"), /roll\(\d+d\d+/);
  const narration = await turn("/tirar");
  assert.equal(log.project().sessions.get(context.sessionId)?.sceneId, "gate");
  assert.match(narration, /puntos de daño/);
  assert.doesNotMatch(narration, /portal|[¿?]/i);
  assert.equal(model.replies.length, 1);
});

test("a check answered with /tirar tells the model what the hero attempted", async () => {
  using log = queenAtRange("cuerpo_a_cuerpo", "cuerpo_a_cuerpo", 52);
  const prompts: string[] = [];
  const replies = [
    call("request_check", { playerId: "ana", stat: "FUE", dc: 12, reason: "empujar la roca" }),
    say("Ana empuja la roca."),
  ];
  const model: DmModel = {
    async generate(_system, messages) {
      prompts.push(JSON.stringify(messages));
      return replies.shift() ?? say("Ana empuja la roca.");
    },
  };
  const dm = new DmAgent(model, log, d20Campaign, context, d20Ruleset);
  const turn = (text: string) => dm.turn({ ...player, mode: "combate", text, manualRolls: true });
  assert.match(await turn("Empujo la roca hacia la reina."), /tirá prueba de FUE: roll\(1d20/);
  await turn("/tirar 15");
  const check = resolvedRule(log, "check");
  assert.equal(check?.type, "rule_resolved");
  assert.equal(check.payload.args.reason, "empujar la roca");
  assert.match(prompts.at(-1)!, /resolvió su acción pendiente \(empujar la roca\)/);
});

test("a stunned boss turn tells players the lost action before her remaining attacks", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "maskeman", name: "Maskeman", job: "sanador",
    stats: { FUE: -1, AGI: 0, PER: 1, VIT: 2, INT: 3 },
    trainedSkills: ["medicina", "percibir", "persuadir"], startingWeapon: "maza",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const maskeman = { ...created.character, zone: "cuerpo_a_cuerpo" as const };
  const queen = createMonster("E", { id: "queen", name: "Reina Druida", isBoss: true, zone: "cuerpo_a_cuerpo" });
  log.record({ type: "set_sheet", playerId: maskeman.id, sheet: maskeman }, context);
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: maskeman.id, isPlayer: true, agi: maskeman.stats.AGI },
    { id: queen.id, isPlayer: false, agi: queen.agi, monster: queen },
  ] } }, context);
  log.record({ type: "start_combat", order: [maskeman.id, queen.id].map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: maskeman } } }, context);
  log.record({ type: "next_turn" }, context);
  const stunnedStart = log.record({
    type: "resolve_rule", action: "start_turn",
    args: { actor: { actorKind: "monster", sheet: { ...queen, conditions: [{ kind: "aturdido", sourceId: null }] } } },
  }, context);
  assert.equal(stunnedStart.type, "rule_resolved");
  assert.equal((stunnedStart.payload.outcome as { losesAction: boolean }).losesAction, true);

  const narrator = new Script([say("[[queen]] se tambalea aturdida entre las raíces húmedas. el aire huele a musgo.")]);
  const brain = new Script([
    call("attack", { attackerId: "queen", targetId: "maskeman" }),
    call("attack", { attackerId: "queen", targetId: "maskeman" }),
    say("la reina ataca."),
  ]);
  const dm = new DmAgent({ generate: brain.generate.bind(brain), narrator }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    playerId: "queen", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno de la reina.",
  });

  const attacks = log.read().filter((event) => event.type === "rule_resolved" && event.payload.action === "attack");
  assert.equal(attacks.length, 2);
  const lostAction = "Reina Druida pierde una de sus 3 acciones por el aturdimiento.";
  assert.equal(narration.startsWith(lostAction), true, narration);
  assert.equal(narration.match(/aturd/gi)?.length, 1, narration);
  assert.equal(narration.match(/Reina Druida ataca a Maskeman/g)?.length, 2, narration);
});

test("a stunned one-action monster tells players it lost its action instead of ending without attacking", async () => {
  using log = disposableD20Log();
  log.initialize(d20Campaign, 42, context);
  log.record({ type: "move_party", locationId: "southern_dungeon" }, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "maskeman", name: "Maskeman", job: "sanador",
    stats: { FUE: -1, AGI: 0, PER: 1, VIT: 2, INT: 3 },
    trainedSkills: ["medicina", "percibir", "persuadir"], startingWeapon: "maza",
  }, rngDice(() => assert.fail("Character creation does not roll")));
  assert.equal(created.kind, "character_created");
  const maskeman = { ...created.character, zone: "cuerpo_a_cuerpo" as const };
  const wolf = createMonster("E", { id: "wolf", name: "Lobo", isBoss: false, zone: "cuerpo_a_cuerpo" });
  log.record({ type: "set_sheet", playerId: maskeman.id, sheet: maskeman }, context);
  log.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: maskeman.id, isPlayer: true, agi: maskeman.stats.AGI },
    { id: wolf.id, isPlayer: false, agi: wolf.agi, monster: wolf },
  ] } }, context);
  log.record({ type: "start_combat", order: [maskeman.id, wolf.id].map((id, i) => ({ id, initiative: -i })) }, context);
  log.record({ type: "next_turn" }, context);
  log.record({ type: "resolve_rule", action: "start_turn", args: { actor: { actorKind: "character", sheet: maskeman } } }, context);
  log.record({ type: "next_turn" }, context);
  log.record({
    type: "resolve_rule", action: "start_turn",
    args: { actor: { actorKind: "monster", sheet: { ...wolf, conditions: [{ kind: "aturdido", sourceId: null }] } } },
  }, context);

  const dm = new DmAgent(new Script([say("el lobo no puede atacar.")]), log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    playerId: "wolf", mode: "combate", autoAdvanceCombat: true, text: "Dirigí el turno del lobo.",
  });
  assert.equal(narration, "Lobo pierde su acción por el aturdimiento.");
  assert.equal(log.read().filter((event) => event.type === "rule_resolved" && event.payload.action === "attack").length, 0);
});

test("a multi-action turn with a retreat resolves the in-range spell instead of burning the turn on an out-of-range melee swing", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 42, 60, "mago", undefined, "Mili");
  const initialMp = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).party[0].mp;
  const declaration = "Voy a intentar lanzarle un Proyectil Arcano mientras me muevo un poco para atrás y le tiro un bastonazo por las dudas";
  const model = new Script([
    { calls: [
      { id: "move", name: "combat_move", args: { actorId: "ana", action: "step", targetZone: "lejos" } },
      { id: "melee", name: "act", args: { actorId: "ana", abilityId: "atacar", targetId: "queen" } },
    ] },
    call("act", { actorId: "ana", abilityId: "proyectil_arcano", targetId: "queen" }),
    say("te alejás y disparás el proyectil arcano."),
  ]);
  const narrator = new Script([say("el aire vibra con la chispa arcana.")]);
  const dm = new DmAgent({ generate: model.generate.bind(model), narrator }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: declaration,
  });

  const initialPrompt = JSON.parse((model.prompts[0].messages[0] as { role: "user"; text: string }).text);
  const abilities = initialPrompt.canon.party[0].abilities as { id: string; name: string; range?: string }[];
  assert.equal(abilities.find(({ id }) => id === "atacar")?.range, "cuerpo_a_cuerpo");
  assert.equal(abilities.find(({ id }) => id === "proyectil_arcano")?.range, "lejos");

  const meleeRejection = model.prompts[1].messages.at(-1);
  assert.equal(meleeRejection?.role, "tool");
  assert.doesNotMatch(JSON.stringify(meleeRejection.result), /próximo turno/i);
  assert.match(JSON.stringify(meleeRejection.result), /acción en este turno/i);

  const skillEvent = resolvedRule(log, "use_skill");
  assert.ok(skillEvent, narration);
  const after = d20Canon(log.project(), log.read(), context.sessionId, d20Campaign).party[0];
  assert.equal(after.zone, "lejos");
  assert.equal(after.mp, initialMp - 1);
  assert.match(narration, /Proyectil arcano/i);
  assert.doesNotMatch(narration, /El golpe no llega hasta ahí/i);
  assert.doesNotMatch(narration, /próximo turno/i);
});

test("multi-action intent verification accepts one declared action and ignores a follow-up action-limit rejection", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 42, 60, "mago", undefined, "Mili");
  const declaration = "Voy a intentar lanzarle un Proyectil Arcano mientras me muevo un poco para atrás y le tiro un bastonazo por las dudas";
  const verifierSystems: string[] = [];
  const verifier = withActionIntentCheck({
    async generate(system, messages) {
      verifierSystems.push(system);
      const input = messages[0];
      assert.equal(input.role, "user");
      const intent: ActionIntent = JSON.parse(input.text);
      return say(intent.maneuver.id === "proyectil_arcano" || intent.maneuver.id === "atacar" ? "SI" : "NO");
    },
  });
  const script = new Script([
    { calls: [
      { id: "move", name: "combat_move", args: { actorId: "ana", action: "step", targetZone: "lejos" } },
      { id: "spell", name: "act", args: { actorId: "ana", abilityId: "proyectil_arcano", targetId: "queen" } },
      { id: "melee", name: "act", args: { actorId: "ana", abilityId: "atacar", targetId: "queen" } },
    ] },
    say("retrocedés y lanzás el proyectil."),
  ]);
  const narrator = new Script([say("el destello arcano cruza la bóveda.")]);
  const model = Object.assign(script, {
    narrator,
    verifyActionIntent: verifier.verifyActionIntent?.bind(verifier),
  });
  const narration = await new DmAgent(model, log, d20Campaign, context, d20Ruleset).turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: declaration,
  });

  assert.ok(verifierSystems.length >= 1);
  assert.match(verifierSystems[0], /más de una acción/i);
  assert.ok(resolvedRule(log, "use_skill"));
  assert.match(narration, /Proyectil arcano/i);
  assert.doesNotMatch(narration, /No lográs llevar a cabo la maniobra/i);
  assert.doesNotMatch(narration, /El golpe no llega hasta ahí/i);
});

test("register_ability does not erase an earlier failed combat action refusal", async () => {
  using log = queenAtRange("cerca", "cuerpo_a_cuerpo", 42, 60, "mago", undefined, "Mili");
  const model = new Script([
    { calls: [
      { id: "move", name: "combat_move", args: { actorId: "ana", action: "step", targetZone: "lejos" } },
      { id: "melee", name: "act", args: { actorId: "ana", abilityId: "atacar", targetId: "queen" } },
    ] },
    call("register_ability", torch),
    say("te alejás sin atacar."),
    say("no llega el golpe."),
  ]);
  const narrator = new Script([say("el aire queda quieto.")]);
  const dm = new DmAgent({ generate: model.generate.bind(model), narrator }, log, d20Campaign, context, d20Ruleset);
  const narration = await dm.turn({
    ...player, mode: "combate", autoAdvanceCombat: true, text: "Retrocedo y le tiro un bastonazo a la Reina Druida.",
  });

  assert.match(narration, /El golpe no llega hasta ahí/i);
});
