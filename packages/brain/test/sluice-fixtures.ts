import type { TestContext } from "node:test";
import { replay } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { executeTurnPlan } from "../src/turn-plan-executor.js";
import type { PlanExecutionResult } from "../src/turn-plan-executor.js";
import type { TurnPlanIntent } from "../src/turn-plan.js";

export function sluiceKit(dc = 12): CampaignPackageV2 {
  const door = { type: "feature" as const, featureId: "door" };
  const failure = [{ type: "clock" as const, clockId: "alarm", amount: 1 }];
  return {
    schemaVersion: 2,
    id: "sluice_kit",
    title: "La Compuerta",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es",
    toneNotes: ["Rioplatense voseo"],
    contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "Sur" }],
      topologies: [{
        id: "sluice",
        entrySceneId: "yard",
        scenes: [
          {
            id: "yard",
            name: "Patio de la compuerta",
            regionId: "south",
            x: 0,
            y: 0,
            sensoryFrame: "El agua golpea la reja oxidada bajo una lluvia fina.",
            question: "¿Cómo entran a la compuerta?",
            npcIds: ["guard"],
            features: [
              {
                id: "door",
                name: "Puerta trabada",
                initialState: "locked",
                states: ["locked", "forced", "open"],
                transitions: [
                  { id: "force", from: "locked", to: "forced", action: "Forzar la puerta" },
                  { id: "open", from: "forced", to: "open", action: "Empujar la puerta" },
                ],
              },
              {
                id: "lantern",
                name: "Farol del patio",
                initialState: "unlit",
                states: ["unlit", "lit"],
                transitions: [
                  { id: "light", from: "unlit", to: "lit", action: "Encender el farol" },
                ],
              },
            ],
            clocks: [{
              id: "alarm",
              name: "Alarma",
              segments: 2,
              signal: "Pasos apresurados resuenan adentro.",
              onFillComplicationId: "bell",
            }],
            checks: [{
              id: "force_door",
              target: door,
              stat: "FUE",
              dc,
              reason: "Forzar la puerta trabada",
              help: "Sostengo la hoja para hacer palanca",
              success: [{ ...door, transitionId: "force" }],
              failure,
              natural20: [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }],
              natural1: failure,
            }],
          },
          {
            id: "inside",
            name: "Sala de cadenas",
            regionId: "south",
            x: 0,
            y: -1,
            sensoryFrame: "Cadenas húmedas cuelgan sobre el canal negro.",
            question: "¿Qué hacen ahora?",
            npcIds: ["guard"],
            features: [{ id: "door", name: "Puerta interior", initialState: "locked", states: ["locked"] }],
          },
          {
            id: "end",
            name: "Salida del dique",
            regionId: "south",
            x: 0,
            y: -2,
            sensoryFrame: "La compuerta cede y el paso hacia el valle queda despejado.",
            question: "¿Qué hacen ahora?",
            terminal: true,
            npcIds: [],
            features: [],
          },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "talk", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
          { id: "enter_travel", from: "yard", to: "inside", method: "travel", requires: [] },
          { id: "back", from: "inside", to: "yard", method: "travel", requires: [] },
          { id: "walk", from: "inside", to: "end", method: "travel", requires: [] },
          { id: "shortcut", from: "yard", to: "end", method: "travel", requires: ["search"] },
        ],
      }],
      npcs: [{
        id: "guard",
        name: "Sereno",
        archetype: "Centinela",
        want: "Mantener el dique seguro",
        fear: "Inundación",
        boundary: "No abrir la brecha sin garantía",
        voice: "Seco",
        offers: [{ id: "proof", terms: "Demostrar que el dique está firme", cost: "Esperar inspección" }],
      }],
      clues: [{
        id: "latch",
        fact: "El pestillo oculto abre la puerta trabada",
        discoveries: [
          { topologyId: "sluice", sceneId: "yard", featureId: "door", method: "inspect" },
          { topologyId: "sluice", sceneId: "yard", npcId: "guard", method: "ask", gate: { featureId: "door", state: "forced", refusal: "Primero aseguren la puerta." } },
        ],
      }],
      objectives: [{ id: "entry", topologyId: "sluice", goal: "Entrar al dique", routeIds: ["fight", "talk", "search"] }],
      complications: [{ id: "bell", topologyId: "sluice", sceneId: "yard", cue: "Suena una campana." }],
      twists: [],
      bosses: [],
      palettes: [],
    },
  };
}

export function makeSheet(id: string, name: string): CharacterSheet {
  return {
    id,
    name,
    job: "guerrero",
    weapon: "mandoble",
    armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo"],
    jobSkills: [],
    level: 1,
    xp: 0,
    hp: 10,
    maxHp: 10,
    mp: 1,
    maxMp: 1,
    inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [],
    caido: false,
    zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
}

export function setupStore(t: TestContext, dc = 12, kit = sluiceKit(dc)) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  store.initialize(kit, 7, { ...ctx, actor: "setup" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "ana", sheet: makeSheet("ana", "Ana") }, { ...ctx, actor: "setup" });
  store.record({ type: "set_sheet", playerId: "bea", sheet: makeSheet("bea", "Bea") }, { ...ctx, actor: "setup" });
  return { store, ctx };
}

export function combatTable(t: TestContext, dc = 12, kit = sluiceKit(dc)) {
  const { store, ctx } = setupStore(t, dc, kit);
  const state = () => replay(store.read(), d20Ruleset);
  const executions: PlanExecutionResult[] = [];
  let turn = 1;
  const play = (actor: string, intent: Omit<TurnPlanIntent, "id" | "actor" | "span">, text = `${actor} actúa`) => {
    const execution = executeTurnPlan({
      runId: "run_1", turn, sequence: store.read().at(-1)!.seq,
      inputs: [{ seat: actor, text }],
      intents: [{ id: `i${turn}`, actor, span: text, ...intent } as TurnPlanIntent],
    }, store, ctx, { manualRolls: false, heldDeclarations: executions.at(-1)?.heldDeclarations });
    turn++;
    executions.push(execution);
    return execution;
  };
  const combat = () => state().sessions.get(ctx.sessionId)?.combat;
  const rules = (action: string) => store.read().filter((event): event is Extract<CanonEvent, { type: "rule_resolved" }> =>
    event.type === "rule_resolved" && event.payload.action === action);
  return { store, ctx, state, play, combat, rules, executions };
}
