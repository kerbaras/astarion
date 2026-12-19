import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { objectiveOutcome, openEnding, projectScene, replay, rngDice } from "../src/index.js";
import type { Command } from "../src/index.js";
import { d20Ruleset } from "../src/rulesets/d20/index.js";
import { SqliteCanonLog } from "../src/sqlite.js";

const context = { sessionId: "first", actor: "dm" };
const cause = { sourceId: "ana" };
const canonDemo: CampaignPackageV2 = JSON.parse(readFileSync(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url), "utf8"));

function canonDemoRun(seed: number) {
  const log = new SqliteCanonLog(":memory:", d20Ruleset);
  log.initialize(canonDemo, seed, context);
  const record = (command: Record<string, unknown>) => log.record(command as Command, context);
  const created = d20Ruleset.resolve({
    kind: "create_character", id: "ana", name: "Ana", job: "mago",
    stats: { FUE: 3, INT: 2, VIT: 1, AGI: 0, PER: -1 },
    trainedSkills: ["medicina", "sigilo", "percibir"], startingWeapon: "baston",
    consumables: { pocion_vida: 0, pocion_mana: 0 },
  }, rngDice(() => 1));
  assert.equal(created.kind, "character_created");
  record({ type: "set_sheet", playerId: "ana", sheet: created.character });
  record({ type: "enter_scene", sceneId: "crossroads", cause });
  const travel = (sceneId: string, routeId: string) => record({ type: "travel", sceneId, routeId, actorIds: ["ana"], cause });
  const deal = (sceneId: string, npcId: string, offerId: string) =>
    record({ type: "npc_dialogue", sceneId, npcId, recipients: ["ana"], response: { kind: "deal", offerId }, cause });
  const transition = (sceneId: string, featureId: string, transitionId: string) =>
    record({ type: "transition_feature", sceneId, featureId, transitionId, cause });
  const scene = () => projectScene(log.project(), context.sessionId);
  return { log, record, travel, deal, transition, scene };
}

test("Ink and Iron cannot reach the theft ending until the ledger is taken", () => {
  const kit: CampaignPackageV2 = JSON.parse(readFileSync(new URL("../../../../campaigns/ink-and-iron/kit.json", import.meta.url), "utf8"));
  const log = new SqliteCanonLog(":memory:");
  try {
    log.initialize(kit, 42, context);
    log.record({ type: "resolve_rule", action: "create_scoundrel", args: { scoundrel: { id: "ana", name: "Ana" } } }, context);
    log.record({ type: "set_sheet", playerId: "ana", sheet: { id: "ana", name: "Ana", job: "asesino" } }, context);
    log.record({ type: "enter_scene", sceneId: "printworks", cause }, context);
    const escape = () => log.record({ type: "travel", sceneId: "printworks", routeId: "alley_route", actorIds: ["ana"], cause }, context);
    assert.throws(escape, /Feature window has not reached a final state/);
    assert.equal(objectiveOutcome(log.project(), context.sessionId), undefined);
    log.record({ type: "transition_feature", sceneId: "printworks", featureId: "window", transitionId: "take_ledger", cause }, context);
    escape();
    assert.equal(objectiveOutcome(log.project(), context.sessionId)?.achieved, true);
  } finally { log.close(); }
});

test("dry sluice: authored social and stealth routes open from committed deals and Features, and the finale records the objective", () => {
  const run = canonDemoRun(2);
  try {
    assert.equal(run.log.project().sceneWorld?.topology.id, "compuerta_seca");
    assert.throws(() => run.travel("crossroads", "paso_vigia"), /not open: deal promesa_rastreador with vigia is not struck/);
    const terms = run.deal("crossroads", "vigia", "promesa_rastreador");
    assert.equal(terms.type, "npc_utterance");
    assert.throws(() => run.deal("crossroads", "vigia", "promesa_rastreador"), /already struck/);
    run.travel("crossroads", "paso_vigia");
    assert.equal(run.scene()?.id, "boveda_de_raices");

    assert.throws(() => run.travel("boveda_de_raices", "irrupcion_forzada"), /no clock in boveda_de_raices is full/);
    assert.throws(() => run.travel("boveda_de_raices", "abrirse_paso_boveda"), /vigia is not defeated/);
    assert.throws(() => run.travel("boveda_de_raices", "seguir_mecanismo"), /clue mecanismo_baldosa is not discovered/);
    run.record({ type: "npc_dialogue", sceneId: "boveda_de_raices", npcId: "vigia", recipients: ["ana"],
      response: { kind: "answer", clueId: "mecanismo_baldosa" }, cause });
    run.travel("boveda_de_raices", "seguir_mecanismo");
    assert.equal(run.scene()?.id, "camara_del_portal");
    assert.equal(objectiveOutcome(run.log.project(), context.sessionId), undefined);

    assert.throws(() => run.travel("camara_del_portal", "pacto_con_reina"), /not open/);
    run.deal("camara_del_portal", "queen", "tregua_del_sello");
    run.travel("camara_del_portal", "pacto_con_reina");
    const state = run.log.project();
    assert.equal(projectScene(state, context.sessionId)?.terminal, true);
    const outcome = objectiveOutcome(state, context.sessionId);
    assert.equal(outcome?.route.id, "pacto_con_reina");
    assert.equal(outcome?.objective?.id, state.generatedWorld?.objectiveId);
    assert.equal(outcome?.achieved, true);
    assert.deepEqual(run.log.project(), state);
  } finally { run.log.close(); }
});

test("flooded sluice has no travel exit, yet stealth Features and clues reach a finale that can miss the objective", () => {
  const run = canonDemoRun(0);
  try {
    assert.equal(run.log.project().sceneWorld?.topology.id, "compuerta_inundada");
    assert.ok(run.scene()?.reachableExits.every(({ method }) => method !== "travel"));
    assert.throws(() => run.travel("crossroads", "cruzar_pasarela"), /Feature pasarela_alta has not reached a final state/);
    run.transition("crossroads", "pasarela_alta", "atar_cuerda");
    run.travel("crossroads", "cruzar_pasarela");

    run.transition("boveda_de_raices", "reja_boveda", "forzar_reja");
    assert.throws(() => run.travel("boveda_de_raices", "colarse_por_reja"), /not reached a final state/);
    run.transition("boveda_de_raices", "reja_boveda", "abrir_reja");
    run.travel("boveda_de_raices", "colarse_por_reja");

    run.deal("camara_del_portal", "rastreador", "ruta_de_escape");
    run.travel("camara_del_portal", "evacuar_con_rastreador");
    const outcome = objectiveOutcome(run.log.project(), context.sessionId);
    assert.equal(outcome?.objective?.id, "contener_la_brecha");
    assert.equal(outcome?.route.id, "evacuar_con_rastreador");
    assert.equal(outcome?.achieved, false);
  } finally { run.log.close(); }
});

test("an open ending is any met route into the finale, one that fulfils the objective first", () => {
  const run = canonDemoRun(0);
  try {
    const ending = () => {
      const open = openEnding(run.log.project(), context.sessionId);
      return open && { routeId: open.route.id, here: open.here, objectiveMet: open.objectiveMet };
    };
    run.transition("crossroads", "pasarela_alta", "atar_cuerda");
    run.travel("crossroads", "cruzar_pasarela");
    run.transition("boveda_de_raices", "reja_boveda", "forzar_reja");
    run.transition("boveda_de_raices", "reja_boveda", "abrir_reja");
    run.travel("boveda_de_raices", "colarse_por_reja");
    assert.equal(ending(), undefined);
    run.deal("camara_del_portal", "rastreador", "ruta_de_escape");
    assert.deepEqual(ending(), { routeId: "evacuar_con_rastreador", here: true, objectiveMet: false },
      "the escape deal opens the finale before the seal is stabilized, without containing the breach");
    run.deal("camara_del_portal", "queen", "alianza_de_contencion");
    assert.deepEqual(ending(), { routeId: "aliarse_con_reina", here: true, objectiveMet: true });
  } finally { run.log.close(); }
});

test("an escorted NPC follows two routes, then stays where the party leaves them", () => {
  const run = canonDemoRun(0);
  const talk = (sceneId: string, npcId: string, response: Record<string, unknown>) =>
    run.record({ type: "npc_dialogue", sceneId, npcId, recipients: ["ana"], response, cause });
  try {
    assert.throws(() => talk("crossroads", "rastreador", { kind: "escort" }), /not present/);
    talk("crossroads", "mensajero", { kind: "deal", offerId: "paso_del_mensajero", escort: true });
    assert.throws(() => talk("crossroads", "mensajero", { kind: "escort" }), /already escorting/);
    run.travel("crossroads", "escoltar_mensajero");
    assert.deepEqual([...run.scene()!.npcs.keys()].filter((id) => id === "mensajero"), ["mensajero"]);
    run.deal("boveda_de_raices", "vigia", "salvoconducto_contencion");
    run.travel("boveda_de_raices", "entregar_sello_mensajero");
    assert.equal(run.scene()?.id, "camara_del_portal");
    assert.ok(run.scene()?.npcs.has("mensajero"));
    assert.deepEqual(projectScene(replay(run.log.read()), context.sessionId), run.scene());
    talk("camara_del_portal", "mensajero", { kind: "fear" });
    talk("camara_del_portal", "mensajero", { kind: "part" });
    run.travel("camara_del_portal", "volver_boveda_inundada");
    assert.ok(!run.scene()?.npcs.has("mensajero"), "the authored placement must not respawn him");
    assert.throws(() => talk("boveda_de_raices", "mensajero", { kind: "fear" }), /not present/);
    run.travel("boveda_de_raices", "entregar_sello_mensajero");
    assert.ok(run.scene()?.npcs.has("mensajero"), "he is still where we parted");
    assert.deepEqual(projectScene(replay(run.log.read()), context.sessionId), run.scene());
    talk("camara_del_portal", "mensajero", { kind: "escort" });
    assert.equal(run.scene()?.npcs.get("mensajero")?.escorting, true);
  } finally { run.log.close(); }
});

test("an objective requiring a promised handoff stays unachieved until that payoff is committed", () => {
  const withoutHandoff = canonDemoRun(1);
  try {
    assert.equal(withoutHandoff.log.project().sceneWorld?.topology.id, "compuerta_inundada");
    withoutHandoff.record({
      type: "npc_dialogue", sceneId: "crossroads", npcId: "herbalista", recipients: ["ana"],
      response: { kind: "answer", clueId: "carta_de_contencion" }, cause,
    });
    withoutHandoff.record({
      type: "npc_dialogue", sceneId: "crossroads", npcId: "mensajero", recipients: ["ana"],
      response: { kind: "deal", offerId: "paso_del_mensajero", escort: true }, cause,
    });
    withoutHandoff.travel("crossroads", "escoltar_mensajero");
    withoutHandoff.transition("boveda_de_raices", "reja_boveda", "forzar_reja");
    withoutHandoff.transition("boveda_de_raices", "reja_boveda", "abrir_reja");
    withoutHandoff.travel("boveda_de_raices", "colarse_por_reja");
    withoutHandoff.deal("camara_del_portal", "queen", "alianza_de_contencion");
    withoutHandoff.travel("camara_del_portal", "aliarse_con_reina");
    const outcome = objectiveOutcome(withoutHandoff.log.project(), context.sessionId);
    assert.equal(outcome?.objective?.id, "extraer_al_mensajero");
    assert.equal(outcome?.route.id, "aliarse_con_reina");
    assert.equal(outcome?.achieved, false, "promising to open the letter is not delivering the proof");
  } finally { withoutHandoff.log.close(); }

  const withHandoff = canonDemoRun(1);
  try {
    withHandoff.record({
      type: "npc_dialogue", sceneId: "crossroads", npcId: "mensajero", recipients: ["ana"],
      response: { kind: "deal", offerId: "paso_del_mensajero", escort: true }, cause,
    });
    withHandoff.travel("crossroads", "escoltar_mensajero");
    withHandoff.record({
      type: "npc_dialogue", sceneId: "boveda_de_raices", npcId: "mensajero", recipients: ["ana"],
      response: { kind: "answer", clueId: "carta_de_contencion" }, cause,
    });
    withHandoff.transition("boveda_de_raices", "reja_boveda", "forzar_reja");
    withHandoff.transition("boveda_de_raices", "reja_boveda", "abrir_reja");
    withHandoff.travel("boveda_de_raices", "colarse_por_reja");
    withHandoff.deal("camara_del_portal", "queen", "alianza_de_contencion");
    withHandoff.travel("camara_del_portal", "aliarse_con_reina");
    const outcome = objectiveOutcome(withHandoff.log.project(), context.sessionId);
    assert.equal(outcome?.objective?.id, "extraer_al_mensajero");
    assert.equal(outcome?.achieved, true);
    assert.deepEqual(objectiveOutcome(replay(withHandoff.log.read()), context.sessionId), outcome);
  } finally { withHandoff.log.close(); }
});

test("the messenger handoff only credits the objective if its recipient reaches the ending", () => {
  for (const escort of [false, true]) {
    const run = canonDemoRun(1);
    try {
      run.record({
        type: "npc_dialogue", sceneId: "crossroads", npcId: "mensajero", recipients: ["ana"],
        response: { kind: "deal", offerId: "paso_del_mensajero", escort: true }, cause,
      });
      run.travel("crossroads", "escoltar_mensajero");
      run.record({
        type: "handoff_clue", sceneId: "boveda_de_raices", clueId: "carta_de_contencion",
        playerId: "ana", fromId: "mensajero", toId: "vigia", cause,
      });
      if (escort) {
        run.record({
          type: "npc_dialogue", sceneId: "boveda_de_raices", npcId: "vigia", recipients: ["ana"],
          response: { kind: "deal", offerId: "salvoconducto_contencion", escort: true }, cause,
        });
        run.travel("boveda_de_raices", "entregar_sello_mensajero");
      } else {
        run.transition("boveda_de_raices", "reja_boveda", "forzar_reja");
        run.transition("boveda_de_raices", "reja_boveda", "abrir_reja");
        run.travel("boveda_de_raices", "colarse_por_reja");
      }
      assert.equal(run.scene()?.npcs.has("vigia"), escort);
      run.deal("camara_del_portal", "queen", "alianza_de_contencion");
      run.travel("camara_del_portal", "aliarse_con_reina");
      assert.equal(run.scene()?.npcs.has("vigia"), escort);
      const outcome = objectiveOutcome(replay(run.log.read()), context.sessionId);
      assert.equal(outcome?.objective?.id, "extraer_al_mensajero");
      assert.equal(outcome?.achieved, escort);
    } finally { run.log.close(); }
  }
});
