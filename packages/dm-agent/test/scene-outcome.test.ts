import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { objectiveOutcome, replay, resumeRule } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { createMonster, d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { DmModel, Message, Reply, Tool } from "../src/model.js";
import { advanceCombat } from "../src/combat-driver.js";
import { d20Canon } from "../src/d20.js";
import { committedFindings, publicFinding } from "../src/findings.js";
import { chimeInInstructions } from "@astarion/narrator/chime-in";
import { createDefaultContextSystem } from "../src/context-system.js";
import type { DmContextSystemOption } from "../src/context-system.js";
import { MultiplayerGame } from "../src/multiplayer.js";
import { tablePacing } from "../src/table-pacing.js";
import { ProviderRejection } from "../src/providers.js";
import { readGroupSpeech, reviewProse } from "@astarion/narrator/prose-gate";
import { buildNarrationContext } from "@astarion/narrator/narration-context";
import { narrateSceneOutcome } from "@astarion/narrator/narrator";
import { playerScene } from "../src/player-panels.js";
import { tableRollResults } from "../src/table-display.js";
import { tableKnowledge } from "../src/table-knowledge.js";
import { loadDemoKitCampaign } from "../src/text-session.js";
import { adventureEnding, buildSceneOutcome, checkNarration, publicCombatLabel, renderedOutcomeKeys, renderSceneOutcome, sessionRecap, withheldNames } from "../src/scene-outcome.js";
import type { SceneOutcome } from "../src/scene-outcome.js";
import { completedConditionalDepartures, executeTurnPlan, narrateTurnOutcome } from "../src/turn-plan-executor.js";
import { terminalRewardCommands } from "../src/terminal-reward.js";

for (const reasons of [undefined, {}, { grounding: "Un resultado inventado.", extra: "Comentario extra." }]) {
  test(`a hard score blocks with incomplete or extra reasons: ${JSON.stringify(reasons)}`, async () => {
    const review = await reviewProse({ async generate() {
      return { text: JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2,
        failForward: 2, grounding: 0, droppedAction: 2, flat: 2 }, reasons }) };
    } }, "Se rindió.", { facts: {}, sealedReplies: [], committedAttacks: [] }, 1, () => true);
    assert.equal(review.accepted, false);
    assert.ok(review.hard?.grounding);
    assert.equal(review.soft, undefined);
  });
}
import type { PlanExecutionResult } from "../src/turn-plan-executor.js";
import { buildPlanContext, planTurn, turnPlanDraftSchema, turnPlanIntentSchema } from "../src/turn-plan.js";
import type { TurnPlan, TurnPlanDraft, TurnPlanIntent } from "../src/turn-plan.js";

const SECRET = "La reina duerme bajo el dique";

test("model names in public prose are hard failures unless part of an authored name", async () => {
  const model = { async generate() {
    return { text: JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2,
      failForward: 2, grounding: 2, droppedAction: 2, flat: 2 } }) };
  } };
  const evidence = { facts: {}, sealedReplies: [{ text: "Les agradezco la Tierra preocupación." }],
    committedAttacks: [], authoredNames: ["Puerta del Sol"] };
  for (const draft of ["«Les agradezco la Tierra preocupación.»", "Terra baja.", "La puerta cede. Sol toma nota."]) {
    const review = await reviewProse(model, draft, evidence, 1, () => true);
    assert.equal(review.accepted, false);
    assert.ok(review.hard?.stubs);
  }
  assert.equal((await reviewProse(model, "Cruzan la Puerta del Sol bajo el sol.", evidence, 1, () => true)).accepted, true);
});

test("narration cannot omit or contradict a sealed partial answer", () => {
  const fact = "Bea: el consejo firma los avisos. No figura quién paga.";
  const outcome: SceneOutcome = {
    scene: null, party: ["Bea"], motifs: [], recentImagery: [], callbacks: [], invitation: null,
    beats: [{ ref: "question:notice", kind: "event", fact, numbers: [],
      questionOutcome: { status: "partially_answered", text: fact } }],
  };
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
  for (const text of ["Bea mira los avisos.", "Bea: el consejo firma los avisos.",
    "Bea: el consejo paga.", fact + " El consejo paga."]) {
    const draft = goodDraft(outcome);
    draft.segments[0].text = text;
    assert.match(checkNarration(outcome, draft).join(), /question:notice/u);
  }
});

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "voices_kit", title: "Las voces del dique",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es", toneNotes: ["Rioplatense voseo"], contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "Sur" }],
      topologies: [{
        id: "dique", entrySceneId: "yard",
        scenes: [
          {
            id: "yard", name: "Patio del dique", regionId: "south", x: 0, y: 0,
            sensoryFrame: "El agua golpea la reja oxidada.", question: "¿Cómo cruzan el dique?",
            npcIds: ["guard", "herbalist"],
            features: [
              { id: "lantern", name: "Farol del patio", initialState: "unlit", states: ["unlit", "lit"],
                transitions: [{ id: "light", from: "unlit", to: "lit", action: "Encender el farol" }] },
              { id: "door", name: "Puerta trabada", initialState: "locked", states: ["locked"] },
            ],
          },
          {
            id: "inside", name: "Sala de cadenas", regionId: "south", x: 0, y: -1,
            sensoryFrame: "Cadenas húmedas cuelgan sobre el canal negro.", question: "¿Qué hacen ahora?",
            npcIds: ["guard"], features: [],
          },
          {
            id: "end", name: "Salida del dique", regionId: "south", x: 0, y: -2, terminal: true,
            sensoryFrame: "El paso hacia el valle queda despejado.", question: "¿Qué hacen ahora?", npcIds: [], features: [],
          },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "bargain", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
          { id: "walk", from: "yard", to: "inside", method: "travel", requires: [] },
          { id: "finish", from: "inside", to: "end", method: "travel", requires: [] },
        ],
      }],
      npcs: [
        { id: "guard", name: "Sereno", archetype: "Centinela", want: "Cuidar el dique", fear: "La crecida",
          boundary: "No abro la brecha sin garantía.", voice: "Seco y cortante; voseo breve.",
          offers: [{ id: "proof", terms: "Probar que el dique aguanta", cost: "Esperar la ronda" }] },
        { id: "herbalist", name: "Ilse", archetype: "Herbolaria", want: "Juntar musgo", fear: "El fuego",
          boundary: "No hablo de la reina.", voice: "Serena y susurrada; imágenes de savia.", offers: [] },
        { id: "queen", name: "Reina Ceniza", archetype: "Tirana", want: "Dormir", fear: "El sol",
          boundary: "Nada.", voice: "Grave.", offers: [] },
      ],
      clues: [
        { id: "latch", fact: "Un pestillo oculto abre la reja",
          discoveries: [{ topologyId: "dique", sceneId: "yard", npcId: "herbalist", method: "ask",
            answer: "Bajo el musgo hay un pestillo, tocalo despacio." }] },
        { id: "secret", fact: SECRET,
          discoveries: [{ topologyId: "dique", sceneId: "yard", featureId: "door", method: "inspect" }] },
      ],
      objectives: [{ id: "cross", topologyId: "dique", goal: "Cruzar el dique", routeIds: ["fight", "bargain", "search"] }],
      complications: [], twists: [], bosses: [],
      palettes: [
        { id: "lluvia", regionId: "south", details: ["Llovizna sobre la reja oxidada", "Charcos con reflejos de farol"] },
        { id: "ceniza", regionId: "south", details: ["Ceniza tibia flotando en el aire", "Olor a hierro mojado"] },
      ],
    },
  };
}

function sheet(id: string, name: string): CharacterSheet {
  return {
    id, name, job: "guerrero", weapon: "mandoble", armor: "ninguna",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: ["atletismo"], jobSkills: [],
    level: 1, xp: 0, hp: 10, maxHp: 10, mp: 1, maxMp: 1,
    inventory: { weapons: ["mandoble"], armors: [], coins: 5, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [], caido: false, zone: "cerca",
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
}

/** The voices kit with authored stakes checks in the yard: one that ticks a clock on failure, one that reveals a clue. */
function checkKit(): CampaignPackageV2 {
  const campaign = kit();
  const yard = campaign.kit.topologies[0].scenes[0];
  yard.clocks = [{ id: "crecida", name: "La crecida", segments: 2, signal: "El agua sube por la reja", onFillComplicationId: "desborde" },
    { id: "vigia", name: "El vigía", segments: 3, signal: "Una sombra se asoma al muro", onFillComplicationId: "desborde" }];
  const tick = { type: "clock" as const, clockId: "crecida", amount: 2 };
  const reveal = { type: "clue" as const, clueId: "tubo", method: "inspect" as const, sourceId: "door" };
  const light = { type: "feature" as const, featureId: "lantern", transitionId: "light" };
  const check = (id: string, dc: number, reason: string) => ({
    id, target: { type: "feature" as const, featureId: "lantern" }, stat: "PER" as const, dc, reason,
    success: [light], failure: [tick], natural20: [reveal], natural1: [{ type: "clock" as const, clockId: "vigia", amount: 1 }],
  });
  yard.checks = [
    check("forzar", 40, "Forzar el farol oxidado"),
    { ...check("mirar", 1, "Revisar la puerta trabada"), target: { type: "clue", clueId: "tubo" }, success: [reveal], natural20: [light] },
    check("trepar", 1, "Trepar hasta el farol"),
  ];
  campaign.kit.clues.push({ id: "tubo", fact: "Una carta sellada explica cómo contener la crecida",
    discoveries: [{ topologyId: "dique", sceneId: "yard", featureId: "door", method: "inspect" }] });
  campaign.kit.complications.push({ id: "desborde", topologyId: "dique", sceneId: "yard", cue: "El agua desborda el patio" });
  return campaign;
}

function setup(t: TestContext, campaign = kit(), topology = campaign.kit.topologies[0]) {
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  const init = { ...ctx, actor: "setup" };
  store.initialize(campaign, 7, init, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, init);
  store.record({ type: "set_sheet", playerId: "ana", sheet: sheet("ana", "Ana") }, init);
  store.record({ type: "set_sheet", playerId: "bea", sheet: sheet("bea", "Bea") }, init);
  store.record({ type: "set_sheet", playerId: "cai", sheet: sheet("cai", "Caio") }, init);
  return { store, ctx };
}

function plan(store: SqliteCanonLog, turn: number, intents: TurnPlanIntent[]): TurnPlan {
  return {
    runId: "run_1", turn, sequence: store.read().at(-1)!.seq,
    inputs: intents.map(({ actor, span }) => ({ seat: actor, text: span })), intents,
  };
}

test("structured NPC questions seal partial canon and in-character welfare replies", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "latch", kind: "talk", actor: "ana", span: "¿Qué oculta la puerta y quién la hizo?", npcId: "herbalist",
      dialogueKind: "answer", clueId: "latch", questionOutcome: { status: "partially_answered", unresolved: "No hay una firma en la puerta que diga quién la hizo." } },
    { id: "well", kind: "talk", actor: "bea", span: "¿Cómo estás, Ilse?", npcId: "herbalist",
      dialogueKind: "banter", questionOutcome: { status: "social", reply: "Me las arreglo, gracias por preguntar." } },
    { id: "builder", kind: "talk", actor: "cai", span: "¿Sabés quién hizo la puerta?", npcId: "herbalist",
      dialogueKind: "refusal_unknown", questionOutcome: { status: "unknown", reason: "No sé quién hizo la puerta." } },
  ]);
  assert.deepEqual(outcome.beats.flatMap(({ questionOutcome }) => questionOutcome?.status ?? []),
    ["partially_answered", "social", "unknown"]);
  assert.match(outcome.beats.find(({ questionOutcome }) => questionOutcome?.status === "partially_answered")?.quote ?? "",
    /No hay una firma en la puerta que diga quién la hizo/);
  assert.match(renderSceneOutcome(outcome), /le dice herbolaria a Bea/iu);
  assert.doesNotMatch(renderSceneOutcome(outcome), /(?:Ana|Bea|Caio):|Herbolaria, a Bea:/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Ilse/u);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
});

test("an offer of shelter gets an in-character banter reaction, not a private-agenda refusal", (t) => {
  const { store, ctx } = setup(t);
  const { outcome, execution } = play(store, ctx, 1, [
    { id: "offer", kind: "talk", actor: "bea", span: "Podés refugiarte con nosotros.", npcId: "herbalist", dialogueKind: "banter" },
  ]);
  assert.equal(execution.results[0].spentAction, false);
  assert.match(renderSceneOutcome(outcome), /Gracias/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Prefiero guardarme eso/iu);
});

test("a grounded partial NPC reply is told once and cannot acquire a contradictory second line", (t) => {
  const campaign = kit();
  campaign.kit.npcs[0].answers = [{ id: "dragon", topic: "dragón", line: "Yo no vi al dragón. Vi cerrar dos negocios." }];
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "dragon", kind: "talk", actor: "ana", span: "¿Alguien vio al dragón de cerca?", npcId: "guard", dialogueKind: "known",
      answerId: "dragon", questionOutcome: { status: "partially_answered",
        unresolved: "No puedo confirmar que alguien lo haya visto de cerca." } },
    { id: "repeat", kind: "talk", actor: "ana", span: "¿Vieron al dragón de cerca?", npcId: "guard", dialogueKind: "known",
      answerId: "dragon", questionOutcome: { status: "answered" } },
  ]);
  const replies = outcome.beats.filter(({ questionOutcome }) => questionOutcome);
  assert.equal(replies.length, 1);
  assert.match(replies[0].quote ?? "", /Yo no vi al dragón.*No puedo confirmar/u);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[outcome.beats.indexOf(replies[0])].lead = "Pero le asegura que sí vio al dragón: «Sí lo vi»";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

test("a public clue can disclose a name and the narrator cannot use it earlier", (t) => {
  const campaign = kit();
  const clue = campaign.kit.clues.find(({ id }) => id === "secret")!;
  clue.fact = "Una nota identifica a Ilse como la autora.";
  const { store, ctx } = setup(t, campaign);
  const before = store.project().seq;
  const reveal = store.record({ type: "reveal_clue", sceneId: "yard", clueId: "secret", method: "inspect",
    sourceId: "door", recipients: ["ana", "bea", "cai"], cause: { sourceId: "dm" } }, ctx);
  const outcome = buildSceneOutcome({ events: store.read(), state: store.project(), sessionId: ctx.sessionId, delivered: [],
    execution: { plan: { ...plan(store, 1, []), sequence: before }, results: [], committedSeqs: [reveal.seq], directorSeqs: [reveal.seq] } });
  assert.match(renderSceneOutcome(outcome), /identifica a Ilse/);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[0].text = "Ilse escribió esto. " + draft.segments[0].text;
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

test("an unresolved clause is preserved even if its own wording contains pero", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{
    id: "ask", kind: "talk", actor: "ana", span: "¿Qué oculta la puerta y quién la hizo?", npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch",
    questionOutcome: { status: "partially_answered", confirmed: "El pestillo abre la reja.",
      unresolved: "No sé quién la hizo, pero la marca no es una firma." },
  }]);
  assert.match(renderSceneOutcome(outcome), /No sé quién la hizo/);
});

test("an NPC can direct players to a public local shop without promising its stock", (t) => {
  const campaign = kit();
  campaign.kit.topologies[0].scenes.push({
    id: "shop", name: "Almacén del puente", regionId: "south", x: 1, y: 0,
    sensoryFrame: "Un mostrador de madera.", question: "¿Qué hacen?", npcIds: [], features: [], terminal: true,
  });
  campaign.kit.topologies[0].routes.push({ id: "shop_route", from: "yard", to: "shop", method: "travel", requires: [] });
  const { store, ctx } = setup(t, campaign);
  const transcript = { narration: [{ text: "Ven el cartel: Almacén del puente." }] };
  const { outcome } = play(store, ctx, 1, [{
    id: "buy", kind: "talk", actor: "ana", span: "¿Dónde consigo vendas?", npcId: "guard",
    dialogueKind: "local_guidance", routeId: "shop_route",
    questionOutcome: { status: "partially_answered", unresolved: "No sé si les quedan vendas." },
  }], [], transcript);
  assert.match(renderSceneOutcome(outcome), /Vayan a Almacén del puente\..*No sé si les quedan vendas/iu);
  const { outcome: reachable } = play(store, ctx, 2, [{
    id: "directions", kind: "talk", actor: "ana", span: "¿Dónde compro vendas?", npcId: "guard",
    dialogueKind: "local_guidance", routeId: "shop_route",
  }]);
  assert.match(renderSceneOutcome(reachable), /Vayan a Almacén del puente/iu);
});

test("an NPC can point the way to a known place outside the locality on an open route", (t) => {
  const campaign = kit();
  campaign.kit.regions.push({ id: "hills", name: "Colinas" });
  campaign.kit.topologies[0].scenes.push({
    id: "mill", name: "Molino de la loma", regionId: "hills", x: 2, y: 0,
    sensoryFrame: "Aspas quietas sobre la loma.", question: "¿Qué hacen?", npcIds: [], features: [], terminal: true,
  });
  campaign.kit.topologies[0].routes.push({ id: "mill_road", from: "yard", to: "mill", method: "travel", requires: [] });
  const { store, ctx } = setup(t, campaign);
  const way: TurnPlanIntent = {
    id: "way", kind: "talk", actor: "ana", span: "¿Cómo llegamos al molino de la loma?", npcId: "guard",
    dialogueKind: "local_guidance", routeId: "mill_road", questionOutcome: { status: "answered" },
  };
  const { execution, outcome } = play(store, ctx, 1, [way, { ...way, id: "way_too", actor: "bea" }]);
  assert.deepEqual(execution.results.map(({ status, guidanceDestinationId }) => ({ status, guidanceDestinationId })),
    [{ status: "applied", guidanceDestinationId: "mill" }, { status: "applied", guidanceDestinationId: "mill" }]);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /«Vayan a Molino de la loma\.»/u);
  assert.doesNotMatch(text, /Preguntá en|ruta abierta/u);
  assert.deepEqual(outcome.beats.flatMap(({ answeredIntentIds }) => answeredIntentIds ?? []), ["way", "way_too"]);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
  const { outcome: nearby } = play(store, ctx, 2, [{ ...way, id: "hall", span: "¿Cómo llego a la Sala de cadenas?", routeId: "walk" }]);
  assert.match(renderSceneOutcome(nearby), /«Vayan a Sala de cadenas\.»/u);
  const { execution: closed } = play(store, ctx, 3, [{ ...way, id: "gate", routeId: "bargain" }]);
  assert.equal(closed.results[0].rejection?.code, "invalid_source");
});

test("an NPC asked where someone is points to them here or to the open route that reaches them", (t) => {
  const campaign = kit();
  campaign.kit.topologies[0].scenes.push({
    id: "throne", name: "Salón de ceniza", regionId: "south", x: 1, y: 0,
    sensoryFrame: "Brasas tibias bajo un trono vacío.", question: "¿Qué hacen?", npcIds: ["queen"], features: [], terminal: true,
  });
  campaign.kit.topologies[0].routes.push({ id: "throne_road", from: "yard", to: "throne", method: "travel", requires: [] });
  const { store, ctx } = setup(t, campaign);
  const where: TurnPlanIntent = {
    id: "where", kind: "talk", actor: "ana", span: "Le pregunto al Sereno: «¿Dónde está Ilse?»", npcId: "guard",
    dialogueKind: "local_guidance", targetId: "herbalist", questionOutcome: { status: "answered" },
  };
  const { execution, outcome } = play(store, ctx, 1, [where, { ...where, id: "where_too", actor: "bea" }]);
  assert.deepEqual(execution.results.map(({ status, guidancePersonId }) => ({ status, guidancePersonId })),
    [{ status: "applied", guidancePersonId: "herbalist" }, { status: "applied", guidancePersonId: "herbalist" }]);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /«Está acá mismo: es herbolaria\.» —les dice centinela a Ana y Bea\./u);
  assert.doesNotMatch(text, /ruta abierta|no tiene con qué/u);
  assert.deepEqual(outcome.beats.flatMap(({ answeredIntentIds }) => answeredIntentIds ?? []), ["where", "where_too"]);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
  play(store, ctx, 2, [{ id: "name", kind: "talk", actor: "cai", span: "¿Cómo te llamás?", npcId: "herbalist", dialogueKind: "identity" }]);
  const { outcome: named } = play(store, ctx, 3, [{ ...where, id: "named" }]);
  assert.match(renderSceneOutcome(named), /«Ilse está acá mismo\.» —le dice centinela a Ana\./u);
  const { outcome: self } = play(store, ctx, 4, [{ ...where, id: "self", npcId: "herbalist" }]);
  assert.match(renderSceneOutcome(self), /«Soy yo\.» —le dice Ilse a Ana\./u);
  const { execution: away, outcome: elsewhere } = play(store, ctx, 5, [{ ...where, id: "queen", targetId: "queen",
    span: "¿Dónde encuentro a la Reina Ceniza?" }]);
  assert.equal(away.results[0].guidanceDestinationId, "throne");
  assert.match(renderSceneOutcome(elsewhere), /«Está en Salón de ceniza\.»/u);
  const { execution: place } = play(store, ctx, 6, [{ ...where, id: "place", targetId: undefined, destinationId: "throne" }]);
  assert.equal(place.results[0].guidanceDestinationId, "throne");
});

test("an NPC asked where someone is without a reachable whereabouts still refuses", (t) => {
  const campaign = kit();
  campaign.kit.topologies[0].scenes.find(({ id }) => id === "inside")!.npcIds.push("herbalist");
  const { store, ctx } = setup(t, campaign);
  const where: TurnPlanIntent = {
    id: "where", kind: "talk", actor: "ana", span: "¿Dónde está la Reina Ceniza?", npcId: "guard",
    dialogueKind: "local_guidance", targetId: "queen",
  };
  const { execution } = play(store, ctx, 1, [where]);
  assert.equal(execution.results[0].rejection?.code, "invalid_source");
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "herbalist", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  const { execution: fallen } = play(store, ctx, 2, [{ ...where, id: "fallen", span: "¿Dónde está Ilse?", targetId: "herbalist" }]);
  assert.deepEqual(fallen.results.map(({ status, guidanceDestinationId }) => ({ status, guidanceDestinationId })),
    [{ status: "rejected", guidanceDestinationId: undefined }]);
});

test("an NPC who raised a lead points the party to where it can follow it without revealing the clue", (t) => {
  const campaign = kit();
  const inside = campaign.kit.topologies[0].scenes.find(({ id }) => id === "inside")!;
  inside.npcIds.push("herbalist");
  inside.features.push({ id: "seam", name: "Junta del piso", initialState: "intact", states: ["intact"] });
  Object.assign(campaign.kit.npcs.find(({ id }) => id === "herbalist")!, {
    answers: [{ id: "crust", topic: "rastros", line: "Vi una costra amarilla en una junta del piso; después no estaba." }],
  });
  campaign.kit.clues.push({ id: "ooze", fact: "Una gelatina ocre se esconde en las juntas",
    discoveries: [{ topologyId: "dique", sceneId: "inside", featureId: "seam", method: "inspect" }] });
  const { store, ctx } = setup(t, campaign);
  const where: TurnPlanIntent = {
    id: "where", kind: "talk", actor: "ana", span: "¿Dónde viste esa costra?", npcId: "herbalist",
    dialogueKind: "lead", clueId: "ooze", routeId: "walk",
    questionOutcome: { status: "partially_answered", unresolved: "No me acuerdo de la junta exacta." },
  };
  assert.equal(buildPlanContext(replay(store.read(), d20Ruleset), store.read(), ctx.sessionId, []).scene?.npcs
    .find(({ id }) => id === "herbalist")?.leads.length, 0);
  assert.equal(play(store, ctx, 1, [where]).execution.results[0].status, "rejected");
  play(store, ctx, 2, [{ id: "raise", kind: "talk", actor: "bea", span: "¿Viste algo raro?", npcId: "herbalist",
    dialogueKind: "known", answerId: "crust" }]);
  const state = replay(store.read(), d20Ruleset);
  assert.deepEqual(buildPlanContext(state, store.read(), ctx.sessionId, []).scene?.npcs
    .find(({ id }) => id === "herbalist")?.leads.map(({ clueId, to }) => ({ clueId, to })), [{ clueId: "ooze", to: "inside" }]);
  const { execution, outcome } = play(store, ctx, 3, [where, { ...where, id: "where_too", actor: "bea", questionOutcome: { status: "partially_answered", unresolved: "Tampoco sé si sigue ahí." } },
    { ...where, id: "where_cai", actor: "cai", questionOutcome: { status: "answered" } }]);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied", "applied"]);
  assert.deepEqual(outcome.beats.flatMap(({ answeredIntentIds }) => answeredIntentIds ?? []), ["where_cai"]);
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /«Fíjense en Sala de cadenas\. No me acuerdo de la junta exacta\. Tampoco sé si sigue ahí\.» —les dice .+ a Ana, Bea y Caio\./u);
  assert.equal(narration.match(/Fíjense en/gu)?.length, 1);
  assert.doesNotMatch(narration, /gelatina|No sé lo suficiente/iu);
  assert.equal(store.read().filter(({ type }) => type === "clue_revealed").length, 0);
});

test("an observational NPC question does not quote the narrator or repeat the same answer", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor) => ({
    id: actor, kind: "talk", actor, npcId: "herbalist", dialogueKind: "refusal_unknown",
    span: "¿Está herida la herbolaria?", questionOutcome: { status: "unknown",
      reason: "Desde el patio se la ve asomada, pero no se distingue si está herida.", voice: "narrator" },
  })));
  assert.equal(outcome.beats.filter(({ fact }) => fact.includes("no se distingue")).length, 1);
  assert.equal(outcome.beats.find(({ fact }) => fact.includes("no se distingue"))?.quote, undefined);
});

test("an improvisation against a visible NPC preserves the target without putting check mechanics in the story", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{
    id: "flank", kind: "improvise", actor: "ana", targetId: "guard", span: "Me deslizo alrededor del centinela.",
    improvisation: { id: "flank", name: "Rodear al centinela", target: "any", roll: "check", stat: "AGI", difficulty: "media" },
  }]);
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /centinela/iu);
  assert.doesNotMatch(narration, /contra CD|objetivo:|maniobra realizada/iu);
});

test("a visible creature's overlapping descriptor does not turn it into a person", (t) => {
  const campaign = kit();
  Object.assign(campaign.kit.npcs.find(({ id }) => id === "guard")!, {
    name: "Bestia alada", archetype: "bestia alada que golpea la puerta",
  });
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [{
    id: "flank", kind: "improvise", actor: "ana", targetId: "guard", span: "Rodeo al animal.",
    improvisation: { id: "flank", name: "Ganar el flanco", target: "any", roll: "check", stat: "AGI", difficulty: "media" },
  }]);
  assert.match(renderSceneOutcome(outcome), /con la criatura que golpea la puerta/iu);
  assert.doesNotMatch(renderSceneOutcome(outcome), /la persona/iu);
});

test("a repeated in-character welfare reply answers both heroes once", (t) => {
  const { store, ctx } = setup(t);
  const reply = "No puedo revisarme mientras golpea la puerta.";
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor) => ({
    id: actor, actor, kind: "talk" as const, npcId: "guard", dialogueKind: "refusal_unknown" as const,
    span: "¿Está herido?", questionOutcome: { status: "unknown" as const, reason: reply },
  })));
  const answers = outcome.beats.filter(({ quote }) => quote === reply);
  assert.equal(answers.length, 1);
  assert.deepEqual(answers[0].questionOutcome?.askers, ["Ana", "Bea"]);
});

test("visible bulk and a successful look at a creature are narrated without recording clues", (t) => {
  const { store, ctx } = setup(t);
  const ana = sheet("ana", "Ana");
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...ana, stats: { ...ana.stats, PER: 6 } } }, ctx);
  const { outcome } = play(store, ctx, 1, [
    { id: "size", actor: "ana", kind: "scene_question", targetId: "guard", span: "¿Qué tamaño tiene?",
      questionOutcome: turnPlanIntentSchema.shape.questionOutcome.parse({ status: "visible", description: "Ocupa casi lo mismo que un caballo." }) },
    { id: "glance", actor: "ana", kind: "improvise", targetId: "guard", span: "¿Mira hacia la puerta?",
      improvisation: { id: "glance", name: "Seguir su mirada", target: "any", roll: "check", stat: "PER", difficulty: "facil" } },
    { id: "direction", actor: "ana", kind: "scene_question", targetId: "guard", span: "¿Mira hacia la puerta?",
      findingFromIntentId: "glance",
      questionOutcome: turnPlanIntentSchema.shape.questionOutcome.parse({ status: "visible", description: "Tiene la vista fija en la puerta." }) },
  ]);
  assert.match(renderSceneOutcome(outcome), /lo mismo que un caballo/iu);
  assert.match(renderSceneOutcome(outcome), /vista fija en la puerta/iu);
  assert.equal(store.read().filter((event) => event.type === "rule_resolved").length, 1);
  assert.equal(store.read().some((event) => event.type === "clue_revealed"), false);
});

test("repeated farewells are voiced once and mechanical prose is rejected", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor) => ({
    id: actor, kind: "talk" as const, actor, span: "Hasta luego.", npcId: "guard", dialogueKind: "farewell" as const,
  })));
  assert.equal(outcome.beats.filter(({ quote }) => quote).length, 1);
  const draft = goodDraft(outcome);
  draft.segments[0].lead = "La información disponible indica que sigue lloviendo.";
  assert.match(checkNarration(outcome, draft).join(), /voz de sistema/iu);
});

test("post-travel perception with no applicable finding does not reuse the departure scene or stock observation prose", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "go", kind: "travel", actor: "ana", span: "Voy a la sala.", routeId: "walk" },
    { id: "look", kind: "observe", actor: "ana", span: "Miro el camino.", dependsOn: ["go"] },
  ]);
  assert.match(renderSceneOutcome(outcome), /Sala de cadenas/iu);
  assert.doesNotMatch(renderSceneOutcome(outcome), /desde donde está/iu);
});

test("committed point, rear and lookout actions reach Terra and the dropped-action gate", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "lead", kind: "travel", actor: "ana", span: "Voy en punta a la sala.", routeId: "walk" },
    { id: "rear", kind: "travel", actor: "bea", span: "Cubro la retaguardia hasta la sala.", routeId: "walk" },
    { id: "watch", kind: "observe", actor: "ana", span: "Busco huellas junto al camino.", dependsOn: ["lead"] },
  ]);
  const actions = [
    { actor: "Ana", declaration: "Voy en punta a la sala." },
    { actor: "Bea", declaration: "Cubro la retaguardia hasta la sala." },
    { actor: "Ana", declaration: "Busco huellas junto al camino." },
  ];
  const beat = outcome.beats.find(({ fact }) => /llega a .*Sala de cadenas/u.test(fact));
  assert.deepEqual(beat?.committedActions, actions);
  const draft = goodDraft(outcome);
  const narrator = narratorReturning(draft);
  const reason = "Falta la retaguardia de Bea y la búsqueda de huellas de Ana.";
  const result = await narrateSceneOutcome({ ...narrator.model, proseGate: { async generate(system, [message]) {
    assert.match(system, /droppedAction:/u);
    assert.equal(message.role, "user");
    assert.ok(JSON.parse(message.text).facts.beats.some(({ committedActions }: { committedActions: unknown }) =>
      JSON.stringify(committedActions) === JSON.stringify(actions)));
    return { text: JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2,
      failForward: 2, grounding: 2, droppedAction: 0, flat: 2 }, reasons: { droppedAction: reason } }) };
  } } }, outcome, []);
  assert.ok(result.fallback);
  assert.equal(result.proseReviews?.[0].reasons?.droppedAction, reason);
  assert.match(JSON.stringify(narrator.seen[0]?.messages), /retaguardia/u);
  assert.match(JSON.stringify(narrator.seen[1]?.messages), /Falta la retaguardia de Bea/u);
});

test("each narrator draft's speech is handed out before the prose gate rules on it", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "go", kind: "travel", actor: "ana", span: "Voy a la sala.", routeId: "walk" },
  ]);
  const narrator = narratorReturning(goodDraft(outcome));
  const order: string[] = [];
  const scores = { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2, failForward: 2, grounding: 2, droppedAction: 2, flat: 2 };
  const proseGate = { async generate() {
    order.push("gate");
    return { text: JSON.stringify(order.length > 2 ? { scores }
      : { scores: { ...scores, grounding: 0 }, reasons: { grounding: "Inventa un detalle." } }) };
  } };
  const result = await narrateSceneOutcome({ ...narrator.model, proseGate }, outcome, [], [], undefined, [], undefined,
    undefined, undefined, (speech) => order.push(`draft:${speech.map(({ text }) => text).join(" ")}`));
  assert.equal(result.fallback, false);
  assert.deepEqual(order.map((step) => step.split(":")[0]), ["draft", "gate", "draft", "gate"]);
  assert.equal(order[2], `draft:${result.speech?.map(({ text }) => text).join(" ")}`);
});

test("the host inserts a player’s direct shout in guillemets", async (t) => {
  const { store, ctx } = setup(t);
  const shout = "¡Estoy acá para ayudar!";
  const { outcome } = play(store, ctx, 1, [
    { id: "shout", kind: "talk", actor: "ana", span: shout, npcId: "guard", dialogueKind: "callout" },
  ]);
  const beat = outcome.beats.find(({ ref }) => ref === "r:shout");
  assert.equal(beat?.quote, shout);
  const draft = goodDraft(outcome);
  const narrator = narratorReturning(draft);
  const narrated = await narrateSceneOutcome(narrator.model, outcome, []);
  assert.equal(narrated.fallback, false);
  assert.ok(narrated.text.includes(`«${shout}»`));
  const message = narrator.seen[0].messages[0];
  assert.equal(message.role, "user");
  const facts = JSON.parse(message.text);
  assert.deepEqual(facts.beats.find(({ replyId }: { replyId?: string }) => replyId === "r:shout"),
    { replyId: "r:shout", speaker: "Ana", quote: shout, addressees: ["Centinela"], playerCallout: true });
  assert.equal(narrated.text.split(shout).length, 2);
});

for (const { actor, targetId, shout, loud, refusal, attribution } of [
  { actor: "ana", targetId: "bea", shout: "¡Aguantá, Bea!", loud: "shout" as const, refusal: "Ana no alcanza a alentar a Bea.",
    attribution: "Ana le grita a Bea:" },
  { actor: "bea", shout: "¡Vamos, equipo!", loud: "shout" as const, refusal: "Desde el cerco, Bea no alcanza a alentar al grupo.",
    attribution: "Bea grita:" },
  { actor: "cai", targetId: "ana", shout: "Dale, Ana.", loud: undefined, refusal: "Caio no alcanza a alentar a Ana.",
    attribution: "Caio le dice a Ana:" },
]) test(`the narrator cannot turn a resolved callout into a failed attempt: ${shout}`, async (t) => {
  const { store, ctx } = setup(t);
  const { outcome, execution } = play(store, ctx, 1, [
    { id: "shout", kind: "callout", actor, targetId, span: shout, calloutMode: loud },
  ]);
  assert.equal(execution.results[0].spentAction, false);
  const draft = goodDraft(outcome);
  draft.segments[outcome.beats.findIndex(({ ref }) => ref === "r:shout")].lead = refusal;
  const narration = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.ok(narration.text.includes(`${attribution} «${shout}»`), narration.text);
  assert.ok(!narration.text.includes(refusal), narration.text);
});

for (const { actor, targetId, span, loud, name, attribution, words } of [
  { actor: "ana", targetId: "bea", span: "Le grito a Bea: Vamos, rápido antes que vengan los guardias.", loud: "shout" as const,
    attribution: "Ana le grita a Bea:", words: "Vamos, rápido antes que vengan los guardias." },
  { actor: "bea", targetId: "ana", span: "Bea le dice: Salgamos corriendo.", loud: undefined,
    attribution: "Bea le dice a Ana:", words: "Salgamos corriendo." },
  { actor: "cai", targetId: undefined, span: "Les pregunto: «¿Seguimos por el sendero?»", loud: "ask" as const,
    attribution: "Caio pregunta:", words: "¿Seguimos por el sendero?" },
  { actor: "ana", targetId: "bea", span: "Ana Robles le dice a Bea: Vámonos.", loud: undefined,
    attribution: "Ana le dice a Bea:", words: "Vámonos." },
  { actor: "bea", targetId: undefined, span: "Bea dice: Vámonos.", loud: undefined, attribution: "Bea dice:", words: "Vámonos." },
  { actor: "ana", targetId: "bea", span: "Gritale al centinela: no te acerques.", loud: undefined,
    attribution: "Ana le dice a Bea:", words: "Gritale al centinela: no te acerques." },
  { actor: "ana", targetId: "bea", span: "Mi padre siempre dice: nunca te rindas.", loud: undefined,
    attribution: "Ana le dice a Bea:", words: "Mi padre siempre dice: nunca te rindas." },
  { actor: "ana", targetId: "bea", span: "Le preguntamos a Bea: ¿Seguimos?", loud: "ask" as const,
    attribution: "Ana le pregunta a Bea:", words: "¿Seguimos?" },
  { actor: "ana", targetId: "bea", span: "Le dijimos al centinela: no te acerques.", loud: undefined,
    attribution: "Ana le dice a Bea:", words: "Le dijimos al centinela: no te acerques." },
  { actor: "ana", targetId: "bea", span: "Matias le dice a Bea: Vamos.", loud: undefined, name: "Matías",
    attribution: "Matías le dice a Bea:", words: "Vamos." },
  { actor: "ana", targetId: "bea", span: "Gritá al centinela: no te acerques.", loud: undefined,
    attribution: "Ana le dice a Bea:", words: "Gritá al centinela: no te acerques." },
  { actor: "ana", targetId: "bea", span: "유나 le grita a Bea: ¡Corre!", loud: "shout" as const, name: "유나",
    attribution: "유나 le grita a Bea:", words: "¡Corre!" },
]) test(`a callout quotes only the spoken words, not the player's attribution: ${span}`, async (t) => {
  const { store, ctx } = setup(t);
  if (name) store.record({ type: "set_sheet", playerId: actor, sheet: sheet(actor, name) }, ctx);
  const { outcome } = play(store, ctx, 1, [{ id: "shout", kind: "callout", actor, targetId, span, calloutMode: loud }]);
  assert.equal(outcome.beats.find(({ ref }) => ref === "r:shout")?.quote, words);
  const narration = await narrateSceneOutcome(narratorReturning(goodDraft(outcome)).model, outcome, []);
  assert.ok(narration.text.includes(`${attribution} «${words}»`), narration.text);
});

test("a callout keeps the player's delivery and a reply owed to a hero is not put in their mouth", async (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "set_sheet", playerId: "ana", sheet: sheet("ana", "Ana Robles") }, ctx);
  const asked = "Che, ¿alguien huele ese guiso o soy yo?";
  const teasing = "Che Ana, más despacito con el hacha que los vas a asustar jaja.";
  const answer = "Ana, por ahora sos la única que mencionó el olor.";
  const intents: TurnPlanIntent[] = [{ id: "tease", kind: "callout", actor: "bea", targetId: "ana", span: teasing }];
  const execution = executeTurnPlan({
    ...plan(store, 2, intents),
    replyAnswers: [{ id: "m1:0:38", messageId: "m1", turn: 1, seat: "ana", span: asked, answer },
      { id: "m1:39:52", messageId: "m1", turn: 1, seat: "ana", span: "¿Quién vino?", answer: "Ana Vidal llegó primero." },
      { id: "m1:53:66", messageId: "m1", turn: 1, seat: "ana", span: "¿Y yo?", answer: "Ana llegó con Bea." }],
  }, store, ctx, { manualRolls: false });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  const facts = outcome.beats.map(({ fact }) => fact);
  assert.ok(facts.includes(answer), facts.join(" | "));
  assert.ok(!facts.some((fact) => /^(?:Ana|Bea|Caio):/u.test(fact)), facts.join(" | "));
  store.record({ type: "set_sheet", playerId: "cai", sheet: sheet("cai", "Ana Vidal") }, ctx);
  const shared = buildSceneOutcome({ events: store.read(), state: replay(store.read(), d20Ruleset), sessionId: ctx.sessionId,
    execution, delivered: [] });
  assert.ok(shared.beats.some(({ fact }) => fact === `Ana Robles${answer.slice("Ana".length)}`),
    shared.beats.map(({ fact }) => fact).join(" | "));
  assert.ok(shared.beats.some(({ fact }) => fact === "Ana Robles, Ana Vidal llegó primero."),
    shared.beats.map(({ fact }) => fact).join(" | "));
  assert.ok(shared.beats.some(({ fact }) => fact === "Ana Robles llegó con Bea."), shared.beats.map(({ fact }) => fact).join(" | "));
  const narration = await narrateSceneOutcome(narratorReturning(goodDraft(outcome)).model, outcome, []);
  assert.ok(narration.text.includes(`Bea le dice a Ana Robles: «${teasing}»`), narration.text);
  assert.doesNotMatch(narration.text, /grit/u);
});

test("a reply owed from an earlier turn is told before this turn's later actions", (t) => {
  const { store, ctx } = setup(t);
  const intents: TurnPlanIntent[] = [
    { id: "move", kind: "move_local", actor: "ana", span: "Me acerco al centinela", targetId: "guard" },
  ];
  const owed = { id: "m1:0:26", messageId: "m1", turn: 1, seat: "ana", span: "Miro el patio con cuidado." };
  const execution = executeTurnPlan({
    ...plan(store, 2, intents),
    inputs: [{ id: "m2", seat: "ana", text: "Me acerco al centinela" }],
    replyAnswers: [{ ...owed, answer: "Ana, en tu primera mirada al patio no viste nada raro." }],
  }, store, ctx, { manualRolls: false });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.deepEqual(outcome.beats.map(({ ref }) => ref), ["owed:m1:0:26", "r:move"]);
  assert.match(renderSceneOutcome(outcome), /primera mirada al patio no viste nada raro\. Ana se acerca a centinela/u);
});

test("the narrator cannot report a failed adjustment when the hero stayed put", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "stay_close", kind: "support", supportAction: "position", actor: "ana", targetId: "bea", span: "Sigo pegada a Bea." },
  ]);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[outcome.beats.findIndex(({ ref }) => ref === "r:stay_close")].text =
    "Ana no alcanza a ajustar su posición junto a Bea.";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

test("stationary positioning does not put a hero beside an ally who fled", (t) => {
  const { store, ctx } = setup(t);
  const heroes = ["bea", "ana", "cai"];
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    ...heroes.map((id) => ({ id, isPlayer: true, agi: 1 })),
    { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [...heroes, "guard"].map((id, i) => ({ id, initiative: 20 - i })),
    resume: { actor: "bea", round: 1 } }, ctx);
  const flee = play(store, ctx, 1, [{ id: "flee", kind: "flee", actor: "bea", span: "Huyo por el camino.", exitId: "walk" }]);
  assert.equal(flee.execution.results[0].status, "applied");
  const state = store.project();
  assert.ok(state.sessions.get(ctx.sessionId)?.escapePositions?.has("bea"));
  assert.ok(!state.sceneWorld?.actions.get(ctx.sessionId)?.positions.has("bea"));
  const { execution, outcome } = play(store, ctx, 2, [
    { id: "stay_close", kind: "support", supportAction: "position", actor: "ana", targetId: "bea", span: "Sigo pegada a Bea." },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].spentAction, false);
  assert.equal(outcome.beats.find(({ ref }) => ref === "r:stay_close")?.confirmedResult, "Ana se queda donde está.");
});

test("knocking resolves without changing scenery; actual distance has a reason", (t) => {
  const campaign = kit();
  Object.assign(campaign.kit.topologies[0].scenes[0].features.find(({ id }) => id === "door")!,
    { zone: "cuerpo_a_cuerpo", approach: "bajar los escalones del patio" });
  const { store, ctx } = setup(t, campaign);
  const knock = () => play(store, ctx, store.project().seq, [
    { id: "knock", kind: "improvise", actor: "ana", targetId: "door", span: "Golpeo la puerta.",
      improvisation: { id: "knock_door", name: "Golpear la puerta", target: "any", roll: "none" } },
  ]);
  const far = knock();
  assert.equal(far.execution.results[0].rejection?.code, "out_of_range");
  assert.match(renderSceneOutcome(far.outcome), /bajar los escalones del patio/iu);
  play(store, ctx, store.project().seq, [{ id: "step", kind: "move_local", actor: "ana", targetId: "door", span: "Me acerco a la puerta." }]);
  const { execution, outcome } = knock();
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].spentAction, false);
  assert.ok(!store.read().some(({ type }) => type === "feature_transitioned"));
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[outcome.beats.findIndex(({ ref }) => ref === `e${execution.results[0].eventSeqs[0]}`)].text =
    "Ana no alcanza la puerta y no llega a golpearla.";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

test("Terra gets visible alternatives to the combat placeholder and the gate rejects it even if Sol misses it", async () => {
  const label = "La criatura que embiste la puerta";
  const outcome: SceneOutcome = {
    scene: null, party: ["Ana"], motifs: [], recentImagery: [], callbacks: [], invitation: null,
    visibleCombatDetails: ["Algo pesado, con alas y cola espinosa, golpea la puerta."],
    beats: [{ ref: "e1", kind: "event", fact: `${label} recibe el golpe de Ana.`, numbers: [] }],
    committedAttacks: [{ seq: 1, attacker: "Ana", target: label, hit: true, damage: 4 }],
  };
  const narrator = narratorReturning({ ...goodDraft(outcome), segments: [{
    kind: "narration", text: `${label} recibe el golpe de Ana y se le sacuden las alas.`,
  }] });
  const result = await narrateSceneOutcome({ ...narrator.model, proseGate: { async generate() {
    return { text: '{"scores":{"stubs":2,"rollCall":2,"repetition":2,"localVoice":2,"failForward":2,"grounding":2,"droppedAction":2,"flat":2},"reasons":{}}' };
  } } }, outcome, []);
  const message = narrator.seen[0].messages[0];
  assert.equal(message.role, "user");
  assert.doesNotMatch(message.text, /la criatura que embiste la puerta/iu);
  assert.match(message.text, /criatura alada/u);
  assert.match(message.text, /de cola espinosa/u);
  assert.equal(result.proseReviews?.[0].scores?.flat, 0);
  assert.ok(result.proseReviews?.[0].hard?.flat);
  assert.ok(result.fallback);
});

test("Terra references a shared NPC answer without copying its text", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor) => ({
    ...firstTurn[1], id: actor, actor, questionOutcome: { status: "answered" },
  })));
  const beat = outcome.beats[0];
  const reply = { kind: "reply", replyId: beat.ref, lead: "La herbolaria se inclina hacia Ana y Bea" };
  const draft = { ambience: null, segments: [reply], callback: null, invitation: "¿Qué hacen ahora?" };
  assert.deepEqual(checkNarration(outcome, draft), []);
  assert.match(checkNarration(outcome, { ...draft, segments: [{ kind: "reply", replyId: beat.ref }] }).join(), /enlace/u);
  assert.notDeepEqual(checkNarration(outcome, { ...draft, segments: [reply, reply] }), []);
  assert.notDeepEqual(checkNarration(outcome, { ...draft, segments: [{ ...reply, lead: beat.quote }] }), []);
  const narration = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(narration.fallback, false);
  assert.equal(narration.text, `La herbolaria se inclina hacia Ana y Bea. «${beat.quote}» ¿Qué hacen ahora?`);
});

test("a shared NPC answer must be voiced by the NPC and addressed to every asker", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor) => ({
    ...firstTurn[1], id: actor, actor, questionOutcome: { status: "answered" },
  })));
  const beat = outcome.beats.find(({ questionOutcome }) => questionOutcome?.status === "answered")!;
  const draft = goodDraft(outcome);
  const index = outcome.beats.indexOf(beat);
  draft.segments[index] = { kind: "narration", text: `«${beat.quote}» —responde Ana a Bea ante la herbolaria.` };
  assert.notDeepEqual(checkNarration(outcome, draft), []);
  draft.segments[index] = { kind: "reply", replyId: "otro" };
  assert.notDeepEqual(checkNarration(outcome, draft), []);
  draft.segments[index] = { kind: "reply", replyId: beat.ref, lead: "Se vuelve hacia Ana y Bea" };
  assert.deepEqual(checkNarration(outcome, draft), []);
});

test("a shared answer keeps each follow-up with its asker without overfilling a sealed beat", async (t) => {
  const { store, ctx } = setup(t);
  const followUp = "El aviso no dice " + "todo lo ocurrido cerca del molino, ".repeat(9) + "ni quién sigue allí.";
  const { execution, outcome } = play(store, ctx, 1, ["ana", "bea"].map((actor, i) => ({
    ...firstTurn[1], id: actor, actor,
    questionOutcome: { status: "partially_answered", unresolved: i ? "El aviso no indica cómo ayudar." : followUp },
  })));
  const answers = outcome.beats.filter(({ questionOutcome }) => questionOutcome);
  assert.deepEqual(answers.map(({ questionOutcome }) => questionOutcome?.askers), [["Ana", "Bea"], ["Ana"], ["Bea"]]);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  const events = store.read();
  const narration = await narrateTurnOutcome(narratorReturning(draft).model, {
    execution, events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, delivered: [],
  });
  assert.equal(narration.fallback, false);
  assert.ok(narration.text.includes(followUp));
});

test("a shared conversation follows the approaches of everyone it answers", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].flatMap((actor) => [
    { id: `near_${actor}`, actor, kind: "move_local" as const, span: "Me acerco", targetId: "herbalist" },
    { ...firstTurn[1], id: actor, actor, questionOutcome: { status: "answered" as const } },
  ]));
  assert.deepEqual(outcome.beats.slice(0, 2).map(({ approach }) => approach?.actor), ["Ana", "Bea"]);
  assert.deepEqual(outcome.beats[2].questionOutcome?.askers, ["Ana", "Bea"]);
});

test("a first inspection after an NPC shares the clue credits the spoken answer, not a prior inspection", (t) => {
  const campaign = checkKit();
  campaign.kit.clues.find(({ id }) => id === "tubo")!.discoveries.push({
    topologyId: "dique", sceneId: "yard", method: "ask", npcId: "herbalist",
    answer: "La carta explica cómo contener la crecida.",
  });
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "ask", kind: "talk", actor: "ana", span: "¿Qué dice la carta?", npcId: "herbalist", dialogueKind: "answer", clueId: "tubo" },
    { id: "read", kind: "check", actor: "bea", span: "Leo la carta también.", checkId: "mirar" },
  ]);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /Herbolaria ya compartió ese dato/iu);
  assert.doesNotMatch(text, /ya se intentó|nada cambió|ya es conocida/iu);
});

test("reply segments follow reveal order and allow brief connectives", async () => {
  const outcome: SceneOutcome = {
    scene: null, party: ["Ana", "Bea", "Caio"], motifs: [], recentImagery: [], callbacks: [], invitation: null,
    beats: ["Ana", "Bea", "Caio"].map((asker, index) => {
      const quote = ["El molino queda al sur.", "La boticaria vive allí.", "El aviso pide que comprueben que está a salvo."][index];
      const fact = `«${quote}» —le dice la vecina a ${asker}.`;
      return { ref: asker, kind: "utterance", fact, numbers: [], quote,
        questionOutcome: { status: "answered", text: fact, speaker: "vecina", askers: [asker] } };
    }),
  };
  const draft = goodDraft(outcome);
  assert.match(checkNarration(outcome, { ...draft, segments: [...draft.segments].reverse() }).join(), /orden/u);
  draft.segments[1].lead = "Se vuelve hacia Bea";
  assert.deepEqual(checkNarration(outcome, draft), []);
  const result = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.ok(result.text.includes("Se vuelve hacia Bea. «La boticaria vive allí.»"));
  assert.doesNotMatch(result.text, /vecina|—/iu);
  draft.segments[1].lead = undefined;
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[2].lead = undefined;
  assert.match(checkNarration(outcome, draft).join(), /enlace/u);
  draft.segments[2].lead = "La voz apenas se oye";
  draft.segments[1].lead = "- Se vuelve hacia Bea";
  assert.match(checkNarration(outcome, draft).join(), /lista/u);
});

test("a soft prose finding is logged and publishes the first draft without repair", async () => {
  const outcome: SceneOutcome = {
    scene: null, party: [], motifs: [], recentImagery: [], callbacks: [], invitation: null,
    beats: [{ ref: "rain", kind: "event", fact: "Llueve.", numbers: [] }],
  };
  const narrator = narratorReturning({ ambience: null, segments: [{ kind: "narration", text: "Llueve." }], callback: null, invitation: null });
  const result = await narrateSceneOutcome({ ...narrator.model,
    captureRejectedDraft: () => assert.fail("soft findings must not capture a rejected draft"), proseGate: { async generate() {
    return { text: JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 0, localVoice: 2,
      failForward: 2, grounding: 2, droppedAction: 2, flat: 0 }, reasons: {
      repetition: "La imagen vuelve a aparecer.", flat: "La frase es demasiado llana.",
    } }) };
  } } }, outcome, []);
  assert.equal(result.fallback, false);
  assert.equal(narrator.seen.length, 1);
  assert.equal(result.proseReviews?.[0].accepted, true);
  assert.equal(result.proseReviews?.[0].soft?.flat, "La frase es demasiado llana.");
});

test("a hard prose finding spends the one repair, then rejects the draft", async () => {
  const outcome: SceneOutcome = {
    scene: null, party: [], motifs: [], recentImagery: [], callbacks: [], invitation: null,
    beats: [{ ref: "rain", kind: "event", fact: "Llueve.", numbers: [] }],
  };
  const narrator = narratorReturning({ ambience: null, segments: [{ kind: "narration", text: "Llueve." }], callback: null, invitation: null });
  let checks = 0;
  const reason = "Repite la misma frase de plantilla.";
  const captured: unknown[] = [];
  const model: DmModel = { ...narrator.model, captureRejectedDraft: (entry) => { captured.push(entry); }, proseGate: { async generate() {
    checks++;
    return { text: JSON.stringify({ scores: { stubs: 0, rollCall: 2, repetition: 2, localVoice: 2, failForward: 2, grounding: 2, droppedAction: 2, flat: 2 },
      reasons: { stubs: reason } }) };
  } } };
  const result = await narrateSceneOutcome(model, outcome, []);
  assert.equal(checks, 2);
  assert.equal(result.fallback, true);
  assert.deepEqual(result.proseReviews?.map(({ accepted, scores }) => [accepted, scores?.stubs]), [[false, 0], [false, 0]]);
  assert.equal(result.proseReviews?.[0].hard?.stubs, reason);
  assert.deepEqual(captured, [1, 2].map((attempt) => ({ attempt, stage: "prose_gate", draft: "Llueve." })));
  assert.match(JSON.stringify(narrator.seen[1]?.messages), new RegExp(reason, "u"));
});

test("Sol's grouped sentences must cover all question IDs without leaking a hidden term", () => {
  const ids = ["q1", "q2"];
  const allowed = (text: string) => !text.includes("Nombre oculto");
  const sentence = { text: "Ahí arriba vive la boticaria.", questionIds: ["q1"] };
  assert.throws(() => readGroupSpeech({ speeches: [[sentence]] }, ids, allowed), /coverage/u);
  assert.throws(() => readGroupSpeech({ speeches: [[sentence, { text: "Se llama Nombre oculto.", questionIds: ["q2"] }]] },
    ids, allowed), /content/u);
  const grouped = [[sentence, { text: "Suban a ver cómo está.", questionIds: ["q2"] }]];
  assert.deepEqual(readGroupSpeech({ speeches: grouped }, ids, allowed), grouped);
});

test("the hosted draft weaves approaches and seals one Sol speech before scoring", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, ["ana", "bea"].flatMap((actor) => [
    { id: `near_${actor}`, actor, kind: "move_local" as const, span: "Me acerco", targetId: "herbalist" },
    { ...firstTurn[1], id: actor, actor, questionOutcome: { status: "answered" as const } },
  ]));
  const quote = "Bajo el musgo hay un pestillo, tocalo despacio.";
  const actions = "Al pie de la reja, Ana y Bea se arriman a la herbolaria.";
  const lead = "La mujer les señala el musgo:";
  outcome.beats.push({ ref: "combat-opening", kind: "event", fact: "El centinela se pone en guardia.", numbers: [], combatOpening: true });
  let terraFacts: unknown;
  let gateFacts: unknown;
  const model: DmModel = {
    async generate(_system, [message]) {
      assert.equal(message.role, "user");
      const { questions } = JSON.parse(message.text);
      assert.deepEqual(questions.map(({ id }: { id: string }) => id), ["q1", "q2"]);
      return { text: JSON.stringify({ speeches: [[{ text: quote, questionIds: ["q1", "q2"] }]] }) };
    },
    narrator: { async generate(_system, [message]) {
      assert.equal(message.role, "user");
      terraFacts = JSON.parse(message.text);
      const { beats } = JSON.parse(message.text);
      assert.equal(beats.length, 2);
      assert.equal(beats[0].actions.length, 2);
      assert.equal(beats[1].quote, quote);
      return { text: JSON.stringify({ ambience: null, callback: null, invitation: "¿Qué hacen ahora?",
        segments: [{ kind: "narration", text: actions }, { kind: "reply", replyId: beats[1].replyId, lead }] }) };
    } },
    proseGate: { async generate(_system, [message]) {
      assert.equal(message.role, "user");
      assert.equal(JSON.parse(message.text).draft, `${actions} ${lead} «${quote}» ¿Qué hacen ahora?`);
      const evidence = JSON.parse(message.text);
      gateFacts = evidence.facts;
      const { replyId, speaker } = evidence.facts.beats[1];
      assert.ok(speaker);
      assert.deepEqual(evidence.sealedReplies, [{ replyId, speaker, text: quote }]);
      assert.deepEqual(evidence.committedAttacks, []);
      return { text: '{"scores":{"stubs":2,"rollCall":2,"repetition":2,"localVoice":2,"failForward":2,"grounding":1,"droppedAction":2,"flat":2},"reasons":{}}' };
    } },
  };
  const result = await narrateSceneOutcome(model, outcome, []);
  assert.deepEqual(gateFacts, terraFacts);
  assert.equal(result.fallback, false);
  assert.equal(result.proseReviews?.[0]?.accepted, true);
  assert.deepEqual(result.speech, [
    { text: `${actions} ${lead}` },
    { text: quote, npcId: "herbalist" },
    { text: "¿Qué hacen ahora?" },
  ]);
  assert.doesNotMatch(JSON.stringify(terraFacts), /"npcId"/u);
});

test("question fallback does not reveal an unvisited destination from a social reply", async (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "well", kind: "talk", actor: "bea", span: "¿Cómo estás?", npcId: "herbalist",
      dialogueKind: "banter", questionOutcome: { status: "social", reply: "Bien, me espera la Salida del dique." } },
  ]);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Salida del dique/iu);
  const events = store.read();
  const offline = narratorReturning(new Error("offline"));
  const final = await narrateTurnOutcome(offline.model, { execution, events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId });
  assert.equal(final.fallback, true);
  assert.ok(final.speech?.some(({ npcId, text }) => npcId === "herbalist" && !/Salida del dique/iu.test(text)));
  assert.doesNotMatch(final.text, /Salida del dique/iu);
});

test("a partial scene answer keeps the unresolved reason when a concurrent finding is narrated", (t) => {
  const campaign = kit();
  campaign.kit.topologies[0].scenes[0].features[0].transitions![0].finding = "Hay una marca de tiza en el farol.";
  const { store, ctx } = setup(t, campaign);
  const reason = "La marca de tiza no indica quién la dibujó.";
  const { outcome } = play(store, ctx, 1, [firstTurn[0], {
    id: "mark", kind: "scene_question", actor: "ana", span: "¿Hay una marca y quién la dibujó?",
    findingFromIntentId: firstTurn[0].id, questionOutcome: { status: "partially_answered", unresolved: reason },
  }]);
  assert.ok(renderSceneOutcome(outcome).includes(reason));
});

test("a scene question sees the feature state at its place in the turn", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "before", kind: "scene_question", actor: "ana", span: "¿Cómo está el farol?" },
    firstTurn[0],
    { id: "after", kind: "scene_question", actor: "cai", span: "¿En qué estado está ahora el farol?" },
  ]);
  assert.match(outcome.beats.find(({ ref }) => ref === "r:before")?.fact ?? "", /está unlit/);
  assert.match(outcome.beats.find(({ ref }) => ref === "r:after")?.fact ?? "", /está lit/);
});

test("a direct scene reply seals its unresolved clause exactly once", (t) => {
  const { store, ctx } = setup(t);
  const reason = "No se ve quién dejó el farol allí.";
  const { outcome } = play(store, ctx, 1, [{
    id: "ask", kind: "scene_question", actor: "ana", span: "¿Cómo está el farol y quién lo dejó allí?",
    questionOutcome: { status: "partially_answered", unresolved: reason },
  }]);
  assert.equal(outcome.beats.filter(({ questionOutcome }) => questionOutcome?.text.includes(reason)).length, 1);
  assert.equal(renderSceneOutcome(outcome).split(reason).length - 1, 1);
});

test("a saved visible-state answer names its observer before being sealed", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{
    id: "ask", kind: "scene_question", actor: "ana", span: "¿Sigue respirando?",
    questionOutcome: { status: "partially_answered", confirmed: "La criatura está caída.",
      unresolved: "Desde donde estás no distinguís si sigue respirando." },
  }]);
  const rendered = renderSceneOutcome(outcome);
  assert.match(rendered, /Desde donde está, Ana no distingue si sigue respirando/u);
  assert.doesNotMatch(rendered, /estás|distinguís/u);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
});

test("a saved unknown scene fact reads as in-world uncertainty before sealing", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{
    id: "ask", kind: "scene_question", actor: "ana", span: "¿Acepta el alguacil una espina?",
    questionOutcome: { status: "unknown", voice: "narrator", reason: "No está establecido que el alguacil acepte una espina." },
  }]);
  assert.match(renderSceneOutcome(outcome), /Ana no puede dar por hecho que el alguacil acepte una espina/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /está establecido/u);
});

test("sealed NPC limitations keep the NPC voice instead of mentioning canon", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{
    id: "ask", kind: "talk", actor: "ana", npcId: "herbalist", dialogueKind: "answer", clueId: "latch",
    span: "¿Quién dejó el estuche?", questionOutcome: { status: "partially_answered",
      unresolved: "No se sabe en canon quién dejó el estuche. No está establecido que alguien vuelva a buscarlo." },
  }]);
  const quotes = outcome.beats.map(({ quote }) => quote ?? "").join(" ");
  assert.match(quotes, /No sé quién dejó el estuche\. No puedo dar por hecho que alguien vuelva/u);
  assert.doesNotMatch(quotes, /en canon|está establecido/u);
});

test("a gated question retains the NPC's committed prerequisite", (t) => {
  const campaign = kit();
  const discovery = campaign.kit.clues[0].discoveries[0];
  assert.equal(discovery.method, "ask");
  discovery.gate = {
    featureId: "lantern", state: "lit", refusal: "Primero prendan el farol.",
  };
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [{
    id: "gate", kind: "talk", actor: "ana", span: "¿Cómo se abre la reja?", npcId: "herbalist",
    dialogueKind: "refusal_gated", clueId: "latch",
    questionOutcome: { status: "unknown", reason: "No hay suficiente luz para explicar el mecanismo." },
  }]);
  assert.match(renderSceneOutcome(outcome), /Primero prendan el farol/);
  const draft = goodDraft(outcome);
  const reply = draft.segments[outcome.beats.findIndex(({ quote }) => quote?.includes("Primero prendan el farol"))];
  reply.lead = "La herbolaria le responde a Ana: «No se puede pasar.»";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

function play(store: SqliteCanonLog, ctx: { sessionId: string; actor: string }, turn: number, intents: TurnPlanIntent[],
  delivered: string[] = [], transcript?: Parameters<typeof buildSceneOutcome>[0]["transcript"]) {
  const execution = executeTurnPlan(plan(store, turn, intents), store, ctx, { manualRolls: false });
  const events = store.read();
  return { execution, outcome: buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered, transcript }) };
}

const firstTurn: TurnPlanIntent[] = [
  { id: "l1", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  { id: "d1", kind: "talk", actor: "ana", span: "Le pregunto a Ilse", npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
  { id: "g1", kind: "talk", actor: "cai", span: "Le pido paso al Sereno", npcId: "guard", dialogueKind: "refusal_boundary" },
  { id: "x1", kind: "travel", actor: "ana", span: "Salto a la salida", routeId: "finish" },
];

test("a hero sharing an undisclosed NPC's name keeps it in action narration", (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "set_sheet", playerId: "ana", sheet: sheet("ana", "Sereno") }, ctx);
  const { outcome } = play(store, ctx, 1, [
    { id: "move", kind: "move_local", actor: "ana", span: "Me acerco al centinela", targetId: "guard" },
  ]);
  const state = replay(store.read(), d20Ruleset);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /Sereno se acerca a centinela/iu);
  assert.equal(text.match(/\bSereno\b/giu)?.length, 1);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome), withheldNames(state, ctx.sessionId)), []);
});

/** A draft that satisfies the outcome check, as a well-behaved narrator would write it. */
type DraftSegment = { kind: "reply" | "narration"; text?: string; lead?: string; replyId?: string };
function goodDraft(outcome: Pick<SceneOutcome, "beats" | "motifs" | "callbacks" | "invitation" | "stayPromptKeys">) {
  return {
    ambience: outcome.motifs[0] ? { motifId: outcome.motifs[0].id, text: `${outcome.motifs[0].text}, lenta.` } : null,
    segments: outcome.beats.map((beat): DraftSegment => {
      const replyId = "replyId" in beat ? String(beat.replyId) : beat.quote !== undefined ? beat.ref : undefined;
      return replyId ? { kind: "reply", replyId, ...(!beat.handoffLead && !beat.crossingQuote && { lead: "La voz se abre paso entre los ruidos" }) } : { kind: "narration",
        text: beat.questionOutcome?.text ?? beat.confirmedResult ?? beat.requiredText
          ?? (beat.featureResult || beat.unansweredBy || beat.occupiedActors || beat.steer ? beat.fact : "La escena responde sin apuro.") };
    }),
    callback: outcome.callbacks[0] ? { ref: outcome.callbacks[0].ref, text: "Todavía resuena lo de antes." } : null,
    invitation: outcome.invitation?.addressedTo ? outcome.stayPromptKeys?.length
      ? `${outcome.invitation.addressedTo}, ${outcome.invitation.question}` : `¿${outcome.invitation.addressedTo}, qué hacés ahora?`
      : outcome.invitation ? "¿Qué hacen ahora?" : null,
  };
}

function narratorReturning(...drafts: (object | Error)[]) {
  const seen: { tools: string[]; messages: readonly Message[] }[] = [];
  const model: DmModel = {
    async generate(_system: string, messages: readonly Message[], tools: readonly Tool[]): Promise<Reply> {
      seen.push({ tools: tools.map(({ name }) => name), messages });
      const draft = drafts[Math.min(seen.length - 1, drafts.length - 1)];
      if (draft instanceof Error) throw draft;
      return { text: JSON.stringify(draft) };
    },
  };
  return { model, seen };
}

test("table talk and stale declarations do not send planner reasons to the narrator", async (t) => {
  const { store, ctx } = setup(t);
  const travel = { id: "go", kind: "travel", actor: "ana", span: "Cruzo a la sala.", routeId: "walk" } as const;
  const aside = { seat: "bea", text: "offroll: ¿estamos por terminar?" };
  const late = { seat: "cai", text: "Le hago un gesto a la herbolaria.", carriedOver: true };
  const tablePlan = { ...plan(store, 1, [travel]),
    inputs: [{ seat: travel.actor, text: travel.span }, aside, late],
    dispositions: [
      { seat: aside.seat, span: aside.text, status: "table_talk", reason: "Bea le pregunta a la mesa cuánto falta." },
      { seat: late.seat, span: late.text, status: "rejected", reason: "La herbolaria quedó atrás y no puede ver a Caio." },
    ] } satisfies TurnPlan;
  const execution = executeTurnPlan(tablePlan, store, ctx);
  const events = store.read();
  const params = { ...ctx, events, state: replay(events), execution, delivered: [] };
  const outcome = buildSceneOutcome(params);
  const { model, seen } = narratorReturning(goodDraft(outcome));
  const narration = await narrateTurnOutcome(model, params);
  assert.equal(narration.fallback, false);
  assert.ok(seen.length);
  const fallback = renderSceneOutcome(outcome);
  assert.match(fallback, /Sala de cadenas/iu);
  const prompts = JSON.stringify(seen.map(({ messages }) => messages));
  for (const { reason, span } of tablePlan.dispositions) {
    assert.ok(!prompts.includes(reason), reason);
    assert.ok(!fallback.includes(reason), reason);
    assert.ok(!narration.text.includes(reason), reason);
    assert.ok(!narration.text.includes(span), span);
  }
});

test("a question to another hero is voiced in character without answering for them", async (t) => {
  const { store, ctx } = setup(t);
  const question = "Bea, ¿escuchás agua del otro lado?";
  const { outcome, execution } = play(store, ctx, 1, [turnPlanIntentSchema.parse({
    id: "ask", kind: "callout", actor: "ana", targetId: "bea", span: question, calloutMode: "ask",
  })]);
  assert.equal(execution.results[0].spentAction, false);
  const narration = await narrateSceneOutcome(narratorReturning(goodDraft(outcome)).model, outcome, []);
  assert.equal(narration.fallback, false);
  assert.ok(narration.text.includes(`Ana le pregunta a Bea: «${question}»`));
});

test("delivery cues affect speech alone and don't bleed into adjacent speech or sealed quotes", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, firstTurn);
  const plain = goodDraft(outcome);
  const draft = { ...plain, segments: plain.segments.map((part, index) => index === 0
    ? { ...part, delivery: "sighs" } : index === 1 ? { ...part, delivery: "whispers" } : part) };
  const [first, reply, ...rest] = draft.segments;
  assert.match(checkNarration(outcome, { ...draft, segments: [{ ...first, delivery: "custom" }, reply, ...rest] }).join(), /delivery/u);
  assert.match(checkNarration(outcome, { ...draft, segments: [{ ...first, text: `[whispers] ${first.text}` }, reply, ...rest] }).join(), /corchetes/u);
  const original = await narrateSceneOutcome(narratorReturning(plain).model, outcome, []);
  const cued = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(cued.fallback, false);
  assert.equal(cued.text, original.text);
  assert.deepEqual(cued.speech?.filter(({ delivery }) => delivery), [
    { text: first.text, delivery: "sighs" },
    { text: outcome.beats[1].quote, npcId: outcome.beats[1].npcId, delivery: "whispers" },
  ]);
});

test("the narrator reads each sealed line and its speaker's voice so it can cue the delivery", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, firstTurn);
  const { model, seen } = narratorReturning(goodDraft(outcome));
  await narrateSceneOutcome(model, outcome, []);
  const facts = JSON.parse((seen[0].messages[0] as { text: string }).text) as { beats: Record<string, unknown>[] };
  assert.deepEqual(facts.beats.filter(({ replyId }) => replyId).map(({ speaker, voice, quote }) => ({ speaker, voice, quote })), [
    { speaker: "Herbolaria", voice: "Serena y susurrada; imágenes de savia.", quote: "Bajo el musgo hay un pestillo, tocalo despacio." },
    { speaker: "Centinela", voice: "Seco y cortante; voseo breve.", quote: "En eso no puedo ceder." },
  ]);
});

test("SceneOutcome holds committed gameplay and canonical dialogue in order, with voices and no hidden canon", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, firstTurn);
  const seqs = execution.results.flatMap(({ eventSeqs }) => eventSeqs);
  assert.deepEqual(outcome.beats.map(({ ref }) => ref), [`e${seqs[0]}`, `e${seqs[1]}`, `e${seqs[2]}`, "r:x1"]);
  const [lantern, ilse, sereno, rejected] = outcome.beats;
  assert.match(lantern.fact, /Bea.*encender el farol/i);
  assert.equal(ilse.quote, "Bajo el musgo hay un pestillo, tocalo despacio.");
  assert.deepEqual(ilse.disclosures, ["Un pestillo oculto abre la reja"]);
  assert.equal(ilse.npc?.voice, "Serena y susurrada; imágenes de savia.");
  assert.equal(sereno.quote, "En eso no puedo ceder.");
  assert.equal(sereno.npc?.voice, "Seco y cortante; voseo breve.");
  assert.equal(rejected.kind, "rejected");
  assert.deepEqual(rejected.alternatives, []);
  assert.deepEqual(outcome.motifs.map(({ id }) => id), []);
  assert.equal(outcome.invitation?.question, "¿Qué hacen ahora?");
  assert.deepEqual(outcome.invitation?.choices, []);
  const wire = JSON.stringify(outcome);
  assert.doesNotMatch(wire, new RegExp(SECRET));
  assert.doesNotMatch(wire, /Reina Ceniza|Grave\./);

  const fallback = renderSceneOutcome(outcome);
  assert.match(fallback, /Herbolaria: «Bajo el musgo hay un pestillo, tocalo despacio\.»/);
  assert.match(fallback, /Centinela: «En eso no puedo ceder\.»/);
  assert.ok(fallback.indexOf("encender el farol") < fallback.indexOf("Herbolaria") && fallback.indexOf("Herbolaria") < fallback.indexOf("Centinela"));
  assert.match(fallback, /¿Qué hacen ahora\?$/u);
});

test("asking what to do outside combat gets an open question, never a menu of options", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "watch", kind: "scene_question", actor: "ana", span: "¿Qué puedo hacer?" },
  ]);
  assert.deepEqual(outcome.invitation, { question: "¿Qué hacen ahora?", choices: [] });
  assert.doesNotMatch(renderSceneOutcome(outcome), /Encender el farol|Por ejemplo/u);
  const inspected = play(store, ctx, 2, [
    { id: "look", kind: "move_local", actor: "ana", span: "Reviso el farol", targetId: "lantern" },
  ]).outcome;
  assert.ok(!inspected.beats.some(({ fact }) => /Ahora pueden|Para seguir, primero hay que/u.test(fact)));
});

test("the Director's spotlight does not ask a seat whose message already waits for the next beat", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [{ id: "look", kind: "scene_question", actor: "ana", span: "¿Qué puedo hacer?" }]);
  const event = store.record({
    type: "complete_exploration_turn", sceneId: "yard", turn: 1, seatIds: ["ana", "bea", "cai"],
    actedIds: ["ana"], passedIds: [],
  }, ctx);
  assert.equal(event.type, "exploration_turn_completed");
  assert.equal(event.payload.invitedId, "bea");
  const events = store.read();
  const outcome = (queuedSeats?: string[]) => buildSceneOutcome({
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution: { ...execution, directorSeqs: [event.seq] }, delivered: [], queuedSeats,
  });
  assert.equal(outcome().invitation?.addressedTo, "Bea");
  assert.ok(outcome(["bea"]).invitation);
  assert.equal(outcome(["bea"]).invitation?.addressedTo, undefined);
  assert.doesNotMatch(renderSceneOutcome(outcome(["bea"])), /Bea, ¿Qué hacés ahora\?/u);
});

test("an already narrated choice list does not silence a new Director spotlight", (t) => {
  const { store, ctx } = setup(t);
  const watch = [{ id: "watch", kind: "scene_question", actor: "ana", span: "¿Qué puedo hacer?" }] as const;
  const first = play(store, ctx, 1, [...watch]).outcome;
  const { execution } = play(store, ctx, 2, [
    { id: "watch-again", kind: "support", actor: "ana", span: "Sigo vigilando", supportAction: "watch" },
  ]);
  const event = store.record({
    type: "complete_exploration_turn", sceneId: "yard", turn: 2, seatIds: ["ana", "bea", "cai"],
    actedIds: ["ana"], passedIds: [],
  }, ctx);
  assert.equal(event.type, "exploration_turn_completed");
  assert.equal(event.payload.invitedId, "bea");
  const events = store.read();
  const outcome = buildSceneOutcome({
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution: { ...execution, directorSeqs: [event.seq] }, delivered: renderedOutcomeKeys(first),
  });
  assert.ok(outcome.beats.length);
  assert.deepEqual(outcome.invitation, { question: "¿Qué hacés ahora?", choices: [], addressedTo: "Bea" });
  assert.match(renderSceneOutcome(outcome), /Bea, ¿Qué hacés ahora\?/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Encender el farol/u);
  const draft = goodDraft(outcome);
  assert.match(checkNarration(outcome, { ...draft, invitation: "¿Qué hacen ahora?" }).join(" "), /Dirigí la invitación a Bea/);
  assert.deepEqual(checkNarration(outcome, { ...draft, invitation: "Bea, ¿qué hacés?" }), []);

  const namedWithDigit = { ...outcome, invitation: { ...outcome.invitation!, addressedTo: "Bea2" } };
  assert.deepEqual(checkNarration(namedWithDigit, { ...draft, invitation: "bea2, ¿qué hacés?" }), []);
  assert.match(checkNarration(namedWithDigit, { ...draft, invitation: "Bea2, ¿qué hacés con 5 llaves?" }).join(" "),
    /invitation: sin cifras fuera de los resultados/);
});

test("outcome check rejects missing, reordered, invented-number, invented-dialogue and hidden-name drafts", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, firstTurn);
  const withheld = withheldNames(replay(store.read(), d20Ruleset), ctx.sessionId);
  assert.deepEqual(withheld, ["Sereno", "Ilse", "Reina Ceniza"]);
  const good = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, good, withheld), []);
  const broken = (patch: (draft: typeof good) => void) => {
    const draft = structuredClone(good);
    patch(draft);
    return checkNarration(outcome, draft, withheld);
  };
  assert.ok(broken((d) => { d.segments.pop(); }).length, "missing outcome");
  assert.ok(broken((d) => { d.segments.reverse(); }).length, "wrong order");
  assert.ok(broken((d) => { d.segments.push({ ...d.segments[0] }); }).length, "duplicate outcome");
  assert.ok(broken((d) => { d.segments[0].text = "Bea enciende el farol y gana 7 de vida."; }).length, "invented number");
  assert.match(broken((d) => { d.segments[0].text = "La escena responde sin apuro."; }).join(), /falta el resultado confirmado: .*Encender el farol/);
  assert.ok(broken((d) => { d.segments[0].text = "El farol prende. «Pasen», dice alguien."; }).length, "dialogue outside an utterance");
  assert.ok(broken((d) => { d.segments[1].text = "Ilse asiente en silencio."; }).length, "utterance without voice");
  assert.ok(broken((d) => { d.segments[3].text = "La Reina Ceniza bloquea el paso."; }).length, "hidden NPC");
  assert.ok(broken((d) => { d.ambience = { motifId: "inventado#9", text: "Truenos." }; }).length, "unknown motif");
});

test("narrator gets one repair against the same outcome, then a deterministic recap; it never gets tools", async (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, firstTurn);
  const events = store.read();
  const params = { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] };
  const outcome = buildSceneOutcome(params);

  const repaired = narratorReturning({ ...goodDraft(outcome), segments: [] }, goodDraft(outcome));
  const accepted = await narrateTurnOutcome(repaired.model, params);
  assert.equal(repaired.seen.length, 2);
  assert.deepEqual(repaired.seen.map(({ tools }) => tools), [[], []]);
  assert.match(JSON.stringify(repaired.seen[1].messages.at(-1)), /falta|Faltan|orden/i);
  assert.equal(accepted.fallback, false);
  assert.match(accepted.text, /^Bea .*encender el farol/iu);
  assert.match(accepted.text, /«Bajo el musgo hay un pestillo, tocalo despacio\.»/);
  assert.deepEqual(accepted.motifIds, []);

  const failing = narratorReturning(new Error("provider down"));
  const fallback = await narrateTurnOutcome(failing.model, params);
  assert.equal(failing.seen.length, 2);
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.text, renderSceneOutcome(outcome));
  assert.deepEqual(fallback.motifIds, []);
  assert.deepEqual(fallback.fallbackReasons, [{ stage: "provider" }, { stage: "provider" }]);

  const stubborn = narratorReturning({ ...goodDraft(outcome), callback: { ref: "callback:e999", text: "Recordás algo." } });
  const wrongShape = narratorReturning({ ...goodDraft(outcome), invitation: [] });
  const malformed = await narrateTurnOutcome(wrongShape.model, params);
  assert.match(malformed.fallbackReasons?.[0].reasons?.join() ?? "", /invitation.*invalid_type/u);
  const timedOut = narratorReturning(new DOMException("host details", "TimeoutError"));
  const timeout = await narrateTurnOutcome(timedOut.model, params);
  assert.deepEqual(timeout.fallbackReasons?.[0], { stage: "provider", reasons: ["timeout"] });
  const provider = narratorReturning(new ProviderRejection("private response", "HTTP 503"),
    new ProviderRejection("private refusal", "refusal"));
  const unavailable = await narrateTurnOutcome(provider.model, params);
  assert.deepEqual(unavailable.fallbackReasons, [
    { stage: "provider", reasons: ["HTTP 503"] }, { stage: "provider", reasons: ["refusal"] },
  ]);
  const rejected = await narrateTurnOutcome(stubborn.model, params);
  assert.equal(rejected.fallback, true);
  assert.deepEqual(rejected.fallbackReasons, [
    { stage: "validator", reasons: ["Callback no ofrecido"] },
    { stage: "validator", reasons: ["Callback no ofrecido"] },
  ]);
  assert.equal(stubborn.seen.length, 2);
});

test("mixed rules queries are private and the gate receives the whole public entry", async (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "q", kind: "query", actor: "ana", span: "¿Qué es la ventaja?" },
    { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  ]);
  const events = store.read();
  const narrator = narratorReturning(goodDraft(outcome));
  let reviewed = "";
  const narration = await narrateTurnOutcome({ ...narrator.model, proseGate: { async generate(_system, [message]) {
    assert.equal(message.role, "user");
    reviewed = JSON.parse(message.text).draft;
    return { text: JSON.stringify({ scores: { stubs: 2, rollCall: 2, repetition: 2, localVoice: 2,
      failForward: 2, grounding: 2, droppedAction: 2, flat: 2 }, reasons: {} }) };
  } } }, { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution });
  assert.equal(narration.text, reviewed);
  assert.doesNotMatch(narration.text, /dos d20/u);
  assert.deepEqual(narration.privateQueries, [{ seat: "ana",
    text: "Con ventaja tirás dos d20 y te quedás con el mayor; con desventaja, con el menor. No se acumulan y una cancela a la otra." }]);
});

test("saved clarification wording cannot block the repair of shared fiction", async (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "light", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  ]);
  execution.plan.clarification = {
    seat: "ana", question: "¿Qué acción querés gastar?", readings: ["Mirar el farol", "Seguir por el camino"],
  };
  const events = store.read();
  const params = { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] };
  const draft = goodDraft(buildSceneOutcome(params));
  const narrator = narratorReturning(draft);
  const reviewed: string[] = [];
  const narration = await narrateTurnOutcome({ ...narrator.model, proseGate: { async generate(_system, [message]) {
    assert.equal(message.role, "user");
    const { draft } = JSON.parse(message.text);
    reviewed.push(draft);
    const rejected = /gastar/u.test(draft) || reviewed.length === 1;
    return { text: JSON.stringify({ scores: { stubs: rejected ? 0 : 2, rollCall: 2, repetition: 2, localVoice: 2,
      failForward: 2, grounding: 2, droppedAction: 2, flat: 2 }, reasons: rejected ? { stubs: "Lenguaje del sistema." } : {} }) };
  } } }, params);
  assert.equal(narration.fallback, false);
  assert.deepEqual(narration.proseReviews?.map(({ accepted }) => accepted), [false, true]);
  assert.equal(narration.text, reviewed[1]);
  assert.ok(reviewed.every((text) => !text.includes("gastar")));
  assert.equal(narration.clarification, "Ana, ¿Qué acción querés gastar? 1) Mirar el farol 2) Seguir por el camino");
});

test("a described exit remains available without giving the narrator its unheard name", async (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "help", kind: "scene_question", actor: "ana", span: "¿Qué podemos hacer?" },
  ]);
  assert.deepEqual(outcome.invitation?.choices, []);
  const draft = { ...goodDraft(outcome), invitation: "¿Siguen hacia la Bóveda de Raíces?" };
  const { model, seen } = narratorReturning(draft, goodDraft(outcome));
  const events = store.read();
  const result = await narrateTurnOutcome(model, { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution });
  assert.equal(seen.length, 2);
  assert.equal(result.fallback, false);
  assert.doesNotMatch(result.text, /Bóveda de Raíces/u);
});

test("scene continuity compacts older public narration and intentions, without trimming the current visit", () => {
  const early = "El grupo empezó en el puente.";
  const long = "Queremos ir a la sala. " + "Llevamos la linterna. ".repeat(20);
  const context = buildNarrationContext({
    enteredAt: 20,
    names: new Map([["ana", "Ana"]]),
    narration: [
      { cursor: 1, seq: 1, text: early },
      ...[2, 3, 4, 5].map((cursor) => ({ cursor, seq: cursor, text: `Visita anterior ${cursor}.` })),
      { cursor: 6, seq: 20, text: "Llegan a la sala." },
      ...Array.from({ length: 12 }, (_, i) => ({ cursor: 7 + i, seq: 22 + i, text: `Ya en la sala: ${i}.` })),
    ],
    players: [
      { afterNarration: 5, afterRoll: 18, playerId: "ana", text: long },
      { afterNarration: 6, afterRoll: 21, playerId: "ana", text: long },
    ],
    rolls: [{ seq: 19, text: "Tirada del patio" }, { seq: 22, text: "Tirada de la sala" }],
  }, () => true);
  assert.ok(Array.isArray(context.previousScenesSummary));
  assert.equal(context.previousScenesSummary.length, 5);
  assert.doesNotMatch(JSON.stringify(context.previousScenesSummary), new RegExp(early));
  assert.match(context.previousScenesSummary.at(-1)!.text, /^Queremos ir a la sala\..*…$/u);
  assert.ok(context.previousScenesSummary.at(-1)!.text.length <= 221);
  assert.deepEqual(context.currentSceneMessages.slice(0, 2), [
    { speaker: "DM", text: "Llegan a la sala." }, { speaker: "Ana", text: long },
  ]);
  assert.equal(context.currentSceneMessages.length, 14);
  assert.deepEqual(context.currentSceneRolls, ["Tirada de la sala"]);
});

test("hidden names in public history and rejected drafts never make it into a narrator request", async (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, firstTurn);
  const events = store.read();
  const good = goodDraft(outcome);
  const { model, seen } = narratorReturning({ ...good, invitation: "¿Buscan a Reina Ceniza?" }, good);
  await narrateTurnOutcome(model, {
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [],
    transcript: {
      enteredAt: 10, names: new Map([["ana", "Ana"]]),
      narration: [{ cursor: 1, seq: 5, text: "Reina Ceniza viene." }, { cursor: 2, seq: 10, text: SECRET, recipients: ["ana"] }],
      players: [{ afterNarration: 2, afterRoll: 11, playerId: "ana", text: "¿Reina Ceniza?" }],
      rolls: [{ seq: 11, text: "Reina Ceniza · 1d20 = 20" }],
    },
  });
  assert.equal(seen.length, 2);
  assert.doesNotMatch(JSON.stringify(seen[1].messages), /Reina Ceniza|La reina duerme bajo el dique/u);
});

test("hosted scene compaction runs in the background, persists across resume and falls back on unsafe output", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-compaction-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const campaign = checkKit();
  campaign.kit.npcs.push({ ...campaign.kit.npcs[2], id: "hidden_ana", name: "Ana, la Desconocida" });
  campaign.kit.npcs.push({ ...campaign.kit.npcs[2], id: "hidden_ana_maria", name: "Ana María" });
  const { scenes, routes } = campaign.kit.topologies[0];
  const outlet = scenes[2];
  scenes.push({ ...outlet, id: "valley", name: "Valle", y: -3 });
  delete outlet.terminal;
  routes.push({ id: "valley_path", from: outlet.id, to: "valley", method: "travel", requires: [] });
  const summary = "Ana revisó la reja; el grupo quiso cruzar a la sala de cadenas para buscar una salida.";
  const compactions: { previous: string; messages: { speaker: string; text: string }[]; rolls: string[] }[] = [];
  const contexts: { previousScenesSummary: unknown; currentSceneMessages: { speaker: string; text: string }[];
    currentSceneRolls: string[] }[] = [];
  let finishFirst!: (text: string) => void;
  const firstResult = new Promise<string>((resolve) => { finishFirst = resolve; });
  const model: DmModel = {
    narrator: {
      async generate(system, messages) {
        const first = messages[0];
        assert.equal(first.role, "user");
        if (system.startsWith("Compactá")) {
          compactions.push(JSON.parse(first.text));
          return { text: compactions.length === 1 ? await firstResult : `${SECRET}. Reina Ceniza los espera.` };
        }
        const context = messages[1];
        assert.equal(context.role, "user");
        contexts.push(JSON.parse(context.text));
        const outcome: SceneOutcome = JSON.parse(first.text);
        const draft = goodDraft(outcome);
        for (const [i, beat] of outcome.beats.entries()) {
          if (/El grupo llega a /u.test(beat.fact)) draft.segments[i].text = beat.fact;
        }
        return { text: JSON.stringify(draft) };
      },
    },
    async generate(_system, messages) {
      const first = messages[0];
      assert.equal(first.role, "user");
      const { inputs }: { inputs: { seat: string; text: string }[] } = JSON.parse(first.text);
      const route = inputs.every(({ text }) => text.includes("sala de cadenas")) ? "walk"
        : inputs.every(({ text }) => text.includes("salida del dique")) ? "finish" : undefined;
      const intents = route ? inputs.map(({ seat, text }, i) => ({ id: `viaje${i}`, kind: "travel", actor: seat, span: text, routeId: route }))
        : inputs.filter(({ text }) => text === "Reviso la puerta").map(({ seat, text }) =>
          ({ id: "mirar", kind: "check", actor: seat, span: text, checkId: "mirar" }));
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  };
  let game = new MultiplayerGame(model, "compaction", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  });
  t.after(async () => { finishFirst(summary); await game.close(); });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  const canon = new SqliteCanonLog(path, d20Ruleset);
  try {
    canon.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      { id: ana.playerId, isPlayer: true, agi: 1 },
      { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
    ] } }, { sessionId: game.id, actor: "dm" });
  } finally {
    canon.close();
  }
  const publicInitiative = game.playerState(0, 0, 0, ana.token).rollResults
    .find(({ text }) => /Iniciativa · centinela:/i.test(text));
  assert.ok(publicInitiative);
  const beat = async (turn: number, first: string, second: string) => {
    game.submit(ana.token, turn, first);
    game.submit(bea.token, turn, second);
    const state = () => game.state(0, 0, 0, null);
    for (let i = 0; i < 200 && state().turn === turn; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(state().turn, turn + 1);
    return state();
  };
  game.submit(bea.token, 1, "¿Dónde está Ana María?");
  await beat(1, "Reviso la puerta", `¿Reina Ceniza? ¿${SECRET}? ¿Ana, la Desconocida?`);
  const arrived = await beat(2, "Voy a la sala de cadenas para buscar una salida.", "Voy con Ana a la sala de cadenas.");
  assert.equal(arrived.sceneId, "inside");
  assert.equal(compactions.length, 1);
  assert.equal(compactions[0].previous, "");
  assert.deepEqual({
    narrator: contexts[0].currentSceneRolls.includes(publicInitiative.text),
    compaction: compactions[0].rolls.includes(publicInitiative.text),
  }, { narrator: true, compaction: true }, "both prompts include the table's initiative label");
  const compactionInput = JSON.stringify(compactions[0]);
  assert.match(compactionInput, /para buscar una salida/);
  assert.match(compactionInput, /Voy con Ana a la sala de cadenas/);
  assert.match(compactionInput, /Ana · Prueba de PER/);
  const declaration = { speaker: "Ana", text: "Reviso la puerta" };
  assert.deepEqual(contexts[0].currentSceneMessages.find(({ text }) => text === declaration.text), declaration);
  assert.deepEqual(compactions[0].messages.find(({ text }) => text === declaration.text), declaration);
  assert.ok(contexts[0].currentSceneRolls.some((text) => text.includes("Ana · Prueba de PER")));
  const arrival = arrived.narration.find(({ turn, kind, text }) => turn === 2 && kind === "dm" && /Sala de cadenas/i.test(text));
  assert.ok(arrival);
  assert.ok(compactions[0].messages.some(({ speaker, text }) => speaker === "DM" && text === arrival.text),
    "compaction includes the public arrival");
  assert.doesNotMatch(compactionInput, /Reina Ceniza|La reina duerme bajo el dique|Una carta sellada/);
  assert.doesNotMatch(JSON.stringify([contexts[0], compactions[0]]), /Ana, la Desconocida/);
  assert.doesNotMatch(JSON.stringify(contexts[0]), /Ana María/u, "the longer withheld name wins in narrator history");
  assert.doesNotMatch(compactionInput, /Ana María/u, "the longer withheld name wins in compaction input");

  await beat(3, "Escucho las cadenas.", "Me quedo a esperar.");
  assert.ok(Array.isArray(contexts.at(-1)?.previousScenesSummary), "a pending summary must not delay the next beat");
  game.submit(ana.token, 4, "Sigo buscando una salida.");
  const waiting = game.state(0, 0, 0, null);
  assert.ok(waiting.deadline);
  assert.deepEqual(waiting.submitted, [ana.playerId]);
  finishFirst(summary);
  await game.close();
  game = new MultiplayerGame(model, "compaction", path, () => {});
  game.resume();
  assert.equal(game.state(0, 0, 0, null).deadline, waiting.deadline);
  await beat(4, "Sigo buscando una salida.", "Vigilo el canal.");
  assert.equal(contexts.at(-1)?.previousScenesSummary, summary);
  assert.equal(compactions.length, 1, "resume reused the persisted summary");

  assert.equal((await beat(5, "Voy a la salida del dique.", "Voy con Ana a la salida del dique.")).sceneId, "end");
  assert.equal(compactions.length, 2);
  assert.equal(compactions[1].previous, summary);
  assert.match(JSON.stringify(compactions[1].messages), /Escucho las cadenas/);
  assert.doesNotMatch(JSON.stringify(compactions[1].messages), /Reviso la puerta/);
  await game.close();
  game = new MultiplayerGame(model, "compaction", path, () => {});
  game.resume();
  await beat(6, "Miro el valle.", "Espero acá.");
  assert.ok(Array.isArray(contexts.at(-1)?.previousScenesSummary));
  assert.doesNotMatch(JSON.stringify(contexts.at(-1)), /Reina Ceniza|La reina duerme bajo el dique/);
  assert.equal(compactions.length, 2, "resume does not regenerate a failed compaction");
});

test("delivered motifs and callbacks are not repeated, and callbacks recall earlier committed dialogue", (t) => {
  const { store, ctx } = setup(t);
  const first = play(store, ctx, 1, firstTurn);
  const utterance = first.outcome.beats[1].ref;
  const second = play(store, ctx, 2, [
    { id: "w1", kind: "travel", actor: "ana", span: "Cruzamos a la sala", routeId: "walk" },
  ], ["lluvia#0"]);
  assert.equal(second.outcome.beats[0].frame, "Cadenas húmedas cuelgan sobre el canal negro.");
  assert.deepEqual(second.outcome.motifs.map(({ id }) => id), ["ceniza#0", "lluvia#1", "ceniza#1"]);
  assert.ok(second.outcome.callbacks.some(({ ref, fact }) => ref === `callback:${utterance}` && /Herbolaria/.test(fact)));
  const third = play(store, ctx, 3, [
    { id: "w2", kind: "travel", actor: "ana", span: "Salimos", routeId: "finish" },
  ], ["lluvia#0", "ceniza#0", `callback:${utterance}`]);
  assert.ok(!third.outcome.callbacks.some(({ ref }) => ref === `callback:${utterance}`));
  assert.equal(third.outcome.invitation, null, "no prompt after a terminal scene");
});

test("Huir outside combat explains whether the party is already at the declared destination", (t) => {
  const { store, ctx } = setup(t);
  play(store, ctx, 1, [{ id: "cross", kind: "travel", actor: "ana", span: "Cruzo a la sala", routeId: "walk" }]);
  const flee = { id: "flee", kind: "flee", actor: "ana", span: "Uso Huir", carryId: "bea" } as const;
  for (const [index, destination, obstacle] of [
    [0, { exitId: "walk" }, "no hay ningún combate activo y ya están en Sala de cadenas; no hace falta huir"],
    [1, { destinationId: "inside" }, "no hay ningún combate activo y ya están en Sala de cadenas; no hace falta huir"],
    [2, { exitId: "inside" }, "no hay ningún combate activo y ya están en Sala de cadenas; no hace falta huir"],
    [3, { exitId: "finish" }, "no hay ningún combate activo acá; no hace falta huir"],
    [4, {}, "no hay ningún combate activo acá; no hace falta huir"],
  ] as const) {
    const { execution, outcome } = play(store, ctx, index + 2, [{ ...flee, ...destination }]);
    assert.equal(execution.results[0].rejection?.code, "combat_restriction");
    assert.deepEqual(outcome.beats.map(({ requiredText }) => requiredText), [obstacle]);
  }
  assert.equal(store.read().some(({ type }) => type === "combat_fled"), false);
});

test("a refusal-only turn offers no scene callbacks, but a later substantive turn still can", (t) => {
  const { store, ctx } = setup(t);
  const { outcome: first } = play(store, ctx, 1, [firstTurn[0]]);
  const flee = { id: "flee", kind: "flee", actor: "ana", span: "Uso Huir", exitId: "walk" } as const;
  const { outcome: refused } = play(store, ctx, 2, [flee]);
  assert.deepEqual(refused.beats.map(({ kind }) => kind), ["rejected"]);
  assert.deepEqual(refused.callbacks, []);
  const { outcome: mixed } = play(store, ctx, 3, [flee, firstTurn[1]]);
  assert.ok(mixed.callbacks.some(({ ref }) => ref === `callback:${first.beats[0].ref}`));
});

test("a sealed NPC offer publishes its separate price without relying on the draft", async (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs.find(({ id }) => id === "guard")!;
  npc.offers[0].cost = "Esperar 2 rondas";
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "offer", kind: "talk", actor: "ana", span: "¿Qué ofrecés?", npcId: "guard", dialogueKind: "offer", offerId: "proof" },
  ]);
  const offer = outcome.beats.find(({ price }) => price === "Esperar 2 rondas");
  assert.ok(offer?.quote);
  const result = await narrateSceneOutcome(narratorReturning(goodDraft(outcome)).model, outcome, []);
  assert.equal(result.fallback, false);
  assert.ok(result.text.includes(`«${offer.quote}»`));
  assert.match(result.text, /Esperar 2 rondas/u);
});

test("callbacks cannot reopen a sealed deal or change its agreed price", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "guard")!.offers[0].cost = "Esperar 2 rondas";
  const { store, ctx } = setup(t, campaign);
  const deal = play(store, ctx, 1, [
    { id: "d1", kind: "talk", actor: "ana", span: "Acepto el trato", npcId: "guard", dialogueKind: "deal", offerId: "proof" },
  ]);
  const acknowledgment = play(store, ctx, 2, [
    { id: "a1", kind: "talk", actor: "ana", span: "¿Sigue en pie el trato?", npcId: "guard", dialogueKind: "acknowledge", offerId: "proof" },
  ]);
  const { outcome, execution } = play(store, ctx, 3, [
    { id: "w1", kind: "travel", actor: "ana", span: "Cruzamos a la sala", routeId: "walk" },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(outcome.scene?.name, "Sala de cadenas");
  for (const earlier of [deal, acknowledgment]) {
    const callback = outcome.callbacks.find(({ ref }) => ref === `callback:${earlier.outcome.beats[0].ref}`);
    assert.equal(callback, undefined, "settled deals and acknowledgements are not resurfaced as stock callbacks");
  }
  assert.ok(!outcome.callbacks.some(({ fact }) => /Recuerdan el trato/u.test(fact)));
});

for (const dialogueKind of ["banter", "agenda", "fear", "refusal_boundary"] as const) {
  test(`NPC privacy: ${dialogueKind} never publishes private motivations`, async (t) => {
    const campaign = kit();
    const npc = campaign.kit.npcs[0];
    Object.assign(npc, { want: "Private amber ambition", wantAfterHandoff: "Private copper ambition",
      fear: "Private cobalt fear", boundary: "Private silver boundary" });
    const privateText = /Private (?:amber|copper|cobalt|silver)/iu;
    const { store, ctx } = setup(t, campaign);
    const { outcome, execution } = play(store, ctx, 1, [
      { id: "talk", kind: "talk", actor: "ana", span: "Hablo con el centinela.", npcId: npc.id, dialogueKind },
    ]);
    const events = store.read();
    const utterance = events.find(({ type }) => type === "npc_utterance");
    if (dialogueKind === "banter") assert.equal(utterance, undefined);
    else assert.equal(utterance?.type, "npc_utterance");
    const params = { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution };
    const narrator = narratorReturning(goodDraft(outcome));
    const accepted = await narrateTurnOutcome(narrator.model, params);
    const fallback = await narrateTurnOutcome(narratorReturning(new Error("offline")).model, params);
    assert.equal(accepted.fallback, false);
    assert.equal(fallback.fallback, true);
    assert.deepEqual({
      canon: privateText.test(utterance?.payload.gist ?? ""),
      brain: privateText.test(JSON.stringify(buildPlanContext(params.state, events, ctx.sessionId, []))),
      prompt: privateText.test(JSON.stringify(narrator.seen[0].messages)),
      accepted: privateText.test(accepted.text),
      fallback: privateText.test(fallback.text),
    }, { canon: false, brain: false, prompt: false, accepted: false, fallback: false });
  });
}

test("NPC privacy: a reply and a nameless introduction do not disclose a name", (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs[0];
  npc.name = "Vela Bronce";
  npc.introduction = "Soy quien cuida la puerta.";
  npc.answers = [{ id: "weather", topic: "lluvia", line: "Llovió toda la noche." },
    { id: "register", topic: "registro", line: "En el registro figuro como Vela Bronce." }];
  const { store, ctx } = setup(t, campaign);
  const talk = (turn: number, dialogueKind: "identity" | "known", answerId?: string) => play(store, ctx, turn, [
    { id: "talk", kind: "talk", actor: "ana", span: "Hago una consulta.", npcId: npc.id, dialogueKind, answerId },
  ]);
  const unknown = () => withheldNames(replay(store.read(), d20Ruleset), ctx.sessionId).includes(npc.name);
  const firstReply = talk(1, "known", "weather");
  const firstUntold = unknown();
  const intro = talk(2, "identity");
  const introUntold = unknown();
  const disclosure = talk(3, "known", "register");
  assert.deepEqual([firstUntold, introUntold, unknown()], [true, true, false]);
  assert.doesNotMatch(renderSceneOutcome(firstReply.outcome), /Vela Bronce/u);
  assert.doesNotMatch(renderSceneOutcome(intro.outcome), /Vela Bronce/u);
  assert.match(renderSceneOutcome(disclosure.outcome), /Vela Bronce/u);
});

test("NPC privacy: withheld names stay out of narrator metadata and repair history", async (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs[1];
  npc.name = "Vela Bronce";
  npc.id = "vela_bronce";
  npc.archetype = "Vela Bronce, la herbolaria";
  campaign.kit.topologies[0].scenes[0].npcIds[1] = npc.id;
  const discovery = campaign.kit.clues[0].discoveries[0];
  assert.equal(discovery.method, "ask");
  discovery.npcId = npc.id;
  const { store, ctx } = setup(t, campaign);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "talk", kind: "talk", actor: "ana", span: "Pregunto por el pestillo.", npcId: npc.id, dialogueKind: "answer", clueId: "latch" },
  ]);
  const good = goodDraft(outcome);
  const bad = structuredClone(good);
  bad.segments[0].lead = `Se acerca ${npc.name}`;
  const narrator = narratorReturning(bad, good);
  const events = store.read();
  const result = await narrateTurnOutcome(narrator.model, {
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution,
  });
  assert.equal(narrator.seen.length, 2);
  assert.equal(result.fallback, false);
  assert.doesNotMatch(result.text, /Vela Bronce/iu);
  assert.doesNotMatch(JSON.stringify(narrator.seen), /vela[ _]bronce/iu);
});

test("NPC privacy: replayed private dialogue cannot teach a name or return via the transcript", async (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs[0];
  npc.name = "Vela Bronce";
  npc.want = "Mantener en secreto que soy Vela Bronce.";
  const { store, ctx } = setup(t, campaign);
  const { execution } = play(store, ctx, 1, [
    { id: "talk", kind: "talk", actor: "ana", span: "¿Qué querés?", npcId: npc.id, dialogueKind: "agenda" },
  ]);
  const events = store.read().map((event) => event.type === "npc_utterance"
    ? { ...event, payload: { ...event.payload, gist: npc.want } } : event);
  const state = replay(events, d20Ruleset);
  assert.ok(withheldNames(state, ctx.sessionId).includes(npc.name));
  const params = { events, state, sessionId: ctx.sessionId, execution, transcript: {
    enteredAt: 0, players: [], rolls: [], names: new Map(),
    narration: [{ cursor: 1, text: npc.want }],
  } };
  const good = goodDraft(buildSceneOutcome({ ...params, delivered: [] }));
  const bad = structuredClone(good);
  bad.segments[0].text = `Dice: «${npc.want}»`;
  const narrator = narratorReturning(bad, good);
  const narration = await narrateTurnOutcome(narrator.model, params);
  assert.equal(narration.fallback, false);
  assert.equal(narrator.seen.length, 2);
  assert.doesNotMatch(JSON.stringify(narrator.seen), /Vela Bronce|Mantener en secreto/);
  assert.doesNotMatch(narration.text, /Vela Bronce|Mantener en secreto/);
  assert.doesNotMatch(sessionRecap(events, state, ctx.sessionId) ?? "", /Vela Bronce|Mantener en secreto/);
});

test("an introduction and a practical answer use NPC knowledge without revealing a clue", (t) => {
  const campaign = kit();
  campaign.kit.npcs[0].answers = [{ id: "sluice", topic: "Cómo probar el dique", line: "Poné el oído contra la piedra, lejos de la reja." }];
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "name", kind: "talk", actor: "ana", span: "¿Cómo te llamás?", npcId: "guard", dialogueKind: "identity" },
    { id: "how", kind: "talk", actor: "bea", span: "¿Cómo probamos el dique?", npcId: "guard", dialogueKind: "known", answerId: "sluice" },
  ]);
  assert.deepEqual(outcome.beats.map(({ quote }) => quote), ["Me llamo Sereno.", "Poné el oído contra la piedra, lejos de la reja."]);
  assert.equal(replay(store.read(), d20Ruleset).sceneWorld!.clues.get("latch")!.discoveries.length, 0);
});

test("a public introduction unlocks an NPC's name only after its spoken reveal", (t) => {
  const campaign = kit();
  campaign.kit.npcs[0].answers = [{ id: "weather", topic: "lluvia", line: "Llovió toda la noche." }];
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "before", kind: "talk", actor: "ana", span: "¿Llovió?", npcId: "guard", dialogueKind: "known",
      answerId: "weather", questionOutcome: { status: "answered" } },
    { id: "intro", kind: "talk", actor: "bea", span: "¿Cómo te llamás?", npcId: "guard", dialogueKind: "identity",
      questionOutcome: { status: "answered" } },
  ]);
  const rendered = renderSceneOutcome(outcome);
  assert.equal(rendered.indexOf("Sereno"), rendered.indexOf("Me llamo Sereno.") + "Me llamo ".length);
  assert.match(rendered, /Me llamo Sereno\.[^.!?]*»[^.!?]*\bSereno\b/);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.ambience = null;
  draft.segments[0].lead = "Sereno se vuelve hacia Ana";
  assert.match(checkNarration(outcome, draft).join(), /antes de/u);
});

test("a completed feature allows natural narration and a natural deterministic recap", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [firstTurn[0]]);
  const draft = goodDraft(outcome);
  draft.segments[0].text = "Bea prende el farol.";
  const narrated = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(narrated.fallback, false);
  assert.match(narrated.text, /Bea prende el farol/);
  draft.segments[0].text = "Ana prende el farol.";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
  for (const text of [
    "Bea toca el farol, pero la tapa sigue cerrada.",
    "Bea empuja el farol, pero no cede.",
    "Bea empuja el farol, pero no se mueve.",
    "Bea toca el farol y nada cambia.",
  ]) {
    draft.segments[0].text = text;
    assert.match(checkNarration(outcome, draft).join(), /falta el resultado confirmado/, text);
  }
  const recap = await narrateSceneOutcome(narratorReturning(new Error("offline")).model, outcome, []);
  assert.equal(recap.fallback, true);
  assert.match(recap.text, /Bea consigue encender el farol/i);
  assert.doesNotMatch(recap.text, /completar la maniobra|\(Farol del patio\)/i);
});

test("an indirect question yields an audible NPC non-answer without pasting the player's words", async (t) => {
  const { store, ctx } = setup(t);
  const span = "Le pregunto a Sereno si reconoce el sello del tubo";
  const { outcome } = play(store, ctx, 1, [
    { id: "q", kind: "talk", actor: "ana", span, npcId: "guard", dialogueKind: "refusal_unknown" },
  ]);
  const draft = goodDraft(outcome);
  const narrated = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(narrated.fallback, false);
  assert.match(narrated.text, /Centinela admite que no lo sabe/);
  assert.equal(outcome.beats[0].disclosures, undefined);
  assert.doesNotMatch(JSON.stringify(outcome.beats), /le pregunto/i);
  const recap = await narrateSceneOutcome(narratorReturning(new Error("offline")).model, outcome, []);
  assert.equal(recap.fallback, true);
  assert.match(recap.text, /Centinela admite que no lo sabe/);
  assert.doesNotMatch(recap.text, /le pregunto/i);
});

test("exploration greetings and questions do not spend or require the primary action", (t) => {
  const campaign = checkKit();
  campaign.kit.npcs[0].answers = [{ id: "sluice", topic: "Cómo probar el dique", line: "Poné el oído contra la piedra." }];
  const { store, ctx } = setup(t, campaign);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "read", kind: "check", actor: "ana", span: "Reviso la puerta", checkId: "mirar" },
    { id: "ask", kind: "talk", actor: "ana", span: "Cómo probamos el dique", npcId: "guard", dialogueKind: "known", answerId: "sluice" },
    { id: "greet", kind: "talk", actor: "bea", span: "Buenas tardes", npcId: "guard", dialogueKind: "banter" },
    { id: "unknown", kind: "talk", actor: "bea", span: "Quién construyó la reja", npcId: "guard", dialogueKind: "refusal_unknown" },
    { id: "reread", kind: "check", actor: "bea", span: "Reviso la puerta yo también", checkId: "mirar" },
  ]);
  assert.deepEqual(execution.results.slice(0, 4).map(({ status, spentAction }) => [status, spentAction]), [
    ["applied", true], ["applied", false], ["applied", false], ["applied", false],
  ]);
  assert.match(renderSceneOutcome(outcome), /Ana.*ya|ya.*Ana/iu);
  assert.match(renderSceneOutcome(outcome), /Poné el oído contra la piedra/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /contra CD|nada cambió desde entonces/iu);
  assert.deepEqual(outcome.beats.find(({ quote }) => quote === "Poné el oído contra la piedra.")?.questions,
    [{ asker: "Ana", text: "Cómo probamos el dique" }]);
  assert.deepEqual(outcome.beats.find(({ unansweredBy }) => unansweredBy)?.questions,
    [{ asker: "Bea", text: "Quién construyó la reja" }]);
});

test("informational questions in one or several messages leave a primary action for a separate maneuver", (t) => {
  const { store, ctx } = setup(t);
  const first = "¿Qué querés proteger?";
  const second = "¿Qué te preocupa?";
  const third = "Enciendo el farol";
  const intents: TurnPlanIntent[] = [
    { id: "want", kind: "talk", actor: "bea", span: first, npcId: "guard", dialogueKind: "agenda" },
    { id: "fear", kind: "talk", actor: "bea", span: second, npcId: "guard", dialogueKind: "fear" },
    { ...firstTurn[0], span: third },
  ];
  const execution = executeTurnPlan({
    ...plan(store, 1, intents), inputs: [{ seat: "bea", text: `${first} ${second} ${third}` }],
  }, store, ctx, { manualRolls: false });
  assert.deepEqual(execution.results.map(({ status, spentAction, rejection }) => [status, spentAction, rejection?.code]), [
    ["applied", false, undefined], ["applied", false, undefined], ["applied", true, undefined],
  ]);
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.match(renderSceneOutcome(outcome), /Prefiero guardarme eso.*De eso no quiero hablar/is);
  assert.doesNotMatch(renderSceneOutcome(outcome), /ya usó su acción/i);
  const draft = goodDraft(outcome);
  draft.segments.at(-1)!.text = "Bea prende el farol.";
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments.at(-1)!.text = "Bea no logra prender el farol.";
  assert.match(checkNarration(outcome, draft).join(), /falta el resultado confirmado/);

  const secondTable = setup(t);
  const separate = executeTurnPlan(plan(secondTable.store, 1, intents.slice(0, 2)), secondTable.store, secondTable.ctx, { manualRolls: false });
  assert.equal(separate.results[1].spentAction, false);

  const followUpTable = setup(t);
  const thirdQuestion = "¿Cómo podemos ayudar?";
  const anotherQuestion: TurnPlanIntent = { id: "answer", kind: "talk", actor: "bea", span: thirdQuestion,
    npcId: "guard", dialogueKind: "refusal_unknown" };
  const followUp = executeTurnPlan({
    ...plan(followUpTable.store, 1, [...intents.slice(0, 2), anotherQuestion]),
    inputs: [{ seat: "bea", text: `${first} ${second}` }, { seat: "bea", text: `${first} ${thirdQuestion}` }],
  }, followUpTable.store, followUpTable.ctx, { manualRolls: false });
  assert.deepEqual(followUp.results.map(({ status, spentAction, rejection }) => [status, spentAction, rejection?.code]), [
    ["applied", false, undefined], ["applied", false, undefined], ["applied", false, undefined],
  ]);
});

test("an unknown answer stays audible now but is not offered as a callback", (t) => {
  const { store, ctx } = setup(t);
  const first = play(store, ctx, 1, [
    { id: "q", kind: "talk", actor: "ana", span: "¿Quién construyó el dique?", npcId: "guard", dialogueKind: "refusal_unknown" },
  ]);
  assert.match(first.outcome.beats[0].fact, /Centinela admite que no lo sabe/i);
  assert.doesNotMatch(renderSceneOutcome(first.outcome), /No sé/);
  const { outcome } = play(store, ctx, 2, [
    { id: "w", kind: "travel", actor: "ana", span: "Cruzamos", routeId: "walk" },
  ]);
  assert.ok(!outcome.callbacks.some(({ ref }) => ref === `callback:${first.outcome.beats[0].ref}`));
});

test("a grounded NPC answer suppresses a generic refusal but keeps a separate unknown question explicit", (t) => {
  for (const dialogueKind of [undefined, "refusal_unknown"] as const) {
    const { store, ctx } = setup(t);
    const { outcome } = play(store, ctx, 1, [
      { id: "fallback", kind: "talk", actor: "cai", span: "¿Cómo te llamás?", npcId: "guard", dialogueKind },
      { id: "history", kind: "talk", actor: "bea", span: "¿Quién construyó el dique?", npcId: "guard", dialogueKind: "refusal_unknown" },
      { id: "name", kind: "talk", actor: "ana", span: "¿Cómo te llamás?", npcId: "guard", dialogueKind: "identity" },
    ]);
    assert.deepEqual(outcome.beats.map(({ quote }) => quote), [undefined, "Me llamo Sereno."]);
    assert.match(outcome.beats[0].fact, /Centinela admite que no lo sabe/i);
    const draft = goodDraft(outcome);
    assert.deepEqual(checkNarration(outcome, draft), []);
    draft.segments[0].text = "Sereno: «No sé lo suficiente de eso para contestarte.»";
    assert.notEqual(checkNarration(outcome, draft).length, 0);
  }
});

test("the Queen answers the state of the portal without repeating a generic refusal", (t) => {
  const campaign = loadDemoKitCampaign();
  campaign.kit.topologies[0].entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "how", kind: "talk", actor: "ana", span: "¿Qué hacemos con el arco?", npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas" },
    { id: "why", kind: "talk", actor: "bea", span: "¿Qué está pasando con el portal y esa runa partida?", npcId: "queen", dialogueKind: "known", answerId: "estado_de_la_brecha" },
  ]);
  const rendered = renderSceneOutcome(outcome);
  assert.match(rendered, /la runa partida.*brecha/i);
  assert.doesNotMatch(rendered, /no sé|no aclara|deja la pregunta sin respuesta/i);
  assert.deepEqual(outcome.motifs, []);
  assert.match(rendered, /^Soberana del calabozo del sur:/u);
});

test("stabilizing the seal opens a finale handoff and changes the Queen's answers", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  const questions: TurnPlanIntent[] = [
    { id: "next", kind: "talk", actor: "bea", span: "Reina, ¿qué falta hacer ahora que el portal está estable?",
      npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas" },
    { id: "safe", kind: "talk", actor: "cai", span: "¿La brecha todavía es peligrosa?",
      npcId: "queen", dialogueKind: "known", answerId: "estado_de_la_brecha" },
  ];
  const { outcome: unsolved } = play(store, ctx, 1, questions);
  assert.match(renderSceneOutcome(unsolved), /Busquen la runa/i);
  assert.doesNotMatch(renderSceneOutcome(unsolved), /Siguen hacia El Portal del Sur/i);
  const readSeal = store.record({ type: "resolve_stakes_check", playerId: "ana", checkId: "leer_sello", manual: true }, ctx);
  assert.ok(readSeal.type === "roll_requested");
  store.record({ type: "answer_roll", rollId: readSeal.payload.rollId, answer: { total: 16 } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(store.project(), readSeal.payload.rollId), ctx);
  store.record({ type: "move_local", sceneId: topology.entrySceneId, actorId: "ana", action: "step",
    targetZone: "cuerpo_a_cuerpo", cause: { sourceId: "ana" } }, ctx);
  const { outcome: solved } = play(store, ctx, 2, [
    { id: "invert", kind: "interact", actor: "ana", span: "Trazo el cierre sobre la grieta",
      featureId: "sello_de_raices", transitionId: "invertir_sello" },
  ], [], { narration: [{ text: "Más allá está El Portal del Sur." }] });
  const { outcome: answered } = play(store, ctx, 3, questions);
  assert.match(renderSceneOutcome(answered), /no queda nada que reparar/i);
  assert.match(renderSceneOutcome(answered), /la brecha ya no empuja/i);
  assert.doesNotMatch(renderSceneOutcome(answered), /Busquen la runa|no por mucho/i);
  assert.equal(solved.invitation?.question, "¿Qué hacen ahora?");
  assert.doesNotMatch(renderSceneOutcome(solved), /Siguen hacia/i);
  assert.deepEqual(checkNarration(solved, { ...goodDraft(solved), invitation: "¿Qué hacen?" }), []);
  for (const turn of [1, 2, 3, 4]) {
    const event = store.record({
      type: "complete_exploration_turn", sceneId: topology.entrySceneId, turn,
      seatIds: ["ana", "bea", "cai"], actedIds: ["bea", "cai"], passedIds: [],
    }, ctx);
    assert.ok(event.type === "exploration_turn_completed");
    assert.equal(event.payload.pressureMoveId, undefined);
  }
  const departure = ["ana", "bea", "cai"].map((actor): TurnPlanIntent => ({
    id: actor, kind: "travel", actor, span: "Cruzo el Portal del Sur", routeId: "escapar_por_umbral",
  }));
  const { outcome: ending } = play(store, ctx, 5, departure);
  assert.equal(ending.invitation, null);
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "portal_del_sur");
});

test("a spotlight invitation after the finale route opens does not point the table at it", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  const sceneId = topology.entrySceneId;
  const readSeal = store.record({ type: "resolve_stakes_check", playerId: "ana", checkId: "leer_sello", manual: true }, ctx);
  assert.ok(readSeal.type === "roll_requested");
  store.record({ type: "answer_roll", rollId: readSeal.payload.rollId, answer: { total: 16 } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(store.project(), readSeal.payload.rollId), ctx);
  store.record({ type: "move_local", sceneId, actorId: "ana", action: "step",
    targetZone: "cuerpo_a_cuerpo", cause: { sourceId: "ana" } }, ctx);
  const { execution } = play(store, ctx, 1, [
    { id: "invert", kind: "interact", actor: "ana", span: "Trazo el cierre sobre la grieta",
      featureId: "sello_de_raices", transitionId: "invertir_sello" },
  ]);
  assert.equal(execution.results[0]?.status, "applied");
  const spotlight = store.record({ type: "complete_exploration_turn", sceneId, turn: 1,
    seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [] }, ctx);
  assert.ok(spotlight.type === "exploration_turn_completed");
  assert.equal(spotlight.payload.invitedId, "bea");
  const outcome = buildSceneOutcome({
    events: store.read(), state: store.project(), sessionId: ctx.sessionId,
    execution: { ...execution, directorSeqs: [spotlight.seq] }, delivered: [],
  });
  assert.equal(outcome.invitation?.addressedTo, "Bea");
  assert.match(renderSceneOutcome(outcome), /Bea, ¿Qué hacés ahora\?/u);
  assert.doesNotMatch(renderSceneOutcome(outcome), /El Portal del Sur|Siguen por el camino/u);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
});

test("the resolved finale prefers the Queen's open pact when it fulfils the rescue objective", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  assert.equal(store.project().generatedWorld?.objectiveId, "rescatar_al_rastreador");
  const readSeal = store.record({ type: "resolve_stakes_check", playerId: "ana", checkId: "leer_sello", manual: true }, ctx);
  assert.ok(readSeal.type === "roll_requested");
  store.record({ type: "answer_roll", rollId: readSeal.payload.rollId, answer: { total: 16 } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(store.project(), readSeal.payload.rollId), ctx);
  const preferred = () => buildPlanContext(store.project(), store.read(), ctx.sessionId, []).scene?.resolutionRouteId;
  assert.equal(preferred(), undefined);
  store.record({ type: "move_local", sceneId: topology.entrySceneId, actorId: "ana", action: "step",
    targetZone: "cuerpo_a_cuerpo", cause: { sourceId: "ana" } }, ctx);
  play(store, ctx, 1, [
    { id: "invert", kind: "interact", actor: "ana", span: "Trazo el cierre sobre la grieta",
      featureId: "sello_de_raices", transitionId: "invertir_sello" },
  ]);
  assert.equal(preferred(), "escapar_por_umbral");
  store.record({
    type: "npc_dialogue", sceneId: topology.entrySceneId, npcId: "queen", recipients: ["ana", "bea", "cai"],
    response: { kind: "deal", offerId: "tregua_del_sello" }, cause: { sourceId: "ana" },
  }, ctx);
  const routeId = preferred();
  const departure = ["ana", "bea", "cai"].map((actor): TurnPlanIntent => ({
    id: actor, kind: "travel", actor, span: "Cruzo el Portal del Sur", routeId,
  }));
  play(store, ctx, 2, departure);
  const ending = objectiveOutcome(store.project(), ctx.sessionId);
  assert.deepEqual([ending?.route.id, ending?.achieved], ["pacto_con_reina", true]);
});

test("runtime 2 spawns a boss with the kit's exact stats", (t) => {
  const campaign = kit();
  const stats: NonNullable<CampaignPackageV2["kit"]["bosses"][number]["stats"]> = {
    rank: "D", hp: 81, def: 15, attackBonus: 7, damageDice: { count: 2, sides: 6 },
    damageBonus: 4, attackRange: "cerca", actionsPerRound: 2, xp: 0, agi: -1,
    traits: ["Vigilante", "Veloz"], telegraphedSpecial: "Golpe de escudo",
  };
  campaign.kit.bosses.push({ id: "captain", npcId: "guard", motive: "Proteger el dique",
    tactics: [{ cue: "Alza el escudo", tactic: "Guarda la entrada" }], stats });
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco al Sereno", targetId: "guard" },
  ]);
  const opening = store.read().find((event) => event.type === "rule_resolved" && event.payload.action === "roll_initiative");
  assert.ok(opening?.type === "rule_resolved");
  const { combatants } = opening.payload.args as { combatants: { id: string; monster?: unknown }[] };
  assert.deepEqual(combatants.find(({ id }) => id === "guard")?.monster, {
    ...stats, id: "guard", name: "Sereno", isBoss: true, maxHp: stats.hp, zone: "cuerpo_a_cuerpo", conditions: [],
  });
});

test("runtime 2 spawns the selected boss variant when two variants share an NPC", (t) => {
  const campaign = kit();
  const tactics = [{ cue: "Alza el escudo", tactic: "Guarda la entrada" }];
  campaign.kit.bosses.push(
    { id: "sentry", npcId: "guard", motive: "Vigilar", tactics, stats: { hp: 30 } },
    { id: "captain", npcId: "guard", motive: "Proteger el dique", tactics, stats: { hp: 81, damageBonus: 5 } },
  );
  const { store, ctx } = setup(t, campaign);
  assert.equal(store.project().generatedWorld?.bossId, "captain");
  play(store, ctx, 1, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco al Sereno", targetId: "guard" },
  ]);
  const monster = store.project().sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard");
  assert.equal(monster?.maxHp, 81);
  assert.equal(monster.damageBonus, 5);
});

test("runtime 2 announces a kit boss special, then fires and consumes it once", (t) => {
  const campaign = kit();
  const special = "Golpe de escudo";
  campaign.kit.bosses.push({ id: "captain", npcId: "guard", motive: "Proteger el dique",
    tactics: [{ cue: "Alza el escudo", tactic: "Guarda la entrada" }],
    stats: { hp: 100, attackRange: "cerca", telegraphedSpecial: special } });
  const { store, ctx } = setup(t, campaign);
  for (const id of ["ana", "bea", "cai"]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...sheet(id, id), hp: 100, maxHp: 100 } }, ctx);
  }
  const read = () => store.project();
  const combat = () => read().sessions.get(ctx.sessionId)?.combat;
  const pending = () => read().sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard")?.telegraphedSpecial;
  const { outcome } = play(store, ctx, 1, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco al Sereno", targetId: "guard" },
  ]);
  assert.ok(outcome.beats.some(({ requiredText }) => requiredText?.includes(`${special} en la próxima ronda`)));
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
  assert.equal(combat()?.round, 1);
  assert.equal(pending(), special);
  for (let turn = 0; turn < 7; turn++) {
    const actor = combat()?.actor;
    assert.ok(actor);
    advanceCombat(read, ctx.sessionId, (command) => store.record(command, ctx), { handOff: actor });
  }
  assert.ok(combat()!.round >= 3);
  assert.equal(pending(), null);
  let round = 0;
  const fired: { round: number; name: string }[] = [];
  for (const event of store.read()) {
    if (event.type === "turn_started") round = event.payload.round;
    if (event.type !== "rule_resolved" || event.payload.args.actorId !== "guard") continue;
    const action = event.payload.outcome as { attack?: { special?: { name: string } } };
    if (action.attack?.special) fired.push({ round, name: action.attack.special.name });
  }
  assert.deepEqual(fired, [{ round: 2, name: special }]);
  const events = store.read();
  const rolls = tableRollResults(events, 0, ctx.sessionId, d20Canon(read(), events, ctx.sessionId));
  assert.ok(rolls.some(({ text }) => text.includes(special)));
});

test("a solo hero gets the boss warning before the special, even if opening combat reaches round two", (t) => {
  const campaign = kit();
  const special = "Golpe de escudo";
  campaign.kit.bosses.push({ id: "captain", npcId: "guard", motive: "Proteger el dique",
    tactics: [{ cue: "Alza el escudo", tactic: "Guarda la entrada" }],
    stats: { hp: 100, agi: 40, actionsPerRound: 1, attackRange: "cerca", telegraphedSpecial: special } });
  const { store, ctx } = setup(t, campaign);
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...sheet("ana", "Ana"), hp: 100, maxHp: 100 } }, ctx);
  for (const id of ["bea", "cai"]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...sheet(id, id), hp: 0, caido: true } }, ctx);
  }
  const bossAttacks = () => store.read().flatMap((event) =>
    event.type === "rule_resolved" && event.payload.action === "act" && event.payload.args.actorId === "guard"
      ? [event.payload.args] : []);
  const pending = () => store.project().sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard")?.telegraphedSpecial;

  const opening = play(store, ctx, 1, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco al Sereno", targetId: "guard" },
  ]);
  const combat = store.project().sessions.get(ctx.sessionId)?.combat;
  assert.equal(combat?.round, 2);
  assert.equal(combat.actor, "ana");
  assert.equal(bossAttacks().length, 2);
  assert.equal(bossAttacks().some(({ special }) => special === true), false);
  assert.equal(pending(), special);
  assert.ok(opening.outcome.beats.some(({ requiredText }) => requiredText?.includes(special)));
  assert.deepEqual(checkNarration(opening.outcome, goodDraft(opening.outcome)), []);

  play(store, ctx, 2, [{ id: "pass", kind: "pass_turn", actor: "ana", span: "Paso turno" }]);
  assert.equal(bossAttacks().filter(({ special }) => special === true).length, 1);
  assert.equal(pending(), null);
});

test("the boss fires its announced special when the last hero ends round one", (t) => {
  const campaign = kit();
  const special = "Golpe de escudo";
  campaign.kit.bosses.push({ id: "captain", npcId: "guard", motive: "Proteger el dique",
    tactics: [{ cue: "Alza el escudo", tactic: "Guarda la entrada" }],
    stats: { hp: 100, agi: 40, actionsPerRound: 1, attackRange: "cerca", telegraphedSpecial: special } });
  const { store, ctx } = setup(t, campaign);
  store.record({ type: "set_sheet", playerId: "ana", sheet: { ...sheet("ana", "Ana"), hp: 100, maxHp: 100 } }, ctx);
  store.record({ type: "set_sheet", playerId: "bea", sheet: { ...sheet("bea", "Bea"), hp: 100, maxHp: 100 } }, ctx);
  store.record({ type: "set_sheet", playerId: "cai", sheet: { ...sheet("cai", "Caio"), hp: 0, caido: true } }, ctx);
  const pending = () => store.project().sceneWorld?.actions.get(ctx.sessionId)?.monsters.get("guard")?.telegraphedSpecial;

  const opening = play(store, ctx, 1, [
    { id: "strike", kind: "attack", actor: "bea", span: "Ataco al Sereno", targetId: "guard" },
  ]);
  assert.equal(opening.execution.results[0]?.spentAction, true);
  assert.ok(opening.outcome.beats.some(({ requiredText }) => requiredText?.includes(special)));
  assert.deepEqual(checkNarration(opening.outcome, goodDraft(opening.outcome)), []);
  assert.equal(pending(), special);
  const before = store.project().sessions.get(ctx.sessionId)?.combat;
  assert.equal(before?.round, 1);
  assert.equal(before.actor, "ana");

  const seq = store.project().seq;
  play(store, ctx, 2, [{ id: "pass", kind: "pass_turn", actor: "ana", span: "Paso turno" }]);
  assert.equal(store.project().sessions.get(ctx.sessionId)?.combat?.round, 2);
  const attacks = store.read().flatMap((event) => event.seq > seq && event.type === "rule_resolved"
    && event.payload.action === "act" && event.payload.args.actorId === "guard"
    ? [(event.payload.outcome as { attack?: { special?: { name: string } } }).attack?.special?.name] : []);
  assert.deepEqual(attacks, [special]);
  assert.equal(pending(), null);
});

test("the Queen reacts when negotiation turns to combat and when she agrees to a ceasefire", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  play(store, ctx, 1, [
    { id: "offer", kind: "talk", actor: "ana", span: "¿Qué trato proponés?", npcId: "queen", dialogueKind: "offer", offerId: "alianza_de_contencion" },
  ]);
  const opening = play(store, ctx, 2, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco a la Reina", targetId: "queen" },
  ]);
  assert.deepEqual(opening.outcome.motifs, []);
  assert.ok(opening.outcome.beats.some(({ requiredText }) => /soberana del calabozo del sur.*negociación.*ataque/iu.test(requiredText ?? "")));
  const current = replay(store.read(), d20Ruleset).sessions.get(ctx.sessionId)?.combat?.actor;
  assert.ok(current);
  const truce = play(store, ctx, 3, [
    { id: "truce", kind: "talk", actor: current, span: "Acepto sostener las runas y respetar su dominio", npcId: "queen", dialogueKind: "deal", offerId: "alianza_de_contencion" },
  ]);
  const seal = truce.outcome.beats.findIndex(({ settled }) => settled);
  assert.ok(seal > 0);
  assert.match(truce.outcome.beats[seal - 1].requiredText ?? "", /soberana del calabozo del sur.*pelea.*tregua/iu);
  assert.match(renderSceneOutcome(truce.outcome), /pone fin al combate/u);
});

test("attacking the Queen after a factual answer does not interrupt a negotiation", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  const answer = play(store, ctx, 1, [
    { id: "runas", kind: "talk", actor: "ana", span: "¿Cómo sostenemos las runas?", npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas" },
  ]);
  assert.ok(answer.outcome.beats.some(({ quote }) => quote?.includes("Busquen la runa")));
  const opening = play(store, ctx, 2, [
    { id: "strike", kind: "attack", actor: "ana", span: "Ataco a la Reina", targetId: "queen" },
  ]);
  assert.match(renderSceneOutcome(opening.outcome), /soberana del calabozo del sur se pone en guardia ante el ataque del grupo/iu);
  assert.doesNotMatch(renderSceneOutcome(opening.outcome), /corta la negociación/u);
  const attacks = store.read().filter((event) => event.type === "rule_resolved"
    && (event.payload.outcome as { attack?: unknown }).attack);
  assert.ok(attacks.length > 0);
  assert.deepEqual(opening.outcome.committedAttacks?.map(({ seq }) => seq), attacks.map(({ seq }) => seq));
  assert.deepEqual(opening.outcome.combatEquipment?.map(({ seq }) => seq), attacks.map(({ seq }) => seq));
  assert.ok(opening.outcome.committedAttacks?.every(({ hit, damage }) => typeof hit === "boolean" && damage >= 0));
  const empty = buildSceneOutcome({ events: store.read(), state: store.project(), sessionId: ctx.sessionId,
    execution: { ...opening.execution, committedSeqs: [], combatSeqs: [], directorSeqs: [], results: [] }, delivered: [] });
  assert.deepEqual(empty.committedAttacks, []);
});

test("returning from a partial retreat and asking for help never sound like a fresh meeting with the Queen", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  topology.routes.push({ id: "regresar", from: "boveda_de_raices", to: "camara_del_portal", method: "travel", requires: [] });
  const { store, ctx } = setup(t, campaign, topology);
  const ask: TurnPlanIntent = {
    id: "runas", kind: "talk", actor: "bea", span: "¿Cómo sostenemos las runas?", npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas",
  };
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "queen", initiative: 10 }] }, ctx);
  store.record({ type: "end_combat", reason: "partial_retreat", survivors: ["ana", "bea"], fallen: ["cai"] }, ctx);
  const depart = (to: string, routeId: string): TurnPlanIntent[] => ["ana", "bea", "cai"].map((actor) =>
    ({ id: actor, kind: "travel", actor, span: `Voy a ${to}`, routeId }));
  const exit = play(store, ctx, 2, depart("la Bóveda", "retroceder_boveda"));
  assert.doesNotMatch(renderSceneOutcome(exit.outcome), /Reina Druida.*los ve volver/u);
  const arrive = play(store, ctx, 3, depart("la Cámara", "regresar"));
  assert.ok(arrive.outcome.motifs.length, "the new scene can still establish ambience");
  assert.ok(arrive.outcome.beats.some(({ requiredText }) => /soberana.*los ve volver.*sin tregua/iu.test(requiredText ?? "")));
  const answer = play(store, ctx, 4, [ask]);
  assert.equal(answer.execution.results[0].status, "applied");
  assert.deepEqual(answer.outcome.motifs, []);
  assert.match(renderSceneOutcome(answer.outcome), /^Soberana del calabozo del sur.*sin tregua/u);
  assert.match(answer.outcome.beats.find(({ quote }) => quote)?.npc?.voice ?? "", /no promete cooperación/u);
  const repeated = play(store, ctx, 5, [ask]);
  assert.ok(repeated.execution.results[0].repeatOf);
  assert.match(renderSceneOutcome(repeated.outcome), /^Soberana del calabozo del sur.*sin tregua/u);
  play(store, ctx, 6, [
    { id: "pact", kind: "talk", actor: "bea", span: "Acepto el trato", npcId: "queen", dialogueKind: "deal", offerId: "tregua_del_sello" },
  ]);
  assert.doesNotMatch(renderSceneOutcome(play(store, ctx, 7, [ask]).outcome), /sin tregua/u);
});

test("the Queen stays distrustful on return and during questions after the whole party escapes", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  topology.routes.push({ id: "regresar", from: "boveda_de_raices", to: "camara_del_portal", method: "travel", requires: [] });
  const { store, ctx } = setup(t, campaign, topology);
  const heroes = ["ana", "bea", "cai"];
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    ...heroes.map((id) => ({ id, isPlayer: true, agi: 1 })),
    { id: "queen", isPlayer: false, agi: 1, monster: createMonster("E", { id: "queen", name: "Reina Druida" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [...heroes, "queen"].map((id, i) => ({ id, initiative: 20 - i })),
    resume: { actor: "ana", round: 1 } }, ctx);
  for (const [i, actor] of heroes.entries()) {
    const { execution } = play(store, ctx, i + 1, [
      { id: "flee", kind: "flee", actor, span: "Huyo a la Bóveda", exitId: "retroceder_boveda" },
    ]);
    assert.equal(execution.results[0].status, "applied", JSON.stringify(execution.results[0].rejection));
  }
  assert.ok(store.read().some(({ type }) => type === "combat_fled"));
  assert.ok(!store.read().some(({ type }) => type === "combat_ended"));
  const arrive = play(store, ctx, 4, heroes.map((actor) =>
    ({ id: actor, kind: "travel", actor, span: "Vuelvo a la Cámara", routeId: "regresar" })));
  assert.match(renderSceneOutcome(arrive.outcome), /soberana.*los ve volver.*sin tregua/iu);
  const answer = play(store, ctx, 5, [
    { id: "runas", kind: "talk", actor: "bea", span: "¿Cómo sostenemos las runas?", npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas" },
  ]);
  assert.equal(answer.execution.results[0].status, "applied");
  assert.match(renderSceneOutcome(answer.outcome), /^(Reina Druida|Soberana).*sin tregua/u);
});

test("first Vault arrival and its fallback and recap use only public details and an open question", async (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  const { store, ctx } = setup(t, campaign, topology);
  store.record({ type: "transition_feature", sceneId: "crossroads", featureId: "pasarela_alta", transitionId: "atar_cuerda",
    cause: { sourceId: "setup" } }, ctx);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "travel", kind: "travel", actor: "ana", span: "Voy a la bóveda", routeId: "cruzar_pasarela" },
  ]);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const { model } = narratorReturning(new Error("no narrator"));
  const fallback = await narrateTurnOutcome(model, { execution, state, events, sessionId: ctx.sessionId });
  assert.equal(fallback.fallback, true);
  assert.deepEqual(outcome.invitation?.choices, []);
  for (const text of [JSON.stringify(outcome), fallback.text, sessionRecap(events, state, ctx.sessionId)!,
    JSON.stringify(playerScene(state, ctx.sessionId, "ana"))]) {
    assert.doesNotMatch(text, /Mireya|baldosa|Opciones:/iu);
  }
  assert.match(fallback.text, /vigía.*¿Qué hacen ahora\?/iu);
  const draft = goodDraft(outcome);
  assert.match(checkNarration(outcome, { ...draft, invitation: "¿Hablan con Mireya?" },
    withheldNames(state, ctx.sessionId)).join(), /no conoce: Mireya/iu);
});

test("questions about an unintroduced NPC or hidden tile do not disclose either; discoveries do", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, topology);
  const ask = (turn: number) => play(store, ctx, turn, [
    { id: "who", kind: "scene_question", actor: "ana", span: "¿Cómo sé que se llama Mireya?", targetId: "vigia" },
    { id: "tile", kind: "scene_question", actor: "bea", span: "¿Dónde está la baldosa?" },
  ]).outcome;
  const before = renderSceneOutcome(ask(1));
  assert.match(before, /vigía.*nombre/iu);
  assert.doesNotMatch(before, /Mireya|baldosa|trampa/iu);
  play(store, ctx, 2, [{ id: "intro", kind: "talk", actor: "ana", span: "¿Cómo te llamás?", npcId: "vigia", dialogueKind: "identity" }]);
  const discovery = executeTurnPlan(plan(store, 3, [
    { id: "search", kind: "check", actor: "ana", span: "Examino el umbral", checkId: "examinar_baldosa_inundada" },
  ]), store, ctx, { manualRolls: true });
  assert.ok(discovery.pendingRoll);
  executeTurnPlan(discovery.plan, store, ctx, { manualRolls: true, existingResults: discovery.results,
    resumedRoll: { rollId: discovery.pendingRoll.rollId, answer: { faces: [15] } } });
  const after = renderSceneOutcome(ask(4));
  assert.match(after, /Mireya/iu);
  assert.match(after, /Baldosa del Umbral/iu);
});

test("Mireya's disclosed tile clue stays visible while the flooded tile is physically hidden", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, topology);
  const playAnswer = (turn: number) => play(store, ctx, turn, [
    { id: "warning", kind: "talk", actor: "ana", span: "¿Qué hay bajo el agua?", npcId: "vigia",
      dialogueKind: "answer", clueId: "mecanismo_baldosa" },
  ]);
  play(store, ctx, 1, [
    { id: "proof", kind: "handoff", actor: "ana", span: "Lucho, dale el tubo a la vigía",
      clueId: "carta_de_contencion", fromId: "mensajero", targetId: "vigia" },
  ]);
  const { outcome } = playAnswer(2);
  const state = replay(store.read(), d20Ruleset);
  assert.equal(state.sceneWorld?.scenes.get("boveda_de_raices")?.features.get("baldosa_umbral")?.state, "oculta");
  const panel = playerScene(state, ctx.sessionId, "ana");
  assert.match(JSON.stringify(panel), /La baldosa desnivelada del umbral dispara la campana/iu);
  assert.match(renderSceneOutcome(outcome), /el agua tapa la baldosa del umbral/iu);
});

test("asking for help in the Vault offers no exits, features or NPCs to try", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, topology);
  const help: TurnPlanIntent = { id: "help", kind: "scene_question", actor: "ana", span: "¿Qué podemos hacer?" };
  const before = play(store, ctx, 1, [help]).outcome;
  assert.deepEqual(before.invitation?.choices, []);
  store.record({ type: "change_npc_disposition", sceneId: "boveda_de_raices", npcId: "vigia", disposition: "defeated",
    cause: { sourceId: "setup" } }, ctx);
  const after = play(store, ctx, 2, [help], [], { narration: [{ text: "La reja lleva a la Cámara del Portal." }] }).outcome;
  assert.deepEqual(after.invitation?.choices, []);
  assert.doesNotMatch(renderSceneOutcome(after), /Ir hacia|Forzar la reja|Correr el cerrojo|Hablar con/u);
});

test("observing the Vault grate does not suggest using its hidden latch", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies[0];
  topology.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, topology);
  const { outcome } = play(store, ctx, 1, [
    { id: "look", kind: "move_local", actor: "bea", span: "Examino la reja desde donde estoy", targetId: "reja_boveda" },
  ]);
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /reja/iu);
  assert.doesNotMatch(narration, /cerrojo silencioso|baldosa|la ese detalle/iu);
});

test("asking for help after a blocked grate attempt does not point at the open Chamber route", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, topology);
  const throughGrate: TurnPlanIntent = {
    id: "grate", kind: "travel", actor: "ana", span: "Voy a la Cámara por la reja", routeId: "colarse_por_reja",
  };
  const help: TurnPlanIntent = { id: "help", kind: "scene_question", actor: "bea", span: "¿Qué podemos hacer?" };
  store.record({ type: "change_npc_disposition", sceneId: "boveda_de_raices", npcId: "vigia", disposition: "defeated",
    cause: { sourceId: "setup" } }, ctx);
  const opened = play(store, ctx, 1, [throughGrate, help], [], { narration: [{ text: "La reja lleva a la Cámara del Portal." }] });
  assert.equal(opened.execution.results.find(({ intentId }) => intentId === throughGrate.id)?.rejection?.code, "route_unavailable");
  assert.deepEqual(opened.outcome.invitation?.choices, []);
});

test("explicit stay answers close a retreat without asking again", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "retreat", kind: "travel", actor: "ana", span: "Voy hacia la sala", routeId: "walk" },
    { id: "stay", kind: "stay", actor: "bea", span: "Me quedo acá" },
    { id: "light", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  ]);
  assert.ok(execution.results.some(({ intentId, status }) => intentId === "light" && status === "applied"));
  assert.ok(!store.read().some(({ type }) => type === "scene_traveled"));
  assert.doesNotMatch(renderSceneOutcome(outcome), /van con Ana|falta saber si Bea/i);
});

test("a vetoed departure runs the traveler's authorized fallback without holding the trip open", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "retreat", kind: "travel", actor: "ana", span: "Voy hacia la sala", routeId: "walk" },
    { id: "light", kind: "interact", actor: "ana", span: "Si no vamos, enciendo el farol",
      featureId: "lantern", transitionId: "light", fallbackFor: { intentId: "retreat" } },
    { id: "stay", kind: "stay", actor: "bea", span: "Me quedo acá" },
  ]);
  assert.equal(execution.results.find(({ intentId }) => intentId === "light")?.status, "applied");
  assert.ok(!store.read().some(({ type }) => type === "scene_traveled"));
  assert.doesNotMatch(renderSceneOutcome(outcome), /van con Ana|falta saber si Bea/i);
});

test("an authored prop changes custody and the public outcome must show each handoff", (t) => {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la llave de hierro", holderNpcId: "herbalist", releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const { store, ctx } = setup(t, campaign);
  const hand = (turn: number, from: string, to: string, openProp?: true) => play(store, ctx, turn, [{
    id: "hand", kind: "handoff", actor: "ana", span: "Pasá la llave", clueId: "latch", fromId: from, targetId: to,
    ...(openProp && { openProp }),
  }]);
  assert.equal(hand(1, "herbalist", "ana", true).execution.results[0].status, "rejected", "a solid prop cannot open");
  const first = hand(2, "herbalist", "ana");
  assert.equal(first.execution.results[0].status, "applied");
  assert.equal(first.outcome.beats[0].confirmedResult, "Herbolaria le entrega la llave de hierro a Ana.");
  assert.match(checkNarration(first.outcome, { ...goodDraft(first.outcome), segments: [{ kind: "narration", text: "Herbolaria le muestra la llave a Ana." }] }).join(" "), /resultado confirmado/);
  assert.equal(hand(3, "herbalist", "guard").execution.results[0].status, "rejected", "Ilse no longer has it");
  assert.equal(hand(4, "ana", "guard").outcome.beats[0].confirmedResult, "Ana le entrega la llave de hierro a centinela.");
});

test("a sealed deal acknowledges acceptance in an authored voice instead of reading a contract", (t) => {
  const campaign = kit();
  campaign.kit.npcs[0].offers[0].seal = "Bueno. Me quedo acá hasta que pase la ronda; después probamos el dique.";
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [{ id: "o", kind: "talk", actor: "ana", span: "¿Qué proponés?", npcId: "guard", dialogueKind: "offer", offerId: "proof" }]);
  const { outcome } = play(store, ctx, 2, [{ id: "d", kind: "talk", actor: "bea", span: "Aceptamos, nos quedamos a esperar.", npcId: "guard", dialogueKind: "deal", offerId: "proof" }]);
  assert.equal(outcome.beats[0].quote, "Bueno. Me quedo acá hasta que pase la ronda; después probamos el dique.");
  assert.doesNotMatch(outcome.beats[0].fact, /Compromiso acordado/);
  const after = play(store, ctx, 3, [{ id: "w", kind: "travel", actor: "ana", span: "Cruzamos", routeId: "walk" }]);
  assert.ok(!after.outcome.callbacks.some(({ fact }) => /Recuerdan el trato/u.test(fact)));
});

test("acknowledging a settled promise does not crowd out opening, delivering and reading its prop", (t) => {
  const campaign = kit();
  campaign.kit.npcs[1].offers.push({ id: "show", terms: "Te voy a mostrar el pestillo", cost: "No toques las ramas" });
  campaign.kit.clues[0].prop = { name: "el estuche de hierro", holderNpcId: "herbalist", openable: true, releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const discovery = campaign.kit.clues[0].discoveries.find((entry) => entry.method === "ask" && entry.npcId === "herbalist");
  if (!discovery || discovery.method !== "ask") assert.fail("Expected the herbalist's clue answer");
  discovery.answer = "Un pestillo oculto abre la reja. Díganme y les entrego el estuche.";
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [{ id: "deal", kind: "talk", actor: "ana", span: "Acepto", npcId: "herbalist", dialogueKind: "deal", offerId: "show" }]);
  const { execution, outcome } = play(store, ctx, 2, [
    { id: "ack", kind: "talk", actor: "ana", span: "Como quedamos", npcId: "herbalist", dialogueKind: "acknowledge", offerId: "show" },
    { id: "hand", kind: "handoff", actor: "ana", span: "Abrí el estuche y pasámelo", clueId: "latch", fromId: "herbalist", targetId: "ana", openProp: true },
    { id: "read", kind: "talk", actor: "ana", span: "Quiero ver qué dice", npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
  ]);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied", "applied"]);
  assert.ok(!outcome.beats.some(({ fact }) => /Ya está acordado/u.test(fact)));
  assert.equal(outcome.beats[0].confirmedResult, "Herbolaria abre el estuche de hierro y se lo entrega a Ana.");
  assert.deepEqual(outcome.beats[1].disclosures, ["Un pestillo oculto abre la reja"]);
  assert.equal(outcome.beats[1].quote, "Un pestillo oculto abre la reja");
});

test("the planner can match one player's acceptance with another player's proof from a prior scene", async (t) => {
  const { store, ctx } = setup(t);
  play(store, ctx, 1, [
    { id: "ask", kind: "talk", actor: "bea", span: "¿Cómo pasamos sin la llave?", npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
  ]);
  play(store, ctx, 2, [{ id: "walk", kind: "travel", actor: "ana", span: "Cruzamos a la otra sala", routeId: "walk" }]);
  play(store, ctx, 3, [{ id: "offer", kind: "talk", actor: "ana", span: "¿Qué proponés?", npcId: "guard", dialogueKind: "offer", offerId: "proof" }]);
  const inputs = [{ seat: "ana", text: "Aceptamos el trato." }, { seat: "bea", text: "Mirá, descubrimos el pestillo bajo el musgo." }];
  const events = store.read();
  const model: DmModel = {
    async generate(system, [message]) {
      assert.equal(message.role, "user");
      const { scene } = JSON.parse(message.text!);
      assert.match(system, /una persona puede aceptar o jurar y otra mostrar la prueba/);
      assert.deepEqual(scene.knownClues, [{
        id: "latch", fact: "Un pestillo oculto abre la reja", knownBy: ["bea", "ana", "cai"], foundIn: ["yard"],
      }]);
      assert.equal(scene.npcs[0].offers[0].status, "proposed");
      return { text: JSON.stringify({ intents: [{
        id: "seal", kind: "talk", actor: "ana", span: inputs[0].text, npcId: "guard", dialogueKind: "deal", offerId: "proof",
      }] }), calls: [] };
    },
  };
  const accepted = await planTurn(model, { runId: ctx.sessionId, sessionId: ctx.sessionId, turn: 4, state: replay(events, d20Ruleset), events, inputs });
  assert.equal(executeTurnPlan(accepted, store, ctx, { manualRolls: false }).results[0].status, "applied");
  const event = store.read().filter((entry) => entry.type === "npc_utterance").at(-1);
  assert.deepEqual(event?.payload.response, { kind: "deal", offerId: "proof" });
});

test("session recap names the scene and the open question without replaying dialogue", (t) => {
  const { store, ctx } = setup(t);
  play(store, ctx, 1, firstTurn);
  const events = store.read();
  const recap = sessionRecap(events, replay(events, d20Ruleset), ctx.sessionId);
  assert.match(recap ?? "", /^Hasta acá: están en Patio del dique\./);
  assert.doesNotMatch(recap ?? "", /«|\n/u);
  assert.ok(recap && recap.length < 100);
  assert.match(recap ?? "", /¿Qué hacen ahora\?$/u);
  assert.doesNotMatch(recap ?? "", new RegExp(SECRET));
});

test("hosted runtime 2 opens with the action, recaps once on resume and falls back with arrival ambience", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-w5-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const offered: string[][] = [];
  let narratorDown = false;
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      const payload = JSON.parse((messages[0] as { text: string }).text) as Record<string, unknown>;
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        const inputs = payload.inputs as { seat: string; text: string }[];
        const intents = inputs.map(({ seat, text }, i) => text.includes("Ilse")
          ? { id: `i${i}`, kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" }
          : text.includes("farol")
            ? { id: `i${i}`, kind: "interact", actor: seat, span: text, featureId: "lantern", transitionId: "light" }
            : { id: `i${i}`, kind: "travel", actor: seat, span: text, routeId: "walk" });
        return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: intents.slice(0, 2) } }] };
      }
      const outcome = payload as unknown as SceneOutcome;
      offered.push(outcome.motifs.map(({ id }) => id));
      if (narratorDown) throw new Error("narrator offline");
      const draft = goodDraft(outcome);
      if (draft.segments[0]?.kind === "reply") draft.segments[0].lead = "Herbolaria dice:";
      return { text: JSON.stringify(draft) };
    },
  };
  const audit = () => {};
  const waitTurn = async (game: MultiplayerGame, turn: number) => {
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < turn; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(game.state(0, 0, 0, null).turn, turn);
  };
  let game = new MultiplayerGame(model, "w5", path, audit, { size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 3, kitCampaign: kit() });
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Le pregunto a Ilse por la reja");
  game.submit(bea.token, 1, "Enciendo el farol");
  await waitTurn(game, 2);
  const turnOne = game.state(0, 0, 0, null).narration.filter(({ kind, turn }) => kind === "dm" && turn === 1).at(-1)!;
  assert.match(turnOne.text, /^Herbolaria dice:/u);
  assert.match(turnOne.text, /Herbolaria dice: «Bajo el musgo hay un pestillo, tocalo despacio\.»/);
  assert.ok(!("motifs" in turnOne), "delivered motif ids stay server-side");

  game.setPaused(true);
  game.setPaused(false);
  assert.ok(!game.state(0, 0, 0, null).narration.some(({ text }) => text.startsWith("Hasta acá:")));

  for (let restart = 0; restart < 2; restart++) {
    await game.close();
    game = new MultiplayerGame(model, "w5", path, audit);
    game.resume();
  }
  t.after(async () => { await game.close(); });
  const recaps = game.state(0, 0, 0, null).narration.filter(({ text }) => text.startsWith("Hasta acá:"));
  assert.equal(recaps.length, 1, "resume recaps once per canon head");
  assert.doesNotMatch(recaps[0].text, /«|Bajo el musgo/u);

  narratorDown = true;
  game.submit(ana.token, 2, "Cruzamos a la sala");
  game.submit(bea.token, 2, "Voy con Ana");
  await waitTurn(game, 3);
  assert.deepEqual(offered[0], []);
  assert.deepEqual(offered.at(-1), ["lluvia#0", "ceniza#0", "lluvia#1"]);
  const turnTwo = game.state(0, 0, 0, null).narration.filter(({ kind, turn }) => kind === "dm" && turn === 2).at(-1)!;
  assert.match(turnTwo.text, /^Llovizna sobre la reja oxidada\./);
  assert.match(turnTwo.text, /Sala de cadenas/);
  assert.match(turnTwo.text, /¿Qué hacen ahora\?$/u);
});

test("a contested feature transition goes back to the planner before the helper can take the declared action", async (t) => {
  const { store, ctx } = setup(t);
  const inputs = [{ seat: "ana", text: "Sujeto la cadena mientras Bea enciende el farol" },
    { seat: "bea", text: "Enciendo el farol" }];
  const direct = { id: "light", kind: "interact", actor: "bea", span: inputs[1].text, featureId: "lantern", transitionId: "light" };
  const competing = { id: "steady", kind: "stunt", actor: "ana", span: inputs[0].text,
    stuntSource: { kind: "feature", id: "lantern", transitionId: "light" } };
  const seen: string[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      const last = messages.at(-1);
      seen.push(last?.role === "user" ? last.text : "");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: seen.length === 1 ? [competing, direct] : [direct] } }] };
    },
  };
  const events = store.read();
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  const execution = executeTurnPlan(planned, store, ctx);
  const after = store.read();
  const text = renderSceneOutcome(buildSceneOutcome({ events: after, state: replay(after), sessionId: ctx.sessionId, execution, delivered: [] }));
  assert.match(text, /Bea consigue encender el farol/);
  assert.doesNotMatch(text, /Ana consigue encender|nada cambió/);
  assert.match(seen[1], /maniobra|transici[oó]n/iu);
});

test("Bea gets credit for the feature transition while Ana supports her", async (t) => {
  const { store, ctx } = setup(t);
  const inputs = [{ seat: "ana", text: "Te sostengo la luz mientras Bea enciende el farol" },
    { seat: "bea", text: "Enciendo el farol" }];
  const intents: TurnPlanIntent[] = [
    { id: "steady", actor: "ana", span: inputs[0].text, kind: "support", supportAction: "assist" },
    { id: "light", actor: "bea", span: inputs[1].text, kind: "interact", featureId: "lantern", transitionId: "light" },
  ];
  const model: DmModel = {
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
    },
  };
  const events = store.read();
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  const { results } = executeTurnPlan(planned, store, ctx);
  assert.deepEqual(results.map(({ actor, kind, status }) => [actor, kind, status]),
    [["ana", "support", "applied"], ["bea", "interact", "applied"]]);
  assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned" ? [event.payload.cause.sourceId] : []), ["bea"]);
});

function gateKit() {
  const campaign = kit();
  campaign.kit.topologies[0].scenes[0].features.push({
    id: "gate", name: "Reja", initialState: "latched", states: ["latched", "unlatched", "open"],
    transitions: [
      { id: "unlatch", from: "latched", to: "unlatched", action: "Levantar el pestillo" },
      { id: "open", from: "unlatched", to: "open", action: "Abrir la reja" },
    ],
  });
  return campaign;
}

test("the planner identifies distinct sequential gate actions before they execute", async (t) => {
  const { store, ctx } = setup(t, gateKit());
  const intents: TurnPlanIntent[] = [
    { id: "unlatch", kind: "interact", actor: "ana", span: "Levanto el pestillo", featureId: "gate" },
    { id: "open", kind: "interact", actor: "bea", span: "Después abro la reja", featureId: "gate" },
  ];
  const { inputs } = plan(store, 1, intents);
  const events = store.read();
  const replies: string[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      const last = messages.at(-1);
      replies.push(last?.role === "user" ? last.text : "");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: replies.length === 1 ? intents : intents.map((intent) => ({ ...intent, transitionId: intent.id })),
      } }] };
    },
  };
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  executeTurnPlan(planned, store, ctx);
  assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned"
    ? [[event.payload.transitionId, event.payload.cause.sourceId]] : []), [["unlatch", "ana"], ["open", "bea"]]);
  assert.match(replies[0], /"id":"open","from":"unlatched"/);
  assert.match(replies[1], /pasos distintos, indicá el transitionId/);
});

test("two heroes lifting the same latch cannot silently open the gate", async (t) => {
  const { store, ctx } = setup(t, gateKit());
  const intents: TurnPlanIntent[] = [
    { id: "unlatch", kind: "interact", actor: "ana", span: "Levanto el pestillo", featureId: "gate", transitionId: "unlatch" },
    { id: "also_unlatch", kind: "interact", actor: "bea", span: "Yo también levanto el pestillo", featureId: "gate" },
  ];
  const { inputs } = plan(store, 1, intents);
  const events = store.read();
  const replies: string[] = [];
  const model: DmModel = {
    async generate(_system, messages) {
      const last = messages.at(-1);
      replies.push(last?.role === "user" ? last.text : "");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: replies.length === 1 ? intents : intents.slice(0, 1) } }] };
    },
  };
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  executeTurnPlan(planned, store, ctx);
  assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned"
    ? [[event.payload.transitionId, event.payload.cause.sourceId]] : []), [["unlatch", "ana"]]);
  assert.match(replies[1], /Una misma maniobra de Reja/);
});

async function assertSharedSealInversion(t: TestContext, text: string) {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign);
  store.record({ type: "resolve_stakes_check", playerId: "cai", checkId: "leer_sello", manual: true }, ctx);
  const requested = store.read().at(-1)!;
  assert.ok(requested.type === "roll_requested");
  store.record({ type: "answer_roll", rollId: requested.payload.rollId, answer: { total: 16 } }, { ...ctx, actor: "cai" });
  store.record(resumeRule(replay(store.read()), requested.payload.rollId), ctx);
  for (const actorId of ["ana", "bea"]) {
    store.record({ type: "move_local", sceneId: "camara_del_portal", actorId, action: "step",
      targetZone: "cuerpo_a_cuerpo", cause: { sourceId: actorId } }, ctx);
  }
  const events = store.read();
  const inputs = [{ seat: "ana", text }, { seat: "bea", text }];
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: inputs.map(({ seat, text: span }) => ({
          id: seat, actor: seat, span, kind: "interact", featureId: "sello_de_raices", transitionId: "invertir_sello",
        })),
      } }] };
    },
  };
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 19, sessionId: ctx.sessionId, state: replay(events), events, inputs });
  const { results } = executeTurnPlan(planned, store, ctx);
  assert.equal(calls, 1);
  assert.deepEqual(results.map(({ status, rejection }) => [status, rejection?.code]), [
    ["applied", undefined], ["rejected", "already_resolved"],
  ]);
  assert.match(results[1]?.rejection?.obstacle ?? "", /ya quedó hecha/);
  assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned" ? [event.payload.transitionId] : []),
    ["invertir_sello"]);
}

test("the planner lets two declared attempts at the available seal inversion reach canon adjudication", async (t) => {
  await assertSharedSealInversion(t, "Intento invertir el pulso del sello siguiendo la grieta que descifró Ivo.");
});

test("duplicate seal attempts do not require a particular Spanish verb form", async (t) => {
  for (const text of [
    "Invierto el pulso del sello",
    "Voy a invertir el pulso",
    "Mirá, invierto el pulso del sello",
    "Invierto el pulso para que el portal se estabilice",
  ]) {
    await t.test(text, (t) => assertSharedSealInversion(t, text));
  }
});

test("opposite branches can assign the same feature transition to different heroes", async (t) => {
  for (const succeeds of [true, false]) {
    await t.test(succeeds ? "primary applies" : "primary is rejected", async (t) => {
      const { store, ctx } = setup(t);
      const intents: TurnPlanIntent[] = [
        { id: "ask", kind: "talk", actor: "cai", span: "Pregunto por el pestillo", dialogueKind: "answer",
          npcId: succeeds ? "herbalist" : "missing", clueId: "latch" },
        { id: "on_success", kind: "interact", actor: "ana", span: "Si Ilse contesta, enciendo el farol",
          featureId: "lantern", transitionId: "light", dependsOn: ["ask"] },
        { id: "on_rejection", kind: "interact", actor: "bea", span: "Si no podemos preguntarle, enciendo el farol",
          featureId: "lantern", transitionId: "light", fallbackFor: { intentId: "ask", onRejection: ["invalid_target"] } },
      ];
      const { inputs } = plan(store, 1, intents);
      const events = store.read();
      const model: DmModel = {
        async generate() {
          return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
        },
      };
      const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
      const { results } = executeTurnPlan(planned, store, ctx);
      assert.deepEqual(results.map(({ intentId, status }) => [intentId, status]), succeeds
        ? [["ask", "applied"], ["on_success", "applied"], ["on_rejection", "not_chosen"]]
        : [["ask", "rejected"], ["on_success", "rejected"], ["on_rejection", "applied"]]);
      assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned"
        ? [event.payload.cause.sourceId] : []), [succeeds ? "ana" : "bea"]);
    });
  }
});

test("fallbacks for distinct rejection codes can assign the same transition to different heroes", async (t) => {
  for (const [name, featureId, overlapping] of [
    ["target is missing", "missing", false],
    ["transition is unavailable", "door", false],
    ["overlapping rejection codes still conflict", "missing", true],
  ] as const) {
    await t.test(name, async (t) => {
      const { store, ctx } = setup(t);
      const intents: TurnPlanIntent[] = [
        { id: "try_door", kind: "interact", actor: "cai", span: "Abro la puerta", featureId },
        { id: "on_target", kind: "interact", actor: "ana", span: "Si no encontramos la puerta, enciendo el farol",
          featureId: "lantern", transitionId: "light", fallbackFor: { intentId: "try_door", onRejection: ["invalid_target"] } },
        { id: "on_source", kind: "interact", actor: "bea", span: "Si no podemos abrir la puerta, enciendo el farol",
          featureId: "lantern", transitionId: "light",
          fallbackFor: { intentId: "try_door", onRejection: overlapping ? ["invalid_source", "invalid_target"] : ["invalid_source"] } },
      ];
      const { inputs } = plan(store, 1, intents);
      const events = store.read();
      const model: DmModel = {
        async generate() {
          return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
        },
      };
      const planned = planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state: replay(events), events, inputs });
      if (overlapping) {
        await assert.rejects(planned, /Una misma maniobra de Farol/);
        return;
      }
      const { results } = executeTurnPlan(await planned, store, ctx);
      const missing = featureId === "missing";
      assert.equal(results[0].rejection?.code, missing ? "invalid_target" : "invalid_source");
      assert.deepEqual(results.slice(1).map(({ status }) => status), missing ? ["applied", "not_chosen"] : ["not_chosen", "applied"]);
      assert.deepEqual(store.read().flatMap((event) => event.type === "feature_transitioned"
        ? [event.payload.cause.sourceId] : []), [missing ? "ana" : "bea"]);
    });
  }
});

test("a natural-one failure with two ticks of the same clock tells the horn once and keeps the fill consequence", (t) => {
  const campaign = checkKit();
  const yard = campaign.kit.topologies[0].scenes[0];
  yard.clocks![0].signal = "Retumba el cuerno";
  yard.checks![0].failure = [{ type: "clock", clockId: "crecida", amount: 1 }];
  yard.checks![0].natural1 = [{ type: "clock", clockId: "crecida", amount: 1 }];
  const { store, ctx } = setup(t, campaign);
  const proposal = plan(store, 1, [{ id: "force", kind: "check", actor: "ana", span: "Fuerzo el farol", checkId: "forzar" }]);
  const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [1] } } });
  const events = store.read();
  const state = replay(events);
  assert.equal(state.sceneWorld?.scenes.get("yard")?.clocks.get("crecida")?.progress, 2);
  const text = renderSceneOutcome(buildSceneOutcome({ events, state, sessionId: ctx.sessionId, execution, delivered: [] }));
  assert.equal(text.match(/Retumba el cuerno/g)?.length, 1, text);
  assert.match(text, /El agua desborda el patio/);
  assert.doesNotMatch(text, /segmentos/u);
});

test("a failed Portal check narrates the clock signal without raw segments or announcing a fill", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  const proposal = plan(store, 1, [{ id: "seal", kind: "check", actor: "ana", span: "Estabilizo el sello", checkId: "estabilizar_sello" }]);
  const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [2] } } });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.doesNotMatch(renderSceneOutcome(outcome), /\d+ de \d+ segmentos/u);
  assert.ok(!outcome.beats.some(({ complicationCue }) => complicationCue));
});

test("a failed stakes check that grants a clue narrates discovery at a cost without exposing the clue", (t) => {
  const campaign = checkKit();
  const [force, inspect] = campaign.kit.topologies[0].scenes[0].checks!;
  force.failure.push(inspect.success[0]);
  const { store, ctx } = setup(t, campaign);
  const proposal = plan(store, 1, [{ id: "force", kind: "check", actor: "ana", span: "Fuerzo el farol", checkId: "forzar" }]);
  const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [2] } } });
  const events = store.read();
  const text = renderSceneOutcome(buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] }));
  assert.match(text, /Ana.*consigue.*pista.*pero/iu);
  assert.match(text, /El agua sube por la reja/u);
  assert.doesNotMatch(text, /no consigue|se guarda una pista|segmentos|gana Inspiración|Una carta sellada/iu);
});

test("a notice read at a cost gives Terra ink on the notice instead of a generic rain signal", (t) => {
  const campaign = checkKit();
  const yard = campaign.kit.topologies[0].scenes[0];
  const [force, inspect] = yard.checks!;
  yard.clocks![0].signal = "La lluvia aumenta; se pierden detalles pequeños del paisaje.";
  yard.checks![0] = { ...force, observation: true, reason: "Leer un aviso con las letras corridas.",
    success: inspect.success, failure: [{ type: "clock", clockId: "crecida", amount: 1 }, ...inspect.success], natural20: [] };
  const { store, ctx } = setup(t, campaign);
  const proposal = plan(store, 1, [{ id: "read", kind: "check", actor: "ana", span: "Leo el aviso", checkId: "forzar" }]);
  const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll, JSON.stringify(pending.results));
  const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [2] } } });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
  const cost = outcome.beats.find((beat) => beat.clueAtCost)?.clueAtCost?.cost.join(" ") ?? "";
  assert.match(cost, /tinta.*aviso.*solo una parte.*resto.*ilegible/u);
  assert.doesNotMatch(cost, /detalles pequeños/u);
});

test("a live host pauses rather than publishing deterministic narration when Terra stays unavailable", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-narration-pause-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const model: DmModel = {
    narrator: { async generate() { calls++; throw new Error("Terra offline"); } },
    async generate() { return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] }; },
  };
  const audit: Record<string, unknown>[] = [];
  const host = { strictNarration: true, checkpointsDir: dir };
  const game = new MultiplayerGame(model, "narration-pause", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  }, host);
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  assert.ok(audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 0));
  game.submit(ana.token, 1, "Espero.");
  game.submit(bea.token, 1, "Espero.");
  for (let i = 0; i < 200 && !audit.some(({ event }) => event === "narration_fallback"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = game.state(0, 0, 0, null);
  assert.equal(calls, 2);
  assert.equal(state.turn, 1);
  assert.equal(state.phase, "retryable");
  assert.equal(state.paused, true);
  assert.equal(state.narration.filter(({ kind }) => kind === "dm").length, 1, "only the opening scene is public");
  assert.ok(!state.narration.some(({ text }) => text.includes("reintentar")));
  assert.ok(!audit.some(({ event, turn }) => event === "round_checkpoint" && turn === 1));
});

test("a host retry hands the narrator the rejection that paused the turn instead of resending the same request", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-narration-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const requests: string[] = [];
  const model: DmModel = {
    narrator: { async generate(_system, messages) {
      requests.push(JSON.stringify(messages));
      return { text: JSON.stringify({ ambience: null, segments: [{ kind: "reply", replyId: "r:nadie" }], callback: null,
        invitation: "¿Qué hacen ahora?" }) };
    } },
    async generate() { return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [] } }] }; },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, "narration-retry", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  }, { strictNarration: true, checkpointsDir: dir });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "sanador");
  const fallbacks = async (count: number) => {
    for (let i = 0; i < 200 && audit.filter(({ event }) => event === "narration_fallback").length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  game.submit(ana.token, 1, "Espero.");
  game.submit(bea.token, 1, "Espero.");
  await fallbacks(1);
  assert.equal(requests.length, 2);
  const [paused] = audit.filter(({ event }) => event === "narration_fallback") as { attempts: { reasons?: string[] }[] }[];
  const reason = paused.attempts.at(-1)?.reasons?.[0];
  assert.ok(reason);
  assert.ok(!requests[0].includes("borradores anteriores"));
  game.hostRetry(1);
  await fallbacks(2);
  assert.equal(requests.length, 4);
  assert.notEqual(requests[2], requests[0], "the retry never rebuilds the request that already failed");
  assert.ok(requests[2].includes("2 borradores anteriores de este mismo outcome no pasaron el control"));
  assert.ok(requests[2].includes(JSON.stringify(reason).slice(1, -1)));
  game.hostRetry(1);
  await fallbacks(3);
  assert.equal(requests.length, 6);
  assert.notEqual(requests[4], requests[2], "a second retry of the same rejection still asks differently");
  assert.ok(requests[4].includes("4 borradores anteriores de este mismo outcome no pasaron el control"));
});

test("an exploration step in the current zone gives the hero a beat without location bookkeeping", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [{ id: "move", kind: "move_local", actor: "bea", span: "Me muevo por el patio" }]);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /Bea se mueve por el lugar/);
  assert.doesNotMatch(text, /Movimiento local|sin abandonar/i);
});

test("a same-zone exploration step toward an ally is confirmed without a movement event", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "step", kind: "move_local", actor: "ana", targetId: "bea", span: "Me coloco al lado de Bea." },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.deepEqual(execution.results[0].eventSeqs, []);
  assert.ok(!outcome.beats.some(({ gestureOnly }) => gestureOnly));
  const index = outcome.beats.findIndex(({ ref }) => ref === "r:step");
  assert.notEqual(index, -1);
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[index].text = "Ana no alcanza a colocarse junto a Bea.";
  assert.deepEqual(checkNarration(outcome, draft), ["r:step: falta el resultado confirmado: Ana se coloca junto a Bea."]);
});

const shieldStep = { id: "step", kind: "move_local", actor: "ana", targetId: "bea",
  span: "Me coloco al lado de Bea y levanto el escudo.", gestureSpan: "levanto el escudo" } satisfies TurnPlanIntent;

test("a same-zone ally step can narrate a declared gesture without losing the positioning result", async (t) => {
  const { store, ctx } = setup(t);
  const intents = [
    { id: "cover", kind: "move_local", actor: "cai", span: "Me cubro detrás de la reja." },
    shieldStep,
  ] satisfies TurnPlanIntent[];
  const { runId, turn, inputs } = plan(store, 1, intents);
  const planned = await planTurn({ async generate() {
    return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
  } }, { runId, turn, inputs, sessionId: ctx.sessionId, state: store.project(), events: store.read() });
  const { execution, outcome } = play(store, ctx, 1, planned.intents);
  assert.equal(execution.results[1].status, "applied");
  assert.deepEqual(execution.results[1].eventSeqs, []);
  const index = outcome.beats.findIndex(({ ref }) => ref === "r:step");
  assert.notEqual(index, -1);
  assert.equal(outcome.beats[index].confirmedResult, "Ana se coloca junto a Bea.");
  const gesture = outcome.beats[index + 1];
  assert.equal(gesture.gestureOnly, true);
  assert.deepEqual(gesture.localActions, [
    { actor: "Ana", declaration: "levanto el escudo" },
  ]);
  const draft = goodDraft(outcome);
  draft.segments[index + 1].text = "Alza el escudo.";
  assert.deepEqual(checkNarration(outcome, draft), []);
  const narration = await narrateSceneOutcome({ ...narratorReturning(draft).model, proseGate: { async generate() {
    return { text: '{"scores":{"stubs":2,"rollCall":2,"repetition":2,"localVoice":2,"failForward":2,"grounding":2,"droppedAction":2,"flat":2},"reasons":{}}' };
  } } }, outcome, []);
  assert.equal(narration.fallback, false);
  assert.match(narration.text, /Ana se coloca junto a Bea\. Alza el escudo\./u);
});

test("narration cannot leave a declared gesture segment empty", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [shieldStep]);
  const draft = goodDraft(outcome);
  const gestureIndex = outcome.beats.findIndex(({ gestureOnly }) => gestureOnly);
  assert.notEqual(gestureIndex, -1);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[gestureIndex].text = "";
  assert.match(checkNarration(outcome, draft).join(" "), /Formato inválido/u);
});

test("narration cannot quote a same-zone ally step and then deny it", (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [shieldStep]);
  const draft = goodDraft(outcome);
  const index = outcome.beats.findIndex(({ ref }) => ref === "r:step");
  assert.notEqual(index, -1);
  assert.deepEqual(checkNarration(outcome, draft), []);
  draft.segments[index].text = "Ana se coloca junto a Bea. En realidad, no alcanza a colocarse a su lado.";
  assert.deepEqual(checkNarration(outcome, draft), ["r:step: falta el resultado confirmado: Ana se coloca junto a Bea."]);
});

test("Terra gets same-moment positioning together even across a sealed reply", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "cover", kind: "move_local", actor: "ana", span: "Me cubro detrás de la reja." },
    { ...firstTurn[1], id: "answer", questionOutcome: { status: "answered" } },
    { id: "shield", kind: "move_local", actor: "bea", span: "Levanto mi escudo." },
  ]);
  let payload: { beats: { localActions?: unknown; replyId?: string }[] } | undefined;
  const model: DmModel = { async generate(_system, [message]) {
    if (message.role === "user") payload = JSON.parse(message.text);
    throw new Error("Only capture Terra input");
  }, proseGate: { async generate() { assert.fail("No draft"); } } };
  await narrateSceneOutcome(model, outcome, []);
  assert.deepEqual(payload?.beats[0]?.localActions, [
    { actor: "Ana", declaration: "Me cubro detrás de la reja." },
    { actor: "Bea", declaration: "Levanto mi escudo." },
  ]);
  assert.ok(payload?.beats[1]?.replyId);
});

test("the planner repairs a clarification that prefixes its question with engine reasoning", async (t) => {
  const { store, ctx } = setup(t);
  const question = "¿Quieren despejar el desagüe primero o buscar otro paso?";
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [], clarification: {
        seat: "ana", question: calls === 1 ? `Destrabar el desagüe no figura como requisito de ninguna salida. ${question}` : question,
        options: [
          { label: "Despejar el desagüe", intent: { id: "o1", kind: "interact", actor: "ana", span: "Despejar el desagüe", featureId: "lantern", transitionId: "light" } },
          { label: "Buscar otro paso", intent: { id: "o2", kind: "travel", actor: "ana", span: "Buscar otro paso", routeId: "walk" } },
        ],
      } } }] };
    },
  };
  const events = store.read();
  const state = replay(events);
  const planned = await planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [{ seat: "ana", text: "Nos ocupamos del desagüe y salimos" }] });
  const execution = executeTurnPlan(planned, store, ctx);
  const { model: narrator } = narratorReturning(new Error("provider down"));
  const { text, clarification } = await narrateTurnOutcome(narrator, { events, state, sessionId: ctx.sessionId, execution });
  assert.equal(text, "");
  assert.equal(clarification, `Ana, ${question} 1) Despejar el desagüe 2) Buscar otro paso`);
  assert.equal(calls, 2);
});

test("a stakes check narrates its outcome and committed effects while the roll feed carries the numbers", (t) => {
  const { store, ctx } = setup(t, checkKit());
  const first = play(store, ctx, 1, [
    { id: "f1", kind: "check", actor: "ana", span: "Fuerzo el farol", checkId: "forzar" },
    { id: "m1", kind: "check", actor: "bea", span: "Reviso la puerta", checkId: "mirar" },
  ]).outcome.beats.map(({ fact }) => fact);
  assert.equal(first[0], "Ana no consigue forzar el farol oxidado.");
  assert.ok(first.includes("El agua sube por la reja."), first.join("\n"));
  assert.ok(first.includes("El agua desborda el patio."), first.join("\n"));
  assert.ok(!first.some((fact) => fact.includes("Inspiración")), first.join("\n"));
  assert.ok(first.includes("Bea se guarda una pista."), first.join("\n"));
  assert.ok(!first.some((fact) => fact.includes("Una carta sellada")), "a clue only some seats found stays off the shared narration");

  const second = play(store, ctx, 2, [
    { id: "t2", kind: "check", actor: "ana", span: "Gasto mi Inspiración y trepo", checkId: "trepar", inspiration: true },
  ]).outcome.beats;
  assert.equal(second[0].fact, "Ana consigue trepar hasta el farol.");

  const events = store.read();
  const rolls = tableRollResults(events, 0, ctx.sessionId, d20Canon(replay(events, d20Ruleset), events, ctx.sessionId)).map(({ text }) => text);
  assert.equal(rolls.length, 3, rolls.join("\n"));
  assert.match(rolls[0], /^Ana · Prueba de PER: 1d20: \d+.* = \d+ vs CD 40 → fallo · gana Inspiración$/);
  assert.match(rolls[1], /^Bea · Prueba de PER: 1d20: \d+.* = \d+ vs CD 1 → éxito$/);
  assert.match(rolls[2], /^Ana · Prueba de PER: 2d20: \d+, \d+ \(ventaja; queda \d+\).* = \d+ vs CD 1 → éxito · Ventaja por Inspiración$/);
});

test("committed payoff: a repeatable check tells its Feature result, not just the attempt", async (t) => {
  const { store, ctx } = setup(t, checkKit());
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "t1", kind: "check", actor: "ana", span: "Trepar hasta el farol", checkId: "trepar" },
  ]);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  assert.equal(state.sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");

  const draft = goodDraft(outcome);
  const [roll, payoff] = outcome.beats;
  assert.deepEqual(roll.numbers, []);
  assert.equal(payoff.featureResult?.actor, "Ana");
  draft.segments[0].text = "Ana alcanza el farol.";
  draft.segments[1].text = "Ana prende el farol.";
  const natural = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(natural.fallback, false);
  assert.match(natural.text, /Ana alcanza el farol\. Ana prende el farol\./);
  assert.doesNotMatch(natural.text, /logra completar la maniobra/i);

  const { model } = narratorReturning(new Error("provider down"));
  const narration = await narrateTurnOutcome(model, { events, state, sessionId: ctx.sessionId, execution });
  assert.match(narration.text, /Ana consigue encender el farol/);
  assert.doesNotMatch(narration.text, /logra completar la maniobra/i);
});

test("committed payoff: the natural 20 tells both Feature transitions, including disarming the tile", async (t) => {
  const campaign = checkKit();
  const yard = campaign.kit.topologies[0].scenes[0];
  yard.features.push({
    id: "baldosa", name: "Baldosa del Umbral", initialState: "oculta", states: ["oculta", "encontrada", "desactivada"],
    transitions: [
      { id: "encontrar", from: "oculta", to: "encontrada", action: "Ubicar el pasador bajo la baldosa" },
      { id: "desactivar", from: "encontrada", to: "desactivada", action: "Calzar el pasador para dejar muda la campana" },
    ],
  });
  yard.checks!.push({
    ...yard.checks![2], id: "buscar_baldosa", target: { type: "feature", featureId: "baldosa" },
    reason: "Revisar el umbral", success: [{ type: "feature", featureId: "baldosa", transitionId: "encontrar" }],
    natural20: [{ type: "feature", featureId: "baldosa", transitionId: "desactivar" }],
  });
  const { store, ctx } = setup(t, campaign);
  const turn = plan(store, 1, [{ id: "b1", kind: "check", actor: "ana", span: "Reviso el umbral", checkId: "buscar_baldosa" }]);
  const first = executeTurnPlan(turn, store, ctx, { manualRolls: true });
  assert.ok(first.pendingRoll);
  const execution = executeTurnPlan(turn, store, ctx, {
    manualRolls: true, existingResults: first.results,
    resumedRoll: { rollId: first.pendingRoll.rollId, answer: { faces: [20] } },
  });
  const events = store.read();
  const state = replay(events, d20Ruleset);
  assert.equal(state.sceneWorld?.scenes.get("yard")?.features.get("baldosa")?.state, "desactivada");
  const outcome = buildSceneOutcome({ events, state, sessionId: ctx.sessionId, execution, delivered: [] });
  const draft = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, draft), []);
  const disarm = draft.segments.find(({ text }) => /Calzar el pasador para dejar muda la campana/i.test(text ?? ""));
  assert.ok(disarm);
  disarm.text = "Ana solo intenta calzar el pasador para dejar muda la campana; la baldosa sigue activa.";
  assert.match(checkNarration(outcome, draft).join(), /falta el resultado confirmado/);
  const { model } = narratorReturning(new Error("provider down"));
  const narration = await narrateTurnOutcome(model, { events, state, sessionId: ctx.sessionId, execution });
  assert.match(narration.text, /Ubicar el pasador bajo la baldosa.*Calzar el pasador para dejar muda la campana/i);
});

test("committed payoff: a Director clock fill tells its complication once, on the filling turn", async (t) => {
  const campaign = checkKit();
  const yard = campaign.kit.topologies[0].scenes[0];
  yard.pressureAfterTurns = 1;
  yard.pressureMoves = [
    { id: "ronda", kind: "advance_clock", clockId: "crecida", cue: "El oleaje golpea la reja" },
    { id: "luz", kind: "advance_clock", clockId: "crecida", cue: "El farol tiembla" },
  ];
  const { store, ctx } = setup(t, campaign);
  const narrate = async (turn: number) => {
    const director = store.record({
      type: "complete_exploration_turn", sceneId: "yard", turn, seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [],
    }, ctx);
    const events = store.read();
    const state = replay(events, d20Ruleset);
    const execution = { plan: plan(store, turn, []), results: [], committedSeqs: [], directorSeqs: [director.seq] };
    const { model } = narratorReturning(new Error("provider down"));
    const { text } = await narrateTurnOutcome(model, { events, state, sessionId: ctx.sessionId, execution });
    return { text, filledOnTurn: state.sceneWorld?.scenes.get("yard")?.clocks.get("crecida")?.filledBy?.seq === director.seq };
  };
  const before = await narrate(1);
  const filled = await narrate(2);
  const after = await narrate(3);
  assert.deepEqual([before.filledOnTurn, filled.filledOnTurn, after.filledOnTurn], [false, true, false]);
  assert.doesNotMatch(before.text, /El agua desborda el patio/);
  assert.equal(filled.text.match(/El agua desborda el patio/g)?.length, 1, filled.text);
  assert.doesNotMatch(after.text, /El agua desborda el patio/);
});

test("the Vault clock's committed cue uses the unmet Queen's role without allowing her name", async (t) => {
  const campaign = loadDemoKitCampaign();
  const sceneId = "boveda_de_raices";
  campaign.kit.topologies[0].entrySceneId = sceneId;
  const { store, ctx } = setup(t, campaign);
  let turn = 0;
  let fillSeq: number | undefined;
  while (!fillSeq && turn < 12) {
    const event = store.record({
      type: "complete_exploration_turn", sceneId, turn: ++turn, seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [],
    }, ctx);
    const scene = replay(store.read(), d20Ruleset).sceneWorld?.scenes.get(sceneId);
    if (scene?.clocks.get("la_reina_se_entera")?.filledBy?.seq === event.seq) fillSeq = event.seq;
  }
  assert.ok(fillSeq, "the Vault Director fills the alert clock");
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const complication = state.sceneWorld?.scenes.get(sceneId)?.consequences[0];
  assert.equal(complication?.id, "reina_en_el_umbral");
  assert.equal(complication.triggeredBy.seq, fillSeq);
  const execution = { plan: plan(store, turn, []), results: [], committedSeqs: [], directorSeqs: [fillSeq] };
  const params = { events, state, sessionId: ctx.sessionId, execution, delivered: [] };
  const outcome = buildSceneOutcome(params);
  const withheld = withheldNames(state, ctx.sessionId);
  assert.ok(withheld.includes("Reina Druida"));
  const draft = goodDraft(outcome);
  const visibleCue = complication.cue.replace("Reina Druida", "soberana del calabozo del sur");
  const cue = draft.segments.find(({ text }) => text === visibleCue);
  assert.ok(cue);
  assert.deepEqual(checkNarration(outcome, draft), []);
  const { model, seen } = narratorReturning(draft);
  const narration = await narrateTurnOutcome(model, params);
  assert.equal(narration.fallback, false, JSON.stringify(seen[1]?.messages.at(-1)));
  assert.equal(seen.length, 1);
  assert.ok(narration.text.includes(visibleCue));

  cue.text += " La Reina Druida aparece frente a ustedes.";
  assert.match(checkNarration(outcome, draft, withheld).join(), /no conoce: Reina Druida/);
  cue.text = visibleCue;
  draft.invitation = "¿Hablan con la Reina Druida?";
  assert.match(checkNarration(outcome, draft, withheld).join(), /no conoce: Reina Druida/);
});

for (const pinned of [false, true]) test(`the ${pinned ? "previously pinned" : "current"} flooded Portal cue does not name the tracker when a hero is also named Tomás`, (t) => {
  const campaign = loadDemoKitCampaign();
  const flooded = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  const sceneId = "camara_del_portal";
  flooded.entrySceneId = sceneId;
  if (pinned) {
    const portal = flooded.scenes.find(({ id }) => id === sceneId)!;
    portal.pressureMoves!.find(({ id }) => id === "temblor_pilar")!.cue =
      "El pilar caído donde se afirma Tomás cruje bajo el tirón de la brecha.";
    portal.sensoryFrame = "Tomás observa desde un pilar caído.";
  }
  const { store, ctx } = setup(t, campaign, flooded);
  store.record({ type: "set_sheet", playerId: "ana", sheet: sheet("ana", "Tomás") }, ctx);
  for (let turn = 1; turn <= 12; turn++) {
    const event = store.record({ type: "complete_exploration_turn", sceneId, turn,
      seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [] }, ctx);
    const events = store.read();
    const state = replay(events, d20Ruleset);
    if (!state.sceneWorld?.scenes.get(sceneId)?.pressureCues.some(({ moveId, triggeredBy }) =>
      moveId === "temblor_pilar" && triggeredBy.seq === event.seq)) continue;
    const execution = { plan: plan(store, turn, []), results: [], committedSeqs: [], directorSeqs: [event.seq] };
    const outcome = buildSceneOutcome({ events, state, sessionId: ctx.sessionId, execution, delivered: [] });
    const text = renderSceneOutcome(outcome);
    assert.match(text, /El pilar caído donde se afirma el rastreador cruje/iu);
    assert.doesNotMatch(text, /Tomás/iu);
    if (pinned) {
      assert.match(playerScene(state, ctx.sessionId, "ana")!.frame!, /^El rastreador observa/iu);
      const draft = goodDraft(outcome);
      const cue = outcome.beats.find(({ fact }) => /El pilar caído/iu.test(fact));
      assert.ok(cue);
      draft.segments[outcome.beats.indexOf(cue)].text = cue.fact.replace("el rastreador", "Tomás");
      assert.match(checkNarration(outcome, draft, withheldNames(state, ctx.sessionId)).join(), /no conoce: Tomás/iu);
    }
    return;
  }
  assert.fail("the Director never triggered the pillar pressure cue");
});

test("committed payoff: a check's clue fact is narrated that turn to the seats who learned it only", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-payoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prompts: string[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) {
        prompts.push(JSON.stringify(messages));
        throw new Error("narrator offline");
      }
      const first = messages[0];
      const { inputs }: { inputs: { text: string }[] } = JSON.parse(first.role === "user" ? first.text : "{}");
      return { calls: [{
        id: "plan", name: "submit_turn_plan",
        args: { intents: inputs.some(({ text }) => text === "Reviso la puerta")
          ? [{ id: "m1", kind: "check", actor: "hero_1", span: "Reviso la puerta", checkId: "mirar" }] : [] },
      }] };
    },
  };
  const audit: Record<string, unknown>[] = [];
  const game = new MultiplayerGame(model, "payoff", join(dir, "game.sqlite"), (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: checkKit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Reviso la puerta");
  game.submit(bea.token, 1, "Espero");
  for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const finder = game.playerState(0, 0, 0, ana.token);
  const other = game.playerState(0, 0, 0, bea.token);
  assert.equal(finder.turn, 2);
  const fact = "Una carta sellada explica cómo contener la crecida";
  assert.ok(finder.panels.scene?.clues.includes(fact));
  assert.ok(!other.panels.scene?.clues.includes(fact));
  assert.ok(finder.narration.some(({ turn, kind, text }) => turn === 1 && kind === "dm" && text.includes(fact)));
  assert.ok(!other.narration.some(({ text }) => text.includes(fact)));
  assert.doesNotMatch(JSON.stringify(audit), /Una carta sellada/);
  assert.equal(other.cursor, finder.cursor, "private narration does not desynchronize polling cursors");

  await game.close();
  prompts.length = 0;
  const resumed = new MultiplayerGame(model, "payoff", join(dir, "game.sqlite"), () => {});
  t.after(() => resumed.close());
  resumed.resume();
  resumed.submit(ana.token, 2, "Busco una salida para cruzar.");
  resumed.submit(bea.token, 2, "Me quedo a vigilar.");
  for (let i = 0; i < 200 && resumed.playerState(0, 0, 0, ana.token).turn < 3; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(resumed.playerState(0, 0, 0, ana.token).turn, 3);
  const messages: Message[] = JSON.parse(prompts[0]);
  const message = messages[1];
  assert.ok(message.role === "user");
  const context = JSON.parse(message.text);
  assert.match(JSON.stringify(context.currentSceneMessages), /El agua golpea la reja oxidada/);
  assert.deepEqual(context.currentSceneMessages.filter(({ speaker }: { speaker: string }) => speaker === "Ana"), [
    { speaker: "Ana", text: "Reviso la puerta" }, { speaker: "Ana", text: "Busco una salida para cruzar." },
  ]);
  assert.match(JSON.stringify(context.currentSceneRolls), /Ana · Prueba de PER: .*vs CD 1/);
  assert.doesNotMatch(prompts[0], /Una carta sellada|La reina duerme bajo el dique|Reina Ceniza/);
});

test("hosted runtime 2 narrates a seat's clarification and the other seats' actions after a manual roll", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mixed-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const question = "¿A quién le preguntás por el paso?";
  const model: DmModel = {
    async generate(_system, _messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      return { calls: [{
        id: "plan", name: "submit_turn_plan", args: {
          clarification: {
            seat: "hero_1", question,
            options: [
              { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "hero_1", span: "Al Sereno", npcId: "guard", dialogueKind: "agenda" } },
              { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "hero_1", span: "A Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
            ],
          },
          intents: [
            { id: "open", kind: "check", actor: "hero_2", span: "Reviso la puerta", checkId: "mirar" },
            { id: "talk", kind: "talk", actor: "hero_3", span: "Le pregunto al Sereno qué hace acá", npcId: "guard", dialogueKind: "agenda" },
          ],
        },
      }] };
    },
  };
  const path = join(dir, "game.sqlite");
  const game = new MultiplayerGame(model, "mixed", path, () => {}, {
    size: 3, timeoutMs: 30_000, manualRolls: true, runtime: 2, seed: 7, kitCampaign: checkKit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  const cai = game.join("Caio", "asesino", "masculino");
  game.submit(ana.token, 1, "Le pregunto por el paso");
  game.submit(bea.token, 1, "Reviso la puerta");
  game.submit(cai.token, 1, "Le pregunto al Sereno qué hace acá");
  const beaState = () => game.playerState(0, 0, 0, bea.token);
  for (let i = 0; i < 200 && beaState().pendingRolls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(beaState().pendingRolls.length, 1);
  const [{ rollId }] = beaState().pendingRolls;
  game.message(bea.token, { kind: "roll", turn: 1, inputId: "roll", rollId, answer: "10" });
  for (let i = 0; i < 200 && beaState().turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(beaState().turn, 2);
  const narration = beaState().narration.filter(({ turn, kind }) => turn === 1 && kind === "dm").map(({ text }) => text).join("\n");
  assert.match(narration, /carta sellada/i);
  assert.match(narration, /prefiero guardarme eso/i);
  assert.doesNotMatch(narration, /¿A quién le preguntás por el paso\?/u);
  const tableNotes = beaState().narration.filter(({ turn, kind }) => turn === 1 && kind === "table").map(({ text }) => text).join("\n");
  assert.ok(tableNotes.includes(`Ana, ${question}`), tableNotes);
  assert.equal(tableNotes.split(question).length, 2, tableNotes);
});

test("hosted runtime 2 narrates a committed handoff once when a later manual roll expires", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-handoff-timeout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const campaign = checkKit();
  campaign.kit.clues[0].prop = { name: "la llave de hierro", holderNpcId: "herbalist", releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const model: DmModel = {
    async generate(_system, _messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [
        { id: "hand", kind: "handoff", actor: "hero_1", span: "Ilse, pasame la llave", clueId: "latch", fromId: "herbalist", targetId: "hero_1" },
        { id: "roll", kind: "check", actor: "hero_2", span: "Reviso la puerta", checkId: "mirar" },
      ] } }] };
    },
  };
  const path = join(dir, "game.sqlite");
  const game = new MultiplayerGame(model, "handoff_timeout", path, () => {}, {
    size: 2, timeoutMs: 300, manualRolls: true, runtime: 2, seed: 7, kitCampaign: campaign,
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Ilse, pasame la llave");
  game.submit(bea.token, 1, "Reviso la puerta");
  const view = () => game.playerState(0, 0, 0, bea.token);
  for (let i = 0; i < 200 && view().turn < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const state = view();
  assert.equal(state.turn, 2);
  assert.equal(state.pendingRolls.length, 0);
  assert.ok(state.narration.some(({ text }) => /tiempo para responder la tirada pendiente/i.test(text)));
  const canon = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  try {
    const [handoff] = canon.read().filter(({ type }) => type === "clue_handed_off");
    assert.equal(handoff?.type, "clue_handed_off");
    assert.equal(handoff.payload.toId, ana.playerId);
  } finally {
    canon.close();
  }
  const narration = state.narration.filter(({ turn, kind }) => turn === 1 && kind === "dm");
  assert.equal(narration.filter(({ text }) => text.includes("Herbolaria le entrega la llave de hierro a Ana.")).length, 1);
  assert.ok(narration.every(({ text }) => !text.includes("Una carta sellada explica cómo contener la crecida")));
});

test("a numbered clarification reply uses that player's previous options after a hosted restart, once", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-clarification-reply-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const originalText = "Le pregunto cómo abrir la reja";
  const question = "¿A quién le preguntás?";
  const readings = ["A Ilse", "Al Sereno"];
  const options = [
    { label: readings[0], intent: { id: "o1", kind: "talk" as const, actor: "hero_1", span: originalText, npcId: "herbalist", dialogueKind: "answer" as const, clueId: "latch" } },
    { label: readings[1], intent: { id: "o2", kind: "talk" as const, actor: "hero_1", span: originalText, npcId: "guard", dialogueKind: "agenda" as const } },
  ];
  type Input = { seat: string; text: string; clarification?: Record<string, unknown> };
  const contexts: Input[][] = [];
  const debts: (BeatContext["owedReplies"])[] = [];
  const model: DmModel = {
    async generate(_system, messages, tools): Promise<Reply> {
      if (!tools.some(({ name }) => name === "submit_turn_plan")) throw new Error("narrator offline");
      const payload = JSON.parse((messages[0] as { text: string }).text);
      const inputs = payload.inputs as Input[];
      contexts.push(inputs);
      debts.push(payload.owedReplies);
      const plan = contexts.length === 1
        ? { intents: [], clarification: { seat: "hero_1", question, options } }
        : { intents: inputs.flatMap(({ seat, clarification }) => clarification?.selectedReading === "A Ilse" ? [
          { id: "ask", kind: "talk", actor: seat, span: originalText, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
        ] : []) };
      const dispositions = inputs.flatMap(({ seat, text, clarification }, input) =>
        !clarification?.selectedReading && contexts.length > 1
          ? [{ input, span: text, status: "acknowledged", reason: seat === "hero_1" ? "Ana, te escucho." : "Bea, te escucho." }]
          : []);
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { ...plan, dispositions } }] };
    },
  };
  let game = new MultiplayerGame(model, "reply", path, () => {}, {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(() => game.close());
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  const untilTurn = async (turn: number) => {
    for (let i = 0; i < 200 && game.state(0, 0, 0, null).turn < turn; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(game.state(0, 0, 0, null).turn, turn);
  };
  game.submit(ana.token, 1, originalText);
  game.message(bea.token, { kind: "ready", turn: 1, inputId: "pass-1" });
  await untilTurn(2);
  const clarification = game.playerState(0, 0, 0, ana.token).narration.filter(({ text }) => text.includes(question));
  assert.deepEqual(clarification.map(({ kind, text }) => ({ kind, text })), [
    { kind: "table", text: `Ana, ${question} 1) A herbolaria 2) Al centinela` },
  ]);
  await game.close();
  game = new MultiplayerGame(model, "reply", path, () => {});
  game.resume();
  game.submit(ana.token, 2, "1");
  game.submit(bea.token, 2, "1");
  await untilTurn(3);
  assert.deepEqual(contexts[1], [
    { id: "m2", seat: "hero_1", text: "1", clarification: { question, readings, originalText, plannedSpans: [], selectedReading: "A Ilse",
      selectedIntent: options[0].intent, options: options.map((option, i) => ({ ...option, displayedLabel: ["A herbolaria", "Al centinela"][i] })) } },
    { id: "m3", seat: "hero_2", text: "1" },
  ]);
  const narration = game.playerState(0, 0, 0, ana.token).narration;
  assert.ok(narration.some(({ turn, text }) => turn === 2 && text.includes("Bajo el musgo hay un pestillo")));
  game.submit(ana.token, 3, "1");
  game.message(bea.token, { kind: "ready", turn: 3, inputId: "pass-3" });
  await untilTurn(4);
  assert.deepEqual(contexts[2], [{ id: "m4", seat: "hero_1", text: "1" }]);
  assert.deepEqual(debts[1]?.map(({ span }) => span), [originalText]);
  assert.equal(debts[2], undefined, "the published answer pays the original, not just the selection");
});

type BeatContext = {
  inputs: { id: string; seat: string; text: string; carriedOver?: boolean; clarification?: { originalText: string; selectedReading?: string } }[];
  owedReplies?: { id: string; span: string; heard?: string[] }[];
  mustAdvance: boolean;
};

const chimeText = "Desde la calle llegan martillazos de obreros.";

function hostedBeats(t: TestContext, brain: (context: BeatContext) => object | Promise<object>, size: number,
  timeoutMs = 30_000, beforeNarrating?: () => Promise<void>, campaign = kit(), contextSystem?: DmContextSystemOption) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-beats-"));
  const path = join(dir, "game.sqlite");
  const sessionId = "beats";
  const seen: BeatContext[] = [];
  const outcomes: SceneOutcome[] = [];
  const chimes: { lastNarration?: string; tableTalk: { speaker: string; text: string }[]; freeCues: string[] }[] = [];
  const model: DmModel = {
    async generate(system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (system === chimeInInstructions) {
        chimes.push(payload);
        return { text: JSON.stringify({ text: chimeText }) };
      }
      if (!tools.some(({ name }) => name === "submit_turn_plan")) {
        outcomes.push(payload);
        await beforeNarrating?.();
        return { text: JSON.stringify(goodDraft(payload)) };
      }
      seen.push(payload);
      const args = await brain(payload) as TurnPlanDraft;
      if (Array.isArray(args.intents) && args.decision !== "wait" && !args.dispositions) {
        args.dispositions = (payload as BeatContext).inputs.flatMap(({ id, text, seat, clarification }, input) =>
          (id === undefined || args.consumedInputIds === undefined || args.consumedInputIds.includes(id))
            && seat !== args.clarification?.seat
            && !args.intents.some(({ actor, span }) => actor === seat && (text.includes(span) || clarification))
            ? [{ input, span: text, status: "acknowledged" as const, reason: "Entendido; lo tengo en cuenta." }]
            : []);
      }
      return { calls: [{ id: "beat", name: "submit_turn_plan", args }] };
    },
  };
  let game = new MultiplayerGame(model, sessionId, path, () => {}, {
    size, timeoutMs, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  }, { contextSystem });
  const state = () => game.state(0, 0, 0, null);
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    seen, outcomes, chimes, state, path, sessionId,
    activity: (token: string, activity: "typing" | "talking" | "idle") => game.activity(token, activity),
    listening: (token: string, listening: "playing" | "heard" | "off") => game.listening(token, listening),
    join: (name: string) => game.join(name, "guerrero").token,
    action: (token: string, inputId: string, text: string, turn = state().turn) => game.message(token, { kind: "action", turn, inputId, text }),
    ready: (token: string, inputId: string) => game.message(token, { kind: "ready", turn: state().turn, inputId }),
    submit: (token: string, text: string, commandId: string) => game.submit(token, state().turn, text, commandId),
    player: (token: string) => game.playerState(0, 0, 0, token),
    retry: (token: string) => game.retry(token, state().turn),
    until: async (reached: (current: ReturnType<typeof state>) => boolean) => {
      for (let i = 0; i < 200 && !reached(state()); i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(reached(state()), `Stopped on turn ${state().turn} (${state().phase})`);
    },
    restart: async () => {
      await game.close();
      game = new MultiplayerGame(model, sessionId, path, () => {}, undefined, { contextSystem });
      game.resume();
    },
  };
}

async function playNumberedQuestion(t: TestContext, gated: boolean) {
  const original = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const campaign = kit();
  if (gated) {
    const discovery = campaign.kit.clues[0].discoveries[0];
    assert.equal(discovery.method, "ask");
    discovery.gate = { featureId: "lantern", state: "lit", refusal: "Primero prendan el farol." };
  }
  const selected = {
    id: "ask", kind: "talk", actor: "hero_1", span: original, npcId: "herbalist",
    dialogueKind: gated ? "refusal_gated" : "answer", clueId: "latch",
  };
  const table = hostedBeats(t, ({ inputs, owedReplies }) => {
    const [{ text }] = inputs;
    if (text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent: selected }, { label: "Al Sereno",
        intent: { id: "other", kind: "talk", actor: "hero_1", span: original, npcId: "guard", dialogueKind: "agenda" } }],
    } };
    if (text === "1") return { intents: [gated ? selected : { ...selected,
      questionOutcome: { status: "partially_answered", unresolved: "La reja no indica quién hizo el pestillo." } }] };
    if (!gated && text === "Retomemos la pregunta.") return { intents: [], replyAnswers: owedReplies?.filter(({ span }) => span === original)
      .map(({ id, span }) => ({ id, span, answer: "El pestillo bajo el musgo abre la reja; no sabemos quién lo hizo." })) };
    return { intents: [] };
  }, 1, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const play = async (text: string, turn: number) => {
    table.submit(ana, text, `msg-${turn}`);
    await table.until((state) => state.turn === turn + 1);
  };
  await play(original, 1);
  await play("1", 2);
  const narration = table.state().narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(narration, gated ? /Primero prendan el farol/ : /La reja no indica quién hizo el pestillo/);
  return { table, original, play };
}

test("a gated refusal after a numbered clarification leaves the original question owed", async (t) => {
  const { table, original, play } = await playNumberedQuestion(t, true);
  await play("Sigo escuchando.", 3);
  assert.deepEqual(table.seen[2].owedReplies?.map(({ span }) => span), [original]);
});

test("a partial answer to a numbered clarification does not create a debt for the number", async (t) => {
  const { table, original, play } = await playNumberedQuestion(t, false);
  await play("Retomemos la pregunta.", 3);
  await play("Sigo escuchando.", 4);
  assert.deepEqual(table.seen[3].owedReplies ?? [], [], "no selector should remain after the original is answered");
  assert.deepEqual(table.seen[2].owedReplies?.map(({ span }) => span), [original]);
});

test("a private rules answer pays the original clarified question", async (t) => {
  const original = "¿Qué tiro?";
  const query = { id: "dice", kind: "query", actor: "hero_1", span: original, question: "¿Qué dado tiro?" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿Qué querés consultar?",
      options: [{ label: "El dado", intent: query }, { label: "La vida",
        intent: { ...query, id: "hp", question: "¿Cuántos puntos de golpe tengo?" } }],
    } };
    return { intents: inputs[0].text === "1" ? [query] : [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  for (const [i, line] of [original, "1", "Gracias."].entries()) {
    table.submit(ana, line, `ana-${i}`);
    table.ready(bea, `bea-${i}`);
    await table.until(({ turn }) => turn === i + 2);
  }
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("tirás un d20")));
  assert.ok(!table.player(bea).narration.some(({ text }) => text.includes("tirás un d20")));
  assert.deepEqual(table.seen[1].owedReplies?.map(({ span }) => span), [original]);
  assert.deepEqual(table.seen[2].owedReplies ?? [], []);
});

test("a generic XP hint leaves the original clarified question owed", async (t) => {
  const original = "¿Cuánto me falta para subir?";
  const query = { id: "xp", kind: "query", actor: "hero_1", span: original, question: "¿Cuánta XP me falta para subir de nivel?" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿Qué querés consultar?",
      options: [{ label: "La experiencia", intent: query }, { label: "La vida",
        intent: { ...query, id: "hp", question: "¿Cuántos puntos de vida tengo?" } }],
    } };
    return { intents: inputs[0].text === "1" ? [query] : [] };
  }, 1);
  const ana = table.join("Ana");
  for (const [i, line] of [original, "1", "Entendido."].entries()) {
    table.submit(ana, line, `ana-${i}`);
    await table.until(({ turn }) => turn === i + 2);
  }
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("Los umbrales de nivel son")));
  assert.deepEqual(table.seen[1].owedReplies?.map(({ span }) => span), [original]);
  assert.deepEqual(table.seen[2].owedReplies, table.seen[1].owedReplies);
});

test("a shared NPC reply pays the fully answered clarified clause, not the partial one", async (t) => {
  const original = "¿Cómo se abre la reja?";
  const partial = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const ask = { id: "ask", kind: "talk", actor: "hero_1", span: original, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === original) return { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent: ask }, { label: "Al Sereno",
        intent: { id: "other", kind: "talk", actor: "hero_1", span: original, npcId: "guard", dialogueKind: "agenda" } }],
    } };
    if (inputs[0].text !== "1") return { intents: [] };
    return { intents: [
      { ...ask, questionOutcome: { status: "answered" } },
      { ...ask, id: "part", actor: "hero_2", span: partial,
        questionOutcome: { status: "partially_answered", unresolved: "La reja no indica quién hizo el pestillo." } },
    ] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, original, "ask");
  table.ready(bea, "ready");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "1", "choice");
  table.submit(bea, partial, "partial");
  await table.until(({ turn }) => turn === 3);
  const text = table.player(ana).narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(text, /Bajo el musgo hay un pestillo/);
  assert.match(text, /La reja no indica quién hizo el pestillo/);
  table.submit(ana, "Gracias.", "next");
  table.ready(bea, "ready-next");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[2].owedReplies?.map(({ span }) => span), [partial]);
});

test("a structured partial answer leaves the original clause owed", async (t) => {
  const question = "¿Qué abre el pestillo y quién lo puso?";
  const unresolved = "El pestillo no indica quién lo colocó.";
  const table = hostedBeats(t, ({ inputs }) => ({ intents: inputs[0].text === question ? [{
    id: "ask", kind: "scene_question", actor: "hero_1", span: question,
    questionOutcome: { status: "partially_answered", confirmed: "El pestillo abre la reja.", unresolved },
  }] : [] }), 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  assert.ok(table.state().narration.some(({ text }) => text.includes(unresolved)));
  table.submit(ana, "Sigo escuchando.", "next");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].owedReplies?.map(({ span }) => span), [question]);
});

test("a late message the beat is already planning stays settled when its sender writes again mid-plan", async (t) => {
  const late = "Miro la olla de cerca. ¿Tiene alguna trampa?";
  let narrations = 0;
  let releaseNarration = () => {};
  const narrating = new Promise<void>((done) => { releaseNarration = done; });
  let releasePlan = () => {};
  const planning = new Promise<void>((done) => { releasePlan = done; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (table.seen.length === 2) await planning;
    return {
      intents: [],
      dispositions: inputs.flatMap(({ text }, input) => text.split(/(?<=[.?]) /u).map((span) => ({
        input, span, status: "acknowledged", reason: "Entendido.",
      }))),
    };
  }, 1, 300, async () => { if (++narrations === 1) await narrating; });
  const ana = table.join("Ana");
  const reached = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  table.submit(ana, "Entro al patio.", "first");
  await reached(() => narrations === 1);
  table.action(ana, "late", late);
  releaseNarration();
  await table.until(({ turn }) => turn === 2);
  await reached(() => table.seen.length === 2);
  table.action(ana, "mid-plan", "Atento a cualquier ruido.");
  releasePlan();
  assert.ok(table.seen[1].inputs.some(({ text }) => text === late), JSON.stringify({ seen: table.seen.map(({ inputs }) => inputs), narration: table.state().narration.map(({ turn, text }) => [turn, text]) }));
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "Sigo.", "third");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen.at(-1)?.owedReplies ?? [], [], "the beat that planned the late message already answered it");
});

test("an owed partial answer is not paid by retelling what the table already heard", async (t) => {
  const question = "¿Alguien más huele ese guiso o soy yo?";
  const confirmed = "Sobre las brasas hay una olla tapada.";
  const unresolved = "Por ahora, Ana es la única que comentó el olor.";
  const table = hostedBeats(t, ({ inputs, owedReplies }) => inputs[0].text === question
    ? { intents: [{ id: "ask", kind: "scene_question", actor: "hero_1", span: question,
      questionOutcome: { status: "partially_answered", confirmed, unresolved } }] }
    : { intents: [], replyAnswers: owedReplies?.map(({ id, span }) => ({ id, span, answer: unresolved })) }, 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo oliendo.", "next");
  await table.until(({ turn }) => turn === 3);
  const told = table.state().narration.filter(({ text }) => text.includes(unresolved));
  assert.deepEqual(told.map(({ turn }) => turn), [1], "the table already heard that the smell question is only half answered");
  assert.deepEqual(table.seen[1].owedReplies?.map(({ span, heard }) => ({ span, heard })),
    [{ span: question, heard: [confirmed, unresolved] }]);
});

test("an owed partial NPC answer remembers the clue the NPC already said", async (t) => {
  const question = "¿Cómo se abre la reja y quién hizo el pestillo?";
  const unresolved = "La reja no indica quién hizo el pestillo.";
  const table = hostedBeats(t, ({ inputs }) => ({ intents: inputs[0].text === question ? [{
    id: "ask", kind: "talk", actor: "hero_1", span: question, npcId: "herbalist", dialogueKind: "answer", clueId: "latch",
    questionOutcome: { status: "partially_answered", unresolved },
  }] : [] }), 1);
  const ana = table.join("Ana");
  table.submit(ana, question, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo escuchando.", "next");
  await table.until(({ turn }) => turn === 3);
  const [owed] = table.seen[1].owedReplies ?? [];
  assert.equal(owed?.span, question);
  assert.ok(owed.heard?.some((line) => /pestillo/u.test(line) && line !== unresolved), JSON.stringify(owed.heard));
  assert.ok(owed.heard?.includes(unresolved));
});

test("an owed reply the NPC answered by pointing back to an earlier line is not paid by retelling it", async (t) => {
  const line = "Vi una costra amarilla en el piso. Cuando volví con una lámpara, ya no estaba.";
  const unresolved = "No sé si la costra tiene que ver con los rastros.";
  const campaign = kit();
  campaign.kit.npcs[0].answers = [{ id: "crust", topic: "costra", line }];
  const ask = (id: string, actor: string, span: string, questionOutcome: object) =>
    ({ id, kind: "talk", actor, span, npcId: "guard", dialogueKind: "known", answerId: "crust", questionOutcome });
  const table = hostedBeats(t, ({ inputs, owedReplies }) => inputs.some(({ text }) => text.startsWith("¿Viste"))
    ? { intents: [ask("first", "hero_1", inputs[0].text, { status: "answered" }),
      ask("second", "hero_2", inputs[1].text, { status: "partially_answered", unresolved })] }
    : { intents: [], replyAnswers: owedReplies?.map(({ id, span }) => ({ id, span, answer: line })) }, 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "¿Viste algo en el piso?", "first");
  table.submit(bea, "¿Viste algo raro?", "second");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo.", "next-ana");
  table.submit(bea, "Sigo.", "next-bea");
  await table.until(({ turn }) => turn === 3);
  const [owed] = table.seen[1].owedReplies ?? [];
  assert.equal(owed?.span, "¿Viste algo raro?");
  assert.ok(owed.heard?.includes(line), JSON.stringify(owed.heard));
  const told = table.state().narration.filter(({ text }) => text.includes("ya no estaba"));
  assert.deepEqual(told.map(({ turn }) => turn), [1], "the table heard the crust once, on the turn the NPC said it");
});

test("a quoted public answer pays its debt without publishing a quoted private fact", async (t) => {
  const publicQuestion = "¿Qué dice el cartel?";
  const privateQuestion = "¿Qué explica la carta?";
  const secret = "Una carta sellada explica cómo contener la crecida";
  const table = hostedBeats(t, ({ inputs, owedReplies }) => ({
    intents: [],
    dispositions: (owedReplies ? [inputs[0].text] : [publicQuestion, privateQuestion]).map((span) => ({
      input: 0, span, status: owedReplies ? "acknowledged" : "held", reason: "Te escucho.",
    })),
    replyAnswers: owedReplies?.map(({ id, span }) => ({
      id, span, answer: span === publicQuestion ? "El cartel dice «Entrada»." : `«${secret}».`,
    })),
  }), 1);
  const ana = table.join("Ana");
  table.submit(ana, `${publicQuestion} ${privateQuestion}`, "ask");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, "Sigo escuchando.", "answer");
  await table.until(({ turn }) => turn === 3);
  const narration = table.state().narration.map(({ text }) => text).join(" ");
  assert.match(narration, /Ana, el cartel dice Entrada\./);
  assert.ok(!narration.includes(secret));
  table.submit(ana, "Espero.", "next");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[2].owedReplies?.map(({ span }) => span), [privateQuestion]);
});

test("a future-turn message left over from a rewind does not enter the exploration inbox", (t) => {
  const table = hostedBeats(t, () => ({ intents: [] }), 1);
  const ana = table.join("Ana");
  assert.throws(() => table.action(ana, "future", "Salgo del patio", 2), /That turn has not started/);
  assert.deepEqual(table.state().actions, []);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().deadline, null);
});

test("a numbered clarification choice survives a recovered planner turn and restart", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja";
  const question = "¿A quién le preguntás?";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  let attempts = 0;
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].text === originalText) return { intents: [], clarification: {
      seat: "hero_1", question,
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } };
    if (++attempts <= 3) return { intents: "invalid" };
    return { intents: inputs[0].clarification?.selectedReading === "A Ilse" ? [intent] : [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const submit = (text: string, turn: number) => {
    table.submit(ana, text, `ana-${turn}`);
    table.submit(bea, "Espero", `bea-${turn}`);
  };
  submit(originalText, 1);
  await table.until(({ turn }) => turn === 2);
  submit("1", 2);
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[1].inputs[0].clarification?.selectedReading, "A Ilse");
  await table.restart();
  submit("1", 3);
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.seen[4].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 3 && text.includes("Bajo el musgo hay un pestillo")));
  submit("1", 4);
  await table.until(({ turn }) => turn === 5);
  assert.equal(table.seen[5].inputs[0].clarification, undefined);
});

test("hosted runtime 2 commits a safe beat after three rejected plans and audits each reason", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "astarion-plan-exhausted-"));
  const path = join(dir, "game.sqlite");
  const audit: Record<string, unknown>[] = [];
  let calls = 0;
  let narrationCalls = 0;
  const model: DmModel = {
    async generate(_system, _messages, tools) {
      if (!tools.length) {
        narrationCalls++;
        throw new Error("Narrator offline");
      }
      if (calls++ === 0) return { text: "{" };
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern" }],
        consumedInputIds: ["not-submitted"],
      } }] };
    },
  };
  let game = new MultiplayerGame(model, "exhausted", path, (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "mago");
  game.submit(ana.token, 1, "Enciendo el farol");
  game.submit(bea.token, 1, "Miro la puerta");
  const state = () => game.state(0, 0, 0, null);
  for (let i = 0; i < 200 && state().turn === 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state().phase, "waiting");
  assert.equal(state().turn, 2);
  assert.equal(calls, 3);
  assert.equal(narrationCalls, 1);
  assert.ok(state().narration.some(({ turn, kind, text }) => turn === 1 && kind === "dm"
    && /Ana y Bea, no llegué a resolver lo que plantearon\. ¿Me lo cuentan de otra forma\?$/.test(text)));
  const [failure] = audit.filter(({ event }) => event === "turn_error");
  assert.equal(failure?.recovered, true);
  assert.match(String(failure?.error), /TurnPlan válido/);
  assert.equal((failure?.rejections as string[]).length, 3);
  assert.match((failure?.rejections as string[])[2], /consumedInputIds/);
  await game.close();
  game = new MultiplayerGame(model, "exhausted", path, () => {});
  game.resume();
  assert.equal(state().turn, 2);
  assert.equal(calls, 3);
  const store = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  try {
    const events = store.read();
    assert.equal(events.filter(({ type }) => type === "exploration_turn_completed").length, 1);
    assert.equal(events.filter(({ type }) => type === "feature_transitioned").length, 0);
    assert.equal(events.filter(({ type }) => type === "action_rejected").length, 2);
  } finally {
    store.close();
  }
});

async function plannerFailureReply(t: TestContext, held: (messages: Parameters<DmModel["generate"]>[1]) => string) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-plan-held-"));
  const path = join(dir, "game.sqlite");
  const heldInputs: string[] = [];
  const model: DmModel = {
    async generate(system, messages, tools) {
      if (!tools.length && system.includes("no llegaste a resolver")) {
        heldInputs.push((messages[0] as { text: string }).text);
        return { text: held(messages) };
      }
      if (!tools.length) throw new Error("Narrator offline");
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ id: "ask", kind: "talk", actor: "hero_1", span: "una puerta secreta", npcId: "nadie" }],
      } }] };
    },
  };
  const game = new MultiplayerGame(model, "held-voices", path, () => {}, {
    size: 3, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: kit(),
  });
  t.after(async () => {
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ana = game.join("Ana", "guerrero");
  const bea = game.join("Bea", "mago");
  const cata = game.join("Cata", "guerrero");
  game.submit(ana.token, 1, "Me acerco a la reja y le pongo una mano encima. ¿Qué hay adentro del dique?");
  game.submit(bea.token, 1, "Le pregunto al guardia quién abrió el túnel.");
  game.submit(cata.token, 1, "Me agacho y miro si hay huellas frescas hacia la Sala de cadenas.");
  const state = () => game.state(0, 0, 0, null);
  for (let i = 0; i < 200 && state().turn === 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state().turn, 2);
  const text = state().narration.filter(({ turn, kind }) => turn === 1 && kind === "dm").at(-1)?.text ?? "";
  assert.doesNotMatch(text, /Me quedó algo pendiente|puerta secreta|TurnPlan|intent|span|nadie|Sala de cadenas|«/i);
  assert.equal(text.match(/\?/g)?.length, 1);
  assert.match(text, /\?$/);
  return { text, heldInputs };
}

test("a planner failure restates each seat's ask in the DM's words with one question", async (t) => {
  const { text, heldInputs } = await plannerFailureReply(t, () => "```json\n" + JSON.stringify({
    lines: [
      { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
      { seat: "hero_2", text: "Bea, querés que el guardia te diga quién abrió el túnel" },
      { seat: "hero_3", text: "Cata, buscás rastros frescos por donde siguió alguien" },
    ],
    question: "¿Me lo cuentan de otra forma?",
  }) + "\n```");
  assert.equal(heldInputs.length, 1);
  assert.doesNotMatch(heldInputs[0], /Sala de cadenas|puerta secreta|nadie/);
  assert.match(text, /Ana, querés saber qué guarda el dique\. Bea, querés que el guardia te diga quién abrió el túnel\. Cata, buscás rastros frescos por donde siguió alguien\. ¿Me lo cuentan de otra forma\?$/);
});

test("a planner failure keeps every seat when one restatement stays over-long", async (t) => {
  const long = "Bea, querés saber quién abrió el túnel y qué hay abajo, y ofrecés ir primero ante una amenaza mientras Ana cuida la reja desde atrás";
  const { text, heldInputs } = await plannerFailureReply(t, () => JSON.stringify({
    lines: [
      { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
      { seat: "hero_2", text: long },
      { seat: "hero_3", text: "Cata, buscás rastros frescos por donde siguió alguien" },
    ],
    question: "¿Me lo cuentan de otra forma?",
  }));
  assert.equal(heldInputs.length, 2);
  assert.ok(text.endsWith(`Ana, querés saber qué guarda el dique. ${long}. Cata, buscás rastros frescos por donde siguió alguien. ¿Me lo cuentan de otra forma?`), text);
});

test("a planner failure asks once more for a shorter restatement and keeps the others", async (t) => {
  const long = "Cata, buscás rastros frescos de botas pesadas en el barro blando que lleva hasta la reja oxidada del dique viejo del sur del valle hundido";
  let retry = "";
  const { text, heldInputs } = await plannerFailureReply(t, (messages) => {
    retry = messages.length > 1 ? (messages.at(-1) as { text: string }).text : "";
    return JSON.stringify({
      lines: [
        { seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
        { seat: "hero_2", text: "Bea, querés que el guardia te diga quién abrió el túnel" },
        { seat: "hero_3", text: messages.length > 1 ? "Cata, buscás rastros frescos hacia la reja" : long },
      ],
      question: "¿Me lo cuentan de otra forma?",
    });
  });
  assert.equal(heldInputs.length, 2);
  assert.match(retry, /Acortá .* las líneas de Cata, sin cambiar las demás/);
  assert.match(text, /Ana, querés saber qué guarda el dique\. Bea, .+\. Cata, buscás rastros frescos hacia la reja\. ¿Me lo cuentan de otra forma\?$/);
});

test("a planner failure falls back to naming the seats when the restatement leaks or quotes", async (t) => {
  for (const reply of [
    { seat: "hero_3", text: "Cata, querés ir a la Sala de cadenas" },
    { seat: "hero_3", text: "Cata, dijiste «me agacho y miro si hay huellas frescas»" },
  ]) {
    const { text } = await plannerFailureReply(t, () => JSON.stringify({
      lines: [{ seat: "hero_1", text: "Ana, querés saber qué guarda el dique" },
        { seat: "hero_2", text: "Bea, querés hablar con el guardia" }, reply],
      question: "¿Me lo cuentan de otra forma?",
    }));
    assert.match(text, /Ana, Bea y Cata, no llegué a resolver lo que plantearon\. ¿Me lo cuentan de otra forma\?$/);
  }
});

test("a downed hero cannot send a free-flow action outside combat", (t) => {
  const table = hostedBeats(t, () => ({ intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const { panels: { character } } = table.player(ana);
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    store.record({ type: "set_sheet", playerId: character.id, sheet: { ...character, hp: 0, caido: true } },
      { sessionId: table.sessionId, actor: "dm" });
  } finally {
    store.close();
  }
  assert.equal(table.state().combat.active, false);
  assert.equal(table.player(ana).panels.character.hp, 0);
  assert.equal(table.player(ana).freeFlow, false);
  assert.equal(table.player(ana).canAct, false);
  assert.throws(() => table.action(ana, "downed", "Enciendo el farol"), { status: 409, message: "It is not your character's turn." });
  assert.deepEqual(table.state().actions, []);
  assert.equal(table.player(bea).freeFlow, true);
});

test("hosted runtime 2 groups multiple messages and fresh input supersedes an unchosen message after restart", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") {
      return { decision: "advance", consumedInputIds: ["m1", "m2"], intents: [
        { id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
      ] };
    }
    return { decision: "advance", intents: [] };
  }, 2, undefined, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "a", "Tomo el farol");
    assert.equal(table.player(ana).canAct, true);
    table.action(ana, "b", "Enciendo el farol");
    table.action(bea, "c", "Después iría a la sala");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    assert.equal(table.player(bea).freeFlow, true);
    table.action(ana, "d", "Yo también, después");
    table.action(ana, "d", "Yo también, después");
    assert.deepEqual(table.seen[0].inputs.map(({ id, seat }) => [id, seat]), [
      ["m1", "hero_1"], ["m2", "hero_1"], ["m3", "hero_2"],
    ]);
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().actions.length, 4);
  assert.ok(!table.state().narration.some(({ kind, text }) => kind === "table" && /después del cierre/u.test(text)),
    "outside combat a follow-up is simply answered next, without announcing a cutoff");
  assert.deepEqual(new Set(table.state().submitted), new Set(["hero_1", "hero_2"]));
  await table.restart();
  assert.equal(table.seen.length, 1);
  table.action(bea, "e", "¿Vamos al pasillo?", 1);
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m4", "m5"]);
  assert.deepEqual(table.state().submitted, []);
});

test("a newer declaration already in the inbox supersedes a skipped declaration at the beat boundary", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) =>
    inputs[0].id === "m1" ? { consumedInputIds: ["m2"], intents: [] } : { intents: [] }, 2, undefined, () => gate);
  const noa = table.join("Noa");
  const ivo = table.join("Ivo");
  try {
    table.action(noa, "old", "Uso Curar sobre Ivo");
    table.action(ivo, "first", "Espero.");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    table.action(noa, "new", "Inspecciono la runa partida.");
    table.action(ivo, "late", "Trazo el cierre sobre la grieta.");
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  table.action(ivo, "next", "Inspecciono la runa al pie del arco.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m3", "m5"]);
});

test("a late declaration can carry over after the first plan that sees it defers it", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => ({ consumedInputIds: [inputs.at(-1)!.id], intents: [] }),
    2, undefined, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "first-ana", "Espero.");
    table.action(bea, "first-bea", "Escucho.");
    await table.until(({ phase }) => phase === "resolving");
    assert.equal(table.state().phase, "resolving");
    table.action(ana, "late", "Inspecciono la reja.");
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  table.action(bea, "second-bea", "Sigo escuchando.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.state().submitted, ["hero_1"]);
  table.action(bea, "third-bea", "Miro el patio.");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen.slice(1).map(({ inputs }) => inputs.map(({ id, carriedOver }) => [id, carriedOver])),
    [[["m3", undefined], ["m4", undefined]], [["m3", true], ["m5", undefined]]]);
  assert.deepEqual(table.state().submitted, []);
});

test("a planner cannot replay a completed feature action on a fresh declaration by the same seat", async (t) => {
  const lift = { id: "light", kind: "interact", actor: "hero_1", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    intents: [inputs[0].text === lift.span ? lift : table.seen.length === 2 ? lift
      : { id: "inspect", kind: "move_local", actor: "hero_1", span: inputs[0].text, targetId: "lantern" }],
  }), 2);
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(ivo, "light", lift.span);
  table.action(noa, "first", "Espero.");
  await table.until(({ turn }) => turn === 2);
  table.action(ivo, "inspect", "Inspecciono el farol.");
  table.action(noa, "next", "Espero.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs.map(({ id }) => id)),
    [["m1", "m2"], ["m3", "m4"], ["m3", "m4"]]);
  assert.ok(!table.state().narration.some(({ turn, text }) => turn === 2 && /ya (?:está|quedó)/u.test(text)));
});

test("standalone cheers cannot give travel consent or block a declared departure", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => {
    const attempt = table.seen.length;
    const leader = inputs.find(({ seat }) => seat === "hero_1")!;
    const intents = inputs.filter(({ seat, text }) => seat === "hero_1" || attempt === 1 || text.startsWith("Voy"))
      .map(({ seat, text }, i) => ({ id: `go${i}`, kind: "travel", actor: seat, span: text, routeId: "walk" }));
    return { consumedInputIds: attempt === 2 ? [leader.id] : inputs.map(({ id }) => id), intents };
  }, 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(mara, "go", "Cruzo a la sala de cadenas.");
  table.action(ivo, "cheer", "¡Dale, vamos!");
  table.action(noa, "cheer", "¡Vamos, equipo!");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "inside");
  assert.equal(table.seen.length, 3);
});

test("a stay veto asks only its speaker once, survives a restart, and can be withdrawn", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text.startsWith("Me quedo") ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  const beat = (maraText: string, ivoText: string, noaText: string) => {
    table.action(mara, `mara-${table.state().turn}`, maraText);
    table.action(ivo, `ivo-${table.state().turn}`, ivoText);
    table.action(noa, `noa-${table.state().turn}`, noaText);
  };
  beat("Voy hacia la sala de cadenas.", "Voy con Mara.", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");
  assert.equal(table.outcomes[0].invitation?.question, "¿Te quedás o vas con el grupo?");
  await table.restart();

  beat("Me ajusto la capa.", "Voy hacia la sala de cadenas, ya lo dije.", "Me quedo acá.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "yard");
  assert.notEqual(table.outcomes[1].invitation?.question, "¿Te quedás o vas con el grupo?");

  beat("Miro mi farol.", "Me ajusto la capa.", "Voy con Ivo.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
  assert.doesNotMatch(table.outcomes[2].invitation?.question ?? "", /¿Van con/u);
});

test("a generic turn invitation cannot silently consume the specific stay-veto question", async () => {
  const outcome: SceneOutcome = {
    scene: null, party: ["Noa"], beats: [], motifs: [], recentImagery: [], callbacks: [],
    invitation: { addressedTo: "Noa", question: "¿Te quedás o vas con el grupo?", choices: [] },
    stayPromptKeys: ["stay-prompt:noa"],
  };
  const draft = { ...goodDraft(outcome), invitation: "Noa, ¿qué hacés ahora?" };
  const result = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(result.fallback, false);
  assert.match(result.text, /Noa, ¿Te quedás o vas con el grupo\?/u);
  assert.ok(result.motifIds.includes("stay-prompt:noa"));
});

test("a stay veto gets its first named prompt when a blocked route opens", async (t) => {
  const stay = "Me quedo acá.";
  const go = "Voy por el pestillo.";
  const ask = "Ilse, ¿dónde está el pestillo?";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === stay)
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text === go
      ? [{ id: "go", kind: "travel", actor: seat, span: text, routeId: "search" }]
      : text === stay ? [{ id: "stay", kind: "stay", actor: seat, span: text }]
        : [{ id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" }]),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "blocked", go);
  table.action(noa, "stay", stay);
  await table.until(({ turn }) => turn === 2);
  const namedPrompt = /Noa, ¿Te quedás o vas con el grupo\?/iu;
  assert.doesNotMatch(table.state().narration.map(({ text }) => text).join("\n"), namedPrompt);

  table.action(mara, "open", ask);
  table.ready(noa, "wait-for-open");
  await table.until(({ turn }) => turn === 3);
  table.action(mara, "retry", go);
  table.ready(noa, "wait-for-retry");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "yard");
  assert.match(table.state().narration.filter(({ turn }) => turn === 3).map(({ text }) => text).join("\n"), namedPrompt);

  table.action(mara, "retry-again", go);
  table.ready(noa, "wait-again");
  await table.until(({ turn }) => turn === 5);
  assert.equal(table.state().sceneId, "yard");
  assert.doesNotMatch(table.state().narration.filter(({ turn }) => turn === 4).map(({ text }) => text).join("\n"), namedPrompt);
});

test("two stay vetoes can be withdrawn on separate beats", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === "Me quedo acá.")
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text === "Me quedo acá." ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 3);
  const mara = table.join("Mara");
  const ivo = table.join("Ivo");
  const noa = table.join("Noa");
  table.action(mara, "go", "Voy por el sendero.");
  table.action(ivo, "stay-ivo", "Me quedo acá.");
  table.action(noa, "stay-noa", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Ivo y Noa");
  table.ready(mara, "pass-mara");
  table.action(ivo, "follow-ivo", "Voy con Mara.");
  table.ready(noa, "pass-noa");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "yard");
  table.ready(mara, "pass-mara-again");
  table.ready(ivo, "pass-ivo");
  table.action(noa, "follow-noa", "Voy con Mara.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
});

test("an exploration beat with only passes preserves an explicit travel veto", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.startsWith("Voy")
      ? [{ id: seat, kind: "travel", actor: seat, span: text, routeId: "walk" }]
      : text.startsWith("Me quedo") ? [{ id: seat, kind: "stay", actor: seat, span: text }] : []),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "propose", "Voy hacia la sala de cadenas.");
  table.action(noa, "stay", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");

  table.ready(mara, "pass-mara");
  table.ready(noa, "pass-noa");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen.length, 1);

  table.action(mara, "pack", "Acomodo la mochila.");
  table.action(noa, "follow", "Voy con Mara a la sala de cadenas.");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "inside");
});

test("a blocked fallback does not erase consent for the pending primary route", async (t) => {
  const primary = "Voy hacia la sala de cadenas por el sendero.";
  const fallback = "Si no, cruzo con el Sereno.";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text.startsWith("Me quedo"))
      .map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.flatMap(({ seat, text }) => text.includes(primary) ? [
      { id: "primary", kind: "travel", actor: seat, span: primary, routeId: "walk" },
      { id: "backup", kind: "travel", actor: seat, span: fallback, routeId: "bargain",
        fallbackFor: { intentId: "primary", onRejection: ["party_stayed"] } },
    ] : text.startsWith("Voy") ? [
      { id: "follow", kind: "travel", actor: seat, span: text, routeId: "walk" },
    ] : text.startsWith("Me quedo") ? [{ id: "stay", kind: "stay", actor: seat, span: text }] : []),
  }), 2);
  const mara = table.join("Mara");
  const noa = table.join("Noa");
  table.action(mara, "propose", `${primary} ${fallback}`);
  table.action(noa, "stay", "Me quedo acá.");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.outcomes[0].invitation?.addressedTo, "Noa");
  assert.ok(table.outcomes[0].beats.some(({ ref, fact }) => ref === "r:backup" && /falta cerrar el trato/u.test(fact)));

  table.action(mara, "pack", "Acomodo la mochila.");
  table.action(noa, "follow", "Voy con Mara por el sendero.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.state().sceneId, "inside");
});

test("an explicit empty selection defers actions and clarifications without losing buffered replies", async (t) => {
  const originalText = "Le pregunto por la reja.";
  const question = "¿A quién le preguntás?";
  const options = [
    { label: "A Ilse", intent: { id: "o1", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" } },
    { label: "Al Sereno", intent: { id: "o2", kind: "talk", actor: "hero_1", span: originalText, npcId: "guard", dialogueKind: "agenda" } },
  ];
  const deferredQuestion = "¿Qué hacés con el farol?";
  let triedAdvance = false;
  const table = hostedBeats(t, ({ inputs }) => {
    if (inputs[0].id === "m1") return { intents: [], clarification: { seat: "hero_1", question, options } };
    if (inputs.some(({ id }) => id === "m5")) return { intents: [] };
    const decision = triedAdvance ? "wait" : "advance";
    triedAdvance = true;
    return {
      decision, consumedInputIds: [],
      intents: [{ id: "light", kind: "interact", actor: "hero_2", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" }],
      clarification: { seat: "hero_2", question: deferredQuestion, options: [
        { label: "Lo enciendo", intent: { id: "o1", kind: "interact", actor: "hero_2", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" } },
        { label: "Me acerco", intent: { id: "o2", kind: "move_local", actor: "hero_2", span: "Enciendo el farol", targetId: "lantern" } },
      ] },
    };
  }, 2, 400);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "ask", originalText);
  table.action(bea, "wait", "Escucho.");
  await table.until(({ turn }) => turn === 2);
  const before = table.state();
  assert.ok(before.narration.some(({ text }) => text.includes(question)));
  table.action(ana, "a", "1");
  table.action(bea, "b", "Enciendo el farol");
  await table.until(({ phase }) => table.seen.length >= 3 && phase === "waiting");
  assert.equal(table.state().turn, 2);
  assert.equal(table.state().cursor, before.cursor);
  assert.equal(table.state().rollCursor, before.rollCursor);
  assert.equal(table.seen.length, 3, "the planner repaired its attempt to advance without consuming a message");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[3].mustAdvance, true);
  assert.ok(!table.state().narration.some(({ text }) => text.includes(deferredQuestion)));
  assert.deepEqual(table.state().submitted, ["hero_1", "hero_2"]);
  const store = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    const events = store.read().filter(({ seq }) => seq > before.rollCursor);
    assert.equal(events.some(({ type }) => type === "feature_transitioned" || type === "action_accepted"), false);
    const participation = events.find((event) => event.type === "exploration_turn_completed");
    assert.equal(participation?.payload.turn, 2);
    assert.deepEqual(participation?.payload.actedIds, []);
  } finally {
    store.close();
  }
  table.action(bea, "c", "Me acerco a la reja");
  await table.until(({ turn }) => turn === 4);
  assert.deepEqual(table.seen[4].inputs[0], { ...table.seen[1].inputs[0], carriedOver: true });
  assert.deepEqual(table.seen[4].inputs.map(({ id }) => id), ["m3", "m5"]);
  assert.equal(table.seen[4].inputs[0].clarification?.originalText, originalText);
  assert.equal(table.seen[4].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.deepEqual(table.state().submitted, []);
});

test("a message skipped on two completed beats expires without another message from its seat", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => ({
    decision: "advance", consumedInputIds: [inputs.at(-1)!.id], intents: [],
  }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "old", "Tomo la poción.");
  table.action(bea, "first", "Busco a Ilse.");
  await table.until(({ turn }) => turn === 2);
  table.action(bea, "second", "La encontramos.");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen[1].inputs[0].carriedOver, true);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().actions.length, 3);
});

for (const boundary of ["scene", "combat", "downed"] as const) {
  test(`buffered exploration input is dropped after a ${boundary} boundary`, async (t) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const table = hostedBeats(t, async () => {
      await gate;
      return { decision: "advance", consumedInputIds: ["m2"], intents: [] };
    }, 2);
    const ana = table.join("Ana");
    const bea = table.join("Bea");
    const character = table.player(ana).panels.character;
    table.action(ana, "old", "Ataco al Sereno.");
    table.action(bea, "resolve", "Esperá.");
    table.action(ana, "in-flight", "Ahora sí, ataco.");
    const store = new SqliteCanonLog(table.path, d20Ruleset);
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    try {
      if (boundary === "scene") {
        store.record({ type: "travel", sceneId: "yard", routeId: "walk", actorIds: ["hero_1", "hero_2"], cause: { sourceId: "test" } }, ctx);
      } else if (boundary === "combat") {
        store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }] }, ctx);
        store.record({ type: "end_combat", reason: "ended" }, ctx);
      } else {
        store.record({ type: "set_sheet", playerId: character.id, sheet: { ...character, hp: 0, caido: true } }, ctx);
      }
    } finally {
      store.close();
      release();
    }
    await table.until(({ turn }) => turn === 2);
    assert.deepEqual(table.state().submitted, []);
    assert.equal(table.state().actions.length, 3);
  });
}

test("an action received after travel commits but before narration finishes reaches the next beat", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, ({ inputs }) => inputs[0].id === "m1" ? {
    consumedInputIds: ["m1"],
    intents: [{ id: "walk", kind: "travel", actor: "hero_1", span: "Entro a la sala.", routeId: "walk" }],
  } : { intents: [] }, 2, 30_000, () => gate);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "travel", "Entro a la sala.");
    table.action(bea, "old-scene", "Enciendo el farol.");
    await table.until(({ sceneId }) => sceneId === "inside");
    assert.equal(table.state().phase, "resolving");
    assert.deepEqual(table.action(ana, "new-scene", "Miro las cadenas."),
      { accepted: true, kind: "action", turn: 1, inputId: "new-scene" });
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.state().submitted, ["hero_1"]);
  table.action(bea, "follow-up", "Me acerco a Ana.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen[1].inputs.map(({ text }) => text), ["Miro las cadenas.", "Me acerco a Ana."]);
});

test("runtime 2 records off-turn combat asides once without passing or planning the active turn", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async () => {
    await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }, { id: "hero_2", initiative: 10 }] },
      ctx);
    store.record({ type: "next_turn" }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  assert.equal(table.state().combat.currentActor, "hero_1");
  assert.equal(table.player(ana).canAside, false);
  assert.equal(table.player(bea).canAside, true);
  assert.equal(table.player(bea).canAct, false);
  assert.deepEqual(table.action(bea, "aside", "¡Cuidado!"), { accepted: true, kind: "action", turn, inputId: "aside" });
  await table.restart();
  table.action(bea, "aside", "¡Cuidado!");
  assert.throws(() => table.action(bea, "aside", "Otro mensaje"), { status: 409 });
  table.submit(bea, "¡A tu izquierda!", "legacy-aside");
  await table.restart();
  table.submit(bea, "¡A tu izquierda!", "legacy-aside");
  assert.throws(() => table.submit(bea, "Otro mensaje", "legacy-aside"), { status: 409 });
  assert.deepEqual(table.state().actions.map(({ text }) => text), ["¡Cuidado!", "¡A tu izquierda!"]);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().turn, turn);
  assert.equal(table.state().combat.currentActor, "hero_1");
  assert.equal(table.seen.length, 0);
  try {
    table.action(ana, "action", "Me defiendo.");
    assert.equal(table.state().phase, "resolving");
    assert.equal(table.player(bea).canAside, true);
    table.action(bea, "mid-turn", "¡Atrás tuyo!");
    assert.equal(table.state().turn, turn);
    assert.equal(table.state().actions.at(-1)?.text, "¡Atrás tuyo!");
  } finally {
    release();
  }
  await table.until((state) => state.turn > turn);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs), [[{ seat: "hero_1", text: "Me defiendo." }]]);
});

test("an empty selection does not bypass declaration coverage for a hosted combat action", async (t) => {
  const text = "Uso Embestida sobre Bea.";
  let attempts = 0;
  const table = hostedBeats(t, () => ({
    consumedInputIds: [],
    intents: ++attempts === 1 ? [] : [
      { id: "charge", kind: "skill", actor: "hero_1", span: text, abilityId: "embestida", targetId: "hero_2" },
    ],
  }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    store.record({ type: "start_combat", order: [{ id: "hero_1", initiative: 12 }, { id: "hero_2", initiative: 10 }] }, ctx);
    store.record({ type: "next_turn" }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  assert.equal(table.state().combat.currentActor, "hero_1");
  table.action(ana, "charge", text);
  await table.until((state) => state.turn > turn);
  assert.deepEqual(table.seen.map(({ inputs, mustAdvance }) => ({ inputs, mustAdvance })), [
    { inputs: [{ seat: "hero_1", text }], mustAdvance: true },
    { inputs: [{ seat: "hero_1", text }], mustAdvance: true },
  ]);
});

test("runtime 2 marks a movement-only continuation without changing the next initiative actor", async (t) => {
  const table = hostedBeats(t, () => ({ intents: [
    { id: "step", kind: "move_local", actor: "hero_1", span: "Doy un paso atrás.", zone: "lejos" },
  ] }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  const store = new SqliteCanonLog(table.path, d20Ruleset);
  try {
    const ctx = { sessionId: table.sessionId, actor: "dm" };
    const raider = createMonster("E", { id: "raider", name: "la criatura que embiste la puerta", zone: "cuerpo_a_cuerpo" });
    store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      { id: "hero_1", isPlayer: true, agi: 1 }, { id: "hero_2", isPlayer: true, agi: 1 },
      { id: "raider", isPlayer: false, agi: raider.agi, monster: raider },
    ] } }, ctx);
    store.record({ type: "start_combat", order: [
      { id: "hero_1", initiative: 20 }, { id: "hero_2", initiative: 15 }, { id: "raider", initiative: 10 },
    ], resume: { actor: "hero_1", round: 1 } }, ctx);
  } finally {
    store.close();
  }
  const turn = table.state().turn;
  table.action(ana, "step", "Doy un paso atrás.");
  await table.until((state) => state.turn === turn + 1);
  const state = table.state();
  assert.equal(state.turnOrder?.current?.id, "hero_1");
  assert.equal(state.turnOrder?.next?.id, "hero_2");
  assert.equal(state.turnOrder?.order.find(({ id }) => id === "raider")?.name, "la criatura");
  assert.doesNotMatch(state.turnOrder?.text ?? "", /embiste la puerta/u);
  assert.match(state.narration.at(-1)?.text ?? "", /Ana, seguís en el mismo turno de iniciativa\. Todavía te queda la acción\./u);
});

test("combat roll labels replace the placeholder with the revealed creature descriptor", () => {
  const line = "La criatura que embiste la puerta · Golpe 2 sobre Maia: 1d20 vs DEF 13 → impacto";
  assert.equal(publicCombatLabel(line, ["La criatura abre las alas."]),
    "La criatura alada · Golpe 2 sobre Maia: 1d20 vs DEF 13 → impacto");
  assert.equal(publicCombatLabel(line, []),
    "La criatura · Golpe 2 sobre Maia: 1d20 vs DEF 13 → impacto");
});

test("runtime 2 refuses a combat move sent after its own turn timed out but keeps later asides", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fought = false;
  const table: ReturnType<typeof hostedBeats> = hostedBeats(t, () => {
    if (!fought) {
      fought = true;
      const store = new SqliteCanonLog(table.path, d20Ruleset);
      try {
        const ctx = { sessionId: table.sessionId, actor: "dm" };
        const raider = createMonster("E", { id: "raider", name: "Saqueador", zone: "cuerpo_a_cuerpo" });
        store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
          { id: "hero_1", isPlayer: true, agi: 1 }, { id: "hero_2", isPlayer: true, agi: 1 },
          { id: "raider", isPlayer: false, agi: raider.agi, monster: raider },
        ] } }, ctx);
        store.record({ type: "start_combat", order: [
          { id: "hero_1", initiative: 20 }, { id: "raider", initiative: 15 }, { id: "hero_2", initiative: 10 },
        ] }, ctx);
        store.record({ type: "next_turn" }, ctx);
      } finally {
        store.close();
      }
    }
    return { intents: [] };
  }, 2, 400, async () => {
    if (table.state().combat.currentActor !== "hero_1") await gate;
  });
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "look", "Miro el jardín.");
  table.action(bea, "wait", "Espero.");
  await table.until(({ combat, phase }) => combat.currentActor === "hero_1" && phase === "waiting");
  const missed = table.state().turn;
  try {
    await table.until(({ combat, phase }) => phase === "resolving" && combat.active && combat.currentActor !== "hero_1");
    assert.equal(table.state().turn, missed);
    assert.equal(table.player(ana).canAside, false);
    assert.throws(() => table.action(ana, "flee", "Cargo a Bea y huyo hacia la Bóveda.", missed),
      { status: 409, message: /deadline has passed/ });
    assert.throws(() => table.submit(ana, "Huyo hacia la Bóveda.", "legacy-flee"), { status: 409, message: /deadline has passed/ });
  } finally {
    release();
  }
  await table.until(({ turn, phase }) => turn > missed && phase === "waiting");
  assert.notEqual(table.state().combat.currentActor, "hero_1");
  assert.throws(() => table.action(ana, "stale", "Huyo hacia la Bóveda.", missed), { status: 409, message: /deadline has passed/ });
  assert.equal(table.player(ana).canAside, true);
  assert.deepEqual(table.action(ana, "aside", "¡Aguantá, Bea!"),
    { accepted: true, kind: "action", turn: table.state().turn, inputId: "aside" });
  assert.deepEqual(table.state().actions.map(({ text }) => text), ["Miro el jardín.", "Espero.", "¡Aguantá, Bea!"]);
  assert.ok(table.state().narration.some(({ text }) => text === "Se agotó el tiempo de este turno."));
  await table.restart();
  assert.throws(() => table.action(ana, "stale-after-restart", "Huyo.", missed), { status: 409, message: /deadline has passed/ });
});

test("runtime 2 tells the table when a seat named silent by the exploration timeout posts while the beat resolves", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let narrations = 0;
  const table = hostedBeats(t, () => ({ intents: [] }), 2, 150, async () => {
    if (++narrations === 1) await gate;
  });
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const late = "Reina, ¿la runa partida es una de las exteriores?";
  table.action(ana, "look", "Sostengo las runas exteriores.");
  try {
    await table.until(({ phase }) => phase === "resolving");
    assert.deepEqual(table.action(bea, "late", late), { accepted: true, kind: "action", turn: 1, inputId: "late" });
  } finally {
    release();
  }
  await table.until(({ turn }) => turn > 1);
  const notes = table.state().narration.filter(({ kind }) => kind === "table").map(({ text }) => text);
  assert.deepEqual(notes, [
    "Se agotó el tiempo de exploración. Sin respuesta: Bea.",
  ]);
  await table.until(({ turn }) => turn > 2);
  assert.ok(table.seen[1].inputs.some(({ text }) => text === late));
});

test("runtime 2 restores the quiet window and never extends it past the collection deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ intents: [] }), 2, 300);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "¡Qué oscuro!");
  const deadline = table.state().deadline;
  assert.equal(table.state().settling, true);
  t.mock.timers.tick(100);
  table.action(bea, "first", "Espero a Ana.");
  t.mock.timers.tick(100);
  await table.restart();
  assert.equal(table.seen.length, 0);
  assert.equal(table.state().deadline, deadline);
  assert.equal(table.state().settling, true);
  table.action(ana, "follow-up", "Enciendo el farol.");
  t.mock.timers.tick(99);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(table.seen[0].inputs.map(({ id }) => id), ["m1", "m2", "m3"]);
  assert.equal(table.seen[0].mustAdvance, true);
  assert.equal(table.state().settling, false);
});

test("runtime 2 closes a burst after the table's quiet instead of waiting for every seat", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  table.join("Bea");
  table.action(ana, "banter", "¡Qué frío hace acá!");
  assert.equal(table.state().settling, true);
  t.mock.timers.tick(tablePacing.defaultQuietMs - 1);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(table.seen.map(({ inputs, mustAdvance }) => [inputs.map(({ id }) => id), mustAdvance]), [[["m1"], false]]);
});

test("runtime 2 holds a burst while another seat types, up to the hard cap", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "¿Y ahora qué?");
  t.mock.timers.tick(1_000);
  table.activity(bea, "typing");
  assert.deepEqual(table.player(ana).composing, [{ playerId: "hero_2", kind: "typing" }]);
  assert.deepEqual(table.player(bea).composing, []);
  for (let at = 3_000; at < tablePacing.hardCapMs; at += 2_000) {
    t.mock.timers.tick(2_000);
    table.activity(bea, "typing");
    assert.equal(table.seen.length, 0, `still held at ${at} ms`);
  }
  t.mock.timers.tick(999);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(1);
  assert.equal(table.seen.length, 1);
  assert.equal(table.seen[0].mustAdvance, false);
});

test("runtime 2 keeps a burst open for a seat still typing when the last seat passes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const table = hostedBeats(t, () => ({ decision: "wait", consumedInputIds: [], intents: [] }), 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "banter", "Esperen, que les cuento algo…");
  table.activity(ana, "typing");
  table.ready(bea, "pass");
  t.mock.timers.tick(tablePacing.allSpokenQuietMs);
  assert.equal(table.seen.length, 0);
  t.mock.timers.tick(tablePacing.typingTtlMs - tablePacing.allSpokenQuietMs);
  assert.equal(table.seen.length, 1);
});

test("runtime 2 lets the narrator chime in from free cues after a burst the Brain lets ride, without touching canon", async (t) => {
  const freeCues = ["Martillazos de obreros a lo lejos."];
  const table = hostedBeats(t, ({ inputs }) => inputs.some(({ text }) => text.includes("Abro"))
    ? { decision: "advance", intents: [] } : { decision: "wait", consumedInputIds: [], intents: [] }, 1, 30_000, undefined, kit(),
  (init) => ({ ...createDefaultContextSystem(init), chimeInCues: () => ({ freeCues }) }));
  const ana = table.join("Ana");
  const before = table.state();
  table.action(ana, "banter", "¡Qué noche más fría!");
  await table.until(({ narration }) => narration.some(({ text }) => text === chimeText));
  assert.deepEqual(table.chimes, [{ lastNarration: before.narration.at(-1)?.text,
    tableTalk: [{ speaker: "Ana", text: "¡Qué noche más fría!" }], freeCues }]);
  assert.equal(table.state().turn, before.turn);
  assert.equal(table.state().rollCursor, before.rollCursor);
  const chime = table.player(ana).narration.find(({ text }) => text === chimeText);
  assert.equal(chime?.kind, "dm");
  table.action(ana, "act", "Abro la puerta de la posada.");
  await table.until(({ turn }) => turn === before.turn + 1);
  assert.equal(table.chimes.length, 1, "a burst the Brain resolves gets no chime-in");
});

test("a held beat stays silent and keeps its messages across restart until a follow-up", async (t) => {
  const table = hostedBeats(t, ({ inputs }) => inputs.length > 1 ? { decision: "advance", intents: [] }
    : { decision: "wait", consumedInputIds: [], intents: [] }, 1);
  const db = new DatabaseSync(table.path, { readOnly: true });
  t.after(() => db.close());
  const journal = () => JSON.parse(String(db.prepare("SELECT journal FROM turn_journal WHERE turn = 1").get()?.journal));
  const holdReasons = [{ decision: "wait", consumedInputIds: [] }];
  const ana = table.join("Ana");
  const before = table.state();
  table.action(ana, "first", "¿Qué hacemos?");
  await table.until(({ phase }) => table.seen.length > 0 && phase === "waiting");
  assert.equal(table.state().turn, 1);
  assert.equal(table.state().cursor, before.cursor);
  assert.equal(table.state().rollCursor, before.rollCursor);
  assert.ok(table.state().deadline);
  assert.equal(journal().held, true);
  assert.deepEqual(journal().holdReasons, holdReasons);
  await table.restart();
  assert.equal(table.seen.length, 1);
  table.action(ana, "next", "Miro el camino");
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m1", "m2"]);
  assert.equal(journal().held, undefined);
  assert.deepEqual(journal().holdReasons, holdReasons);
});

test("the collection deadline forces a held beat to advance even if the Brain asks to wait again", async (t) => {
  const table = hostedBeats(t, ({ inputs, mustAdvance }) => ({ decision: "wait", intents: [],
    ...(mustAdvance && { dispositions: [{ input: 0, span: inputs[0].text, status: "held", reason: "La decisión sigue en manos del grupo." }] }),
  }), 1, 600);
  const ana = table.join("Ana");
  table.action(ana, "first", "¿Qué hacemos?");
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen.map(({ mustAdvance }) => mustAdvance), [false, true]);
  assert.deepEqual(table.seen[0].inputs, table.seen[1].inputs);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().deadline, null);
});

test("a planner failure retries the same beat without losing messages that arrived during resolution", async (t) => {
  let release!: () => void;
  const abandoned = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const table = hostedBeats(t, async () => {
    calls++;
    if (calls === 1) {
      await abandoned;
      throw new Error("The abandoned plan's failure is not the beat's.");
    }
    if (calls === 2) throw new Error("Brain unavailable");
    return { intents: [] };
  }, 1, 150);
  const ana = table.join("Ana");
  try {
    table.action(ana, "first", "Tomo el farol");
    await table.until(({ phase }) => phase === "resolving");
    table.action(ana, "late", "Miro la reja");
    await table.until(({ phase }) => phase === "retryable");
  } finally {
    release();
  }
  table.retry(ana);
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m1", "m2"]);
  assert.deepEqual(table.seen[2].inputs, table.seen[1].inputs);
  assert.equal(calls, 3);
  assert.deepEqual(table.state().submitted, []);
});

test("runtime 2 outside combat: a message sent while the Brain plans joins that beat instead of landing late", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs.length === 2) await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  try {
    table.action(ana, "look", "Miro la reja.");
    table.action(bea, "listen", "Escucho detrás de la puerta.");
    await table.until(({ phase }) => phase === "resolving");
    table.action(ana, "touch", "Toco el candado.");
    await table.until(() => table.seen.length === 2);
  } finally {
    release();
  }
  await table.until(({ turn }) => turn === 2);
  assert.deepEqual(table.seen.map(({ inputs }) => inputs.map(({ id }) => id)), [["m1", "m2"], ["m1", "m2", "m3"]]);
  assert.deepEqual(table.state().narration.filter(({ kind }) => kind === "table"), []);
  assert.deepEqual(table.state().submitted, []);
  assert.equal(table.state().narration.filter(({ kind }) => kind === "dm").length, 2, "the opening and one reply");
});

async function lineDuringNarration(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const settle = async (reached: () => boolean) => {
    for (let i = 0; i < 500 && !reached(); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(reached());
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") await gate;
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "look", "Miro la reja.");
  table.action(bea, "listen", "Escucho detrás de la puerta.");
  t.mock.timers.tick(tablePacing.allSpokenQuietMs);
  await settle(() => table.seen.length === 1);
  t.mock.timers.tick(tablePacing.replanWindowMs);
  table.action(ana, "touch", "Toco el candado.");
  t.mock.timers.tick(tablePacing.hardCapMs);
  return { table, ana, bea, settle, narrate: async () => {
    release();
    await settle(() => table.state().turn === 2);
  } };
}

test("runtime 2 gives a line sent while the beat resolves the table's quiet after the narration lands", async (t) => {
  const { table, settle, narrate } = await lineDuringNarration(t);
  await narrate();
  t.mock.timers.tick(tablePacing.defaultQuietMs - 1);
  await settle(() => true);
  assert.equal(table.seen.length, 1, "the next beat waits for the table to read the narration");
  t.mock.timers.tick(1);
  await settle(() => table.seen.length === 2);
  assert.deepEqual(table.seen[1].inputs.map(({ id }) => id), ["m3"]);
});

test("runtime 2 holds the story until every seat playing the narration has heard it", async (t) => {
  const { table, bea, settle, narrate } = await lineDuringNarration(t);
  table.listening(bea, "heard");
  await narrate();
  for (let at = 0; at < 21_000; at += 3_000) {
    table.listening(bea, "playing");
    t.mock.timers.tick(3_000);
    await settle(() => true);
    assert.equal(table.seen.length, 1, `still listening at ${at + 3_000} ms`);
  }
  table.listening(bea, "heard");
  t.mock.timers.tick(tablePacing.heardQuietMs - 1);
  await settle(() => true);
  assert.equal(table.seen.length, 1, "the listener gets a moment to answer");
  t.mock.timers.tick(1);
  await settle(() => table.seen.length === 2);
});

test("runtime 2 reopens a planning beat at most maxReplans times, then later messages carry over", async (t) => {
  const gates: (() => void)[] = [];
  const table = hostedBeats(t, async ({ inputs }) => {
    if (inputs[0].id === "m1") await new Promise<void>((resolve) => gates.push(resolve));
    return { intents: [] };
  }, 2);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.action(ana, "a1", "Miro la reja.");
  table.action(bea, "b1", "Escucho.");
  for (let reply = 0; reply <= tablePacing.maxReplans; reply++) {
    await table.until(({ phase }) => phase === "resolving" && gates.length === reply + 1);
    table.action(reply % 2 ? bea : ana, `more-${reply}`, `Sigo mirando (${reply}).`);
  }
  for (const open of gates) open();
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.seen.length, tablePacing.maxReplans + 1);
  assert.deepEqual(table.seen.at(-1)!.inputs.map(({ id }) => id), ["m1", "m2", "m3", "m4"]);
  assert.deepEqual(table.state().narration.filter(({ kind }) => kind === "table"), []);
  table.action(bea, "b2", "Espero.");
  await table.until(({ turn }) => turn === 3);
  assert.deepEqual(table.seen.at(-1)!.inputs.map(({ id }) => id), ["m5", "m6"]);
});

test("a refused interaction names the obstacle in the fiction without exposing planner IDs", (t) => {
  const { store, ctx } = setup(t, checkKit());
  const { outcome } = play(store, ctx, 1, [
    { id: "pry", kind: "stunt", actor: "ana", span: "Hago palanca para abrir la puerta",
      stuntSource: { kind: "feature", id: "door" } },
  ]);
  const rendered = renderSceneOutcome(outcome);
  assert.match(rendered, /Puerta trabada no cede/i);
  assert.doesNotMatch(rendered, /transición|autorizad|forzar\)|mirar\)|trepar\)/i);
});

test("refusals are told once per cause, in the fiction, after what changed", (t) => {
  const { store, ctx } = setup(t, checkKit());
  play(store, ctx, 1, [
    { id: "a1", kind: "check", actor: "ana", span: "Fuerzo el farol", checkId: "forzar" },
    { id: "b1", kind: "check", actor: "bea", span: "Lo fuerzo yo", checkId: "forzar" },
    { id: "c1", kind: "check", actor: "cai", span: "Pruebo yo también", checkId: "forzar" },
  ]);
  const { outcome } = play(store, ctx, 2, [
    { id: "a2", kind: "check", actor: "ana", span: "Lo fuerzo otra vez", checkId: "forzar" },
    { id: "b2", kind: "check", actor: "bea", span: "Lo fuerzo yo otra vez", checkId: "forzar" },
    { id: "c2", kind: "check", actor: "cai", span: "Pruebo de nuevo", checkId: "forzar" },
    { id: "d2", kind: "talk", actor: "bea", span: "Le pregunto a Ilse", npcId: "herbalist", dialogueKind: "answer", clueId: "latch" },
  ]);
  const refusals = outcome.beats.filter(({ kind }) => kind === "rejected");
  assert.equal(refusals.length, 1, refusals.map(({ fact }) => fact).join("\n"));
  assert.match(refusals[0].fact, /^Ana, Bea y Caio: eso ya se intentó y nada cambió desde entonces/);
  assert.equal(outcome.beats.at(-1), refusals[0]);
  assert.doesNotMatch(JSON.stringify(outcome.beats), /paso previo|no puede repetir|retry|unchanged|Cannot/i);
});

test("unanswered scene questions get one acknowledgment without quoting the player", (t) => {
  const { store, ctx } = setup(t);
  const questions = ["¿Vieron algún mensajero?", "¿Vendrá algún mercader?"];
  const { outcome } = play(store, ctx, 1, questions.map((span, i) => ({
    id: `q${i}`, actor: "ana", kind: "scene_question", span,
  })));
  const rendered = renderSceneOutcome(outcome);
  assert.equal(rendered.match(/lo que ven y oyen acá no alcanza para saberlo/g)?.length, 1);
  for (const question of questions) assert.ok(!rendered.includes(question));
});

test("a clue learned from an NPC does not imply an earlier attempt to examine it", (t) => {
  const campaign = checkKit();
  campaign.kit.clues.find(({ id }) => id === "tubo")!.discoveries.push({
    topologyId: "dique", sceneId: "yard", npcId: "herbalist", method: "ask", answer: "Hay una carta sellada.",
  });
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [
    { ...firstTurn[1], clueId: "tubo" },
  ]);
  const { outcome } = play(store, ctx, 2, [
    { id: "inspect", kind: "check", actor: "bea", span: "Reviso la puerta trabada", checkId: "mirar" },
  ]);
  const rendered = renderSceneOutcome(outcome);
  assert.match(rendered, /herbolaria ya compartió ese dato/i);
  assert.doesNotMatch(rendered, /ya se intentó|última vez/i);
});

test("an action's narration reports the HP that actually changed, not the dice", (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const last = events.at(-1)!;
  const act = (seq: number, effect: object) => ({
    ...last, seq, type: "rule_resolved", payload: { action: "act", args: {}, outcome: {
      kind: "acted", preset: { name: "Golpe" }, actor: { sheet: { id: "ana" } }, target: { sheet: { id: "bea" } },
      attack: null, effects: [{ targetId: "bea", value: null, ...effect }], targetDowned: false,
    } },
  }) as unknown as (typeof events)[number];
  const hit = act(last.seq + 1, { stat: "hp", op: "sub", amount: 4, before: 1, after: 0 });
  const heal = act(last.seq + 2, { stat: "hp", op: "add", amount: 11, before: 5, after: 10 });
  const execution = { plan: plan(store, 1, []), committedSeqs: [], results: [
    { intentId: "h", kind: "attack" as const, actor: "ana", status: "applied" as const, eventSeqs: [hit.seq, heal.seq] },
  ] };
  const { beats } = buildSceneOutcome({ events: [...events, hit, heal], state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  assert.deepEqual(beats.map(({ fact }) => fact), ["Ana usa Golpe contra Bea: 1 de daño a Bea.", "Ana usa Golpe contra Bea: Bea recupera 5 PV."]);
});

test("terminal arrival and ending account for downed heroes carried through the portal by the standing hero", (t) => {
  const { store, ctx } = setup(t);
  play(store, ctx, 1, [
    { id: "w1", kind: "travel", actor: "ana", span: "entramos", routeId: "walk" },
    { id: "w2", kind: "travel", actor: "bea", span: "entramos", routeId: "walk" },
    { id: "w3", kind: "travel", actor: "cai", span: "entramos", routeId: "walk" },
  ]);
  const current = replay(store.read(), d20Ruleset);
  for (const id of ["bea", "cai"]) {
    const hero = current.party.get(id)!.sheet as Record<string, unknown>;
    store.record({ type: "set_sheet", playerId: id, sheet: { ...hero, hp: 0, caido: true } }, ctx);
  }
  const { outcome } = play(store, ctx, 2, [
    { id: "t1", kind: "travel", actor: "ana", span: "cruzo la salida cargando a Bea y Caio", routeId: "finish" },
  ]);
  const state = replay(store.read(), d20Ruleset);
  const arrival = outcome.beats.find(({ kind }) => kind === "event");
  assert.ok(arrival);
  assert.match(arrival.fact, /Ana llega a Salida del dique cargando a Bea y Caio, inconscientes/i);
  const ending = adventureEnding(state, ctx.sessionId) ?? [];
  assert.ok(ending.some((line) => /Ana cruza cargando a Bea y Caio, inconscientes/i.test(line)), ending.join("\n"));

  const glossed = goodDraft(outcome);
  glossed.segments[0].text = "Ana, Bea y Caio llegan a Salida del dique.";
  assert.match(checkNarration(outcome, glossed).join(" "), /cargando a Bea y Caio, inconscientes/i);

  const honest = goodDraft(outcome);
  assert.deepEqual(checkNarration(outcome, honest), []);

  // Healing after crossing in the same turn must not erase the carry at the crossing.
  const healed = replay(store.read(), d20Ruleset);
  for (const id of ["bea", "cai"]) {
    const hero = healed.party.get(id)!.sheet as Record<string, unknown>;
    store.record({ type: "set_sheet", playerId: id, sheet: { ...hero, hp: 5, caido: false } }, ctx);
  }
  const allEvents = store.read();
  const postHealState = replay(allEvents, d20Ruleset);
  const postHealEnding = adventureEnding(postHealState, ctx.sessionId, true, allEvents) ?? [];
  assert.ok(postHealEnding.some((line) => /Ana cruza cargando a Bea y Caio, inconscientes/i.test(line)), postHealEnding.join("\n"));
});

test("planTurn rejects clarification options that cannot execute now (locked transition, absent NPC, closed route, or active travel)", async (t) => {
  const twoStepKit = () => {
    const campaign = kit();
    campaign.kit.topologies[0].scenes[0].features.push({
      id: "gate", name: "Compuerta de Servicio", initialState: "trabada", states: ["trabada", "destrabada", "abierta"],
      transitions: [
        { id: "latch", from: "trabada", to: "destrabada", action: "Calzar el pasador de bronce" },
        { id: "lift", from: "destrabada", to: "abierta", action: "Levantar la compuerta" },
      ],
    });
    return campaign;
  };
  const validTalkA: TurnPlanIntent = { id: "t1", kind: "talk", actor: "ana", span: "Hablo con Sereno", npcId: "guard", dialogueKind: "agenda" };
  const validTalkB: TurnPlanIntent = { id: "t2", kind: "talk", actor: "ana", span: "Hablo con Ilse", npcId: "herbalist", dialogueKind: "agenda" };

  for (const [name, badDraft, pattern] of [
    ["locked transition", {
      intents: [],
      clarification: {
        seat: "ana", question: "¿Levantás la compuerta o calzás el pasador?",
        options: [
          { label: "La levanto", intent: { id: "o1", kind: "interact", actor: "ana", span: "La levanto", featureId: "gate", transitionId: "lift" } },
          { label: "Calzo el pasador", intent: { id: "o2", kind: "interact", actor: "ana", span: "Calzo", featureId: "gate", transitionId: "latch" } },
        ],
      },
    }, /trabada|destrabada/i],
    ["absent NPC", {
      intents: [],
      clarification: {
        seat: "ana", question: "¿A quién llamás?",
        options: [
          { label: "Al Sereno", intent: validTalkA },
          { label: "A quien esté detrás del muro", intent: { id: "o2", kind: "talk", actor: "ana", span: "Llamo", npcId: "queen", dialogueKind: "banter" } },
        ],
      },
    }, /PNJ|presente/i],
    ["closed route", {
      intents: [],
      clarification: {
        seat: "ana", question: "¿Por dónde cruzás?",
        options: [
          { label: "Por el sendero", intent: { id: "o1", kind: "travel", actor: "ana", span: "Voy", routeId: "walk" } },
          { label: "Por el trato", intent: { id: "o2", kind: "travel", actor: "ana", span: "Voy", routeId: "bargain" } },
        ],
      },
    }, /abierto|cerrad/i],
    ["clarification alongside travel for the same seat", {
      intents: [{ id: "go", kind: "travel", actor: "ana", span: "Voy adentro", routeId: "walk" }],
      clarification: {
        seat: "ana", question: "¿A quién le hablás antes?",
        options: [
          { label: "Al Sereno", intent: validTalkA },
          { label: "A Ilse", intent: validTalkB },
        ],
      },
    }, /viaja/i],
  ] as const) {
    await t.test(name, async (t) => {
      const { store, ctx } = setup(t, twoStepKit());
      const events = store.read();
      const state = replay(events, d20Ruleset);
      const model: DmModel = {
        async generate() {
          return { calls: [{ id: "plan", name: "submit_turn_plan", args: badDraft }] };
        },
      };
      await assert.rejects(
        planTurn(model, { runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events, inputs: [{ seat: "ana", text: "Pruebo" }] }),
        pattern,
      );
    });
  }
});

test("move_local approaching a scene feature outside combat succeeds and describes what the hero sees", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "look_lantern", kind: "move_local", actor: "ana", span: "Me agacho a mirar el farol", targetId: "lantern" },
    { id: "look_door", kind: "move_local", actor: "bea", span: "Miro a través de la puerta", targetId: "door" },
  ]);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  const text = renderSceneOutcome(outcome);
  assert.match(text, /Farol del patio/i);
  assert.doesNotMatch(text, /Ahora pueden|encender el farol/i);
  assert.match(text, /Puerta trabada/i);
  assert.doesNotMatch(text, /alcance/i);
});

test("planTurn repairs a clarification turn that drops another seat's independent feature inspection", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const options = [
    { label: "Al Sereno", intent: { id: "o1", kind: "talk" as const, actor: "ana", span: "¿qué hay?", npcId: "guard", dialogueKind: "agenda" as const } },
    { label: "A Ilse", intent: { id: "o2", kind: "talk" as const, actor: "ana", span: "¿qué hay?", npcId: "herbalist", dialogueKind: "agenda" as const } },
  ];
  const model: DmModel = {
    async generate() {
      calls++;
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: calls === 1 ? [] : [
          { id: "inspect", kind: "move_local", actor: "bea", span: "Me agacho a mirar el farol del patio", targetId: "lantern" },
        ],
        dispositions: calls === 1 ? [] : [{ input: 1, span: "¿Qué lo traba?", status: "held", reason: "Primero hay que examinarlo de cerca." }],
        clarification: { seat: "ana", question: "¿A quién le preguntás?", options },
      } }] };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Che, vos, ¿qué hay abajo?" },
      { seat: "bea", text: "Me agacho a mirar el farol del patio. ¿Qué lo traba?" },
    ],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents.length, 1);
  assert.equal(planned.intents[0].actor, "bea");
  assert.equal(planned.intents[0].targetId, "lantern");
  assert.deepEqual(planned.clarification?.readings, ["Al Sereno", "A Ilse"]);
});

test("a clarification reply with trailing text selects the matching reading and validated intent", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const firstIntent: TurnPlanIntent = { id: "o1", kind: "talk", actor: "ana", span: "Hablo con Ilse", npcId: "herbalist", dialogueKind: "answer", clueId: "latch" };
  const secondIntent: TurnPlanIntent = { id: "o2", kind: "talk", actor: "ana", span: "Hablo con Sereno", npcId: "guard", dialogueKind: "agenda" };
  let seenInput: Record<string, unknown> | undefined;
  const model: DmModel = {
    async generate(_system, messages) {
      const payload = JSON.parse((messages[0] as { text: string }).text) as { inputs: Record<string, unknown>[] };
      seenInput = payload.inputs[0];
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents: [firstIntent] } }] };
    },
  };
  await planTurn(model, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state, events,
    inputs: [{ seat: "ana", text: "1) A Ilse, por el pestillo." }],
    clarification: {
      seat: "ana", question: "¿A quién le preguntás?",
      readings: ["A Ilse", "Al Sereno"],
      optionIntents: [firstIntent, secondIntent],
      originalText: "Le pregunto cómo abrir la reja",
      plannedSpans: [],
    },
  });
  const clar = seenInput?.clarification as Record<string, unknown>;
  assert.equal(clar?.selectedReading, "A Ilse");
  assert.deepEqual(clar?.selectedIntent, firstIntent);
});

test("a clarification reply by option label can resolve the original action", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja.";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    ...(inputs[0].text === originalText ? { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } } : { intents: [intent] }),
  }), 1);
  const ana = table.join("Ana");
  table.action(ana, "ask", originalText);
  await table.until(({ turn }) => turn === 2);
  table.action(ana, "choice", "A Ilse");
  await table.until(({ turn }) => turn === 3);
  assert.equal(table.seen.length, 2);
  assert.equal(table.seen[1].inputs[0].clarification?.originalText, originalText);
  assert.equal(table.seen[1].inputs[0].clarification?.selectedReading, "A Ilse");
  assert.ok(table.player(ana).narration.some(({ turn, text }) => turn === 2 && text.includes("Bajo el musgo hay un pestillo")));
});

test("copying the displayed clarification label resolves the action without a hold", async (t) => {
  const originalText = "Le pregunto cómo abrir la reja.";
  const intent = { id: "ask", kind: "talk", actor: "hero_1", span: originalText, npcId: "herbalist",
    dialogueKind: "answer", clueId: "latch" };
  const table = hostedBeats(t, ({ inputs }) => ({
    consumedInputIds: inputs.map(({ id }) => id),
    ...(inputs[0].text === originalText ? { intents: [], clarification: {
      seat: "hero_1", question: "¿A quién le preguntás?",
      options: [{ label: "A Ilse", intent }, { label: "Al Sereno", intent: {
        ...intent, id: "ask_guard", npcId: "guard", dialogueKind: "agenda", clueId: undefined,
      } }],
    } } : { intents: [intent] }),
  }), 1);
  const ana = table.join("Ana");
  table.action(ana, "ask", originalText);
  await table.until(({ turn }) => turn === 2);
  const label = table.player(ana).narration.map(({ text }) => text.match(/1\) (.+?) 2\)/u)?.[1]).find(Boolean);
  assert.equal(label, "A herbolaria");
  await table.restart();
  table.action(ana, "choice", label);
  await table.until(({ turn }) => turn === 3);
  const reply = table.player(ana).narration.filter(({ turn }) => turn === 2).map(({ text }) => text).join(" ");
  assert.match(reply, /Bajo el musgo hay un pestillo/u);
  assert.doesNotMatch(reply, /Me quedó algo pendiente/u);
  assert.equal(table.seen.length, 2);
});

test("check-gated feature transitions are rejected as direct clarification actions and omitted from move_local observation", async (t) => {
  const { store, ctx } = setup(t, checkKit());
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      if (calls === 1) {
        return {
          calls: [{
            id: "plan", name: "submit_turn_plan", args: {
              intents: [],
              clarification: {
                seat: "ana", question: "¿Qué hacés con el farol?",
                options: [
                  { label: "Encender el farol", intent: { id: "o1", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" } },
                  { label: "Salir al camino", intent: { id: "o2", kind: "travel", actor: "ana", span: "Salgo al camino", routeId: "walk" } },
                ],
              },
            },
          }],
        };
      }
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: [{ id: "c1", kind: "check", actor: "ana", span: "Quiero prender el farol", checkId: "trepar" }],
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [{ seat: "ana", text: "Quiero prender el farol" }],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents[0]?.kind, "check");

  const execution = executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: events.at(-1)?.seq ?? 0,
    inputs: [{ seat: "ana", text: "Me acerco al farol a mirarlo" }],
    intents: [{ id: "m1", kind: "move_local", actor: "ana", span: "Me acerco al farol", targetId: "lantern" }],
  }, store, ctx);
  assert.equal(execution.results[0]?.status, "applied");
  assert.doesNotMatch(execution.results[0]?.summary ?? "", /encender el farol/i);
});

test("planTurn rejects flee clarification options targeting unvisited non-travel routes", async (t) => {
  const campaign = kit();
  campaign.kit.topologies[0].routes.push({
    id: "combat_portal", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [],
  });
  const { store, ctx } = setup(t, campaign);
  // Open combat against guard so combat.active is true
  executeTurnPlan({
    runId: ctx.sessionId, turn: 1, sequence: store.read().at(-1)?.seq ?? 0,
    inputs: [{ seat: "ana", text: "Ataco al Sereno" }],
    intents: [{ id: "atk1", kind: "attack", actor: "ana", span: "Ataco al Sereno", targetId: "guard" }],
  }, store, ctx);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      if (calls === 1) {
        return {
          calls: [{
            id: "plan", name: "submit_turn_plan", args: {
              intents: [],
              clarification: {
                seat: "ana", question: "¿Por dónde huís?",
                options: [
                  { label: "Por el portal", intent: { id: "o1", kind: "flee", actor: "ana", span: "Huyo por el portal", exitId: "combat_portal" } },
                  { label: "Por el camino", intent: { id: "o2", kind: "flee", actor: "ana", span: "Huyo por el camino", exitId: "walk" } },
                ],
              },
            },
          }],
        };
      }
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: [{ id: "f1", kind: "flee", actor: "ana", span: "Salgo corriendo de acá", exitId: "walk" }],
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state, events,
    inputs: [{ seat: "ana", text: "Salgo corriendo de acá" }],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents[0]?.exitId, "walk");
});

test("table chatter naming a feature during another seat's clarification is not mistaken for a dropped inspection", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: [],
            dispositions: [{ input: 1, span: "Ojo con el farol del patio, mejor no tocarlo todavía",
              status: "acknowledged", reason: "Por ahora nadie toca el farol." }],
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "Ojo con el farol del patio, mejor no tocarlo todavía" },
    ],
  });
  assert.equal(calls, 1);
  assert.equal(planned.intents.length, 0);
  assert.equal(planned.clarification?.seat, "ana");
});

test("a sheet query for another seat does not mask their dropped independent feature inspection", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      const beaIntents = calls === 1
        ? [{ id: "q1", kind: "query", actor: "bea", span: "¿Cuántos PV tengo?", question: "¿Cuántos PV tengo?" }]
        : [
          { id: "q1", kind: "query", actor: "bea", span: "¿Cuántos PV tengo?", question: "¿Cuántos PV tengo?" },
          { id: "m1", kind: "move_local", actor: "bea", span: "Me acerco al farol del patio a revisarlo", targetId: "lantern" },
        ];
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: beaIntents,
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "¿Cuántos PV tengo? Me acerco al farol del patio a revisarlo" },
    ],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents.length, 2);
  assert.equal(planned.intents[1]?.kind, "move_local");
  assert.equal(planned.intents[1]?.targetId, "lantern");
});

test("a pure rules query naming a feature during another seat's clarification is not flagged as a dropped inspection", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: [
              { id: "q1", kind: "query", actor: "bea", span: "¿Qué dado tiro si fuerzo el farol?", question: "¿Qué dado tiro si fuerzo el farol?" },
            ],
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "¿Qué dado tiro si fuerzo el farol?" },
    ],
  });
  assert.equal(calls, 1);
  assert.equal(planned.intents.length, 1);
  assert.equal(planned.intents[0]?.kind, "query");
});

test("dropped inspection check catches investigo and other exploration verbs", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: calls === 1 ? [] : [
              { id: "m1", kind: "move_local", actor: "bea", span: "Investigo el farol del patio", targetId: "lantern" },
            ],
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "Investigo el farol del patio" },
    ],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents[0]?.actor, "bea");
  assert.equal(planned.intents[0]?.targetId, "lantern");
});

test("dropped inspection phrased as a question is still caught when no query covers it", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: calls === 1 ? [] : [
              { id: "m1", kind: "move_local", actor: "bea", span: "¿Qué veo si me asomo al farol del patio?", targetId: "lantern" },
            ],
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "¿Qué veo si me asomo al farol del patio?" },
    ],
  });
  assert.equal(calls, 2);
  assert.equal(planned.intents[0]?.targetId, "lantern");
});

test("table chatter using paso as a noun next to a feature is not flagged as a dropped inspection", async (t) => {
  const { store, ctx } = setup(t);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  let calls = 0;
  const model: DmModel = {
    async generate() {
      calls++;
      return {
        calls: [{
          id: "plan", name: "submit_turn_plan", args: {
            intents: [],
            dispositions: [{ input: 1, span: "No vayan por el paso junto al farol del patio",
              status: "acknowledged", reason: "Queda hecha la advertencia al grupo." }],
            clarification: {
              seat: "ana", question: "¿A quién le hablás?",
              options: [
                { label: "Al Sereno", intent: { id: "o1", kind: "talk", actor: "ana", span: "Hablo al Sereno", npcId: "guard", dialogueKind: "agenda" } },
                { label: "A Ilse", intent: { id: "o2", kind: "talk", actor: "ana", span: "Hablo a Ilse", npcId: "herbalist", dialogueKind: "agenda" } },
              ],
            },
          },
        }],
      };
    },
  };
  const planned = await planTurn(model, {
    runId: ctx.sessionId, turn: 1, sessionId: ctx.sessionId, state, events,
    inputs: [
      { seat: "ana", text: "Le hablo" },
      { seat: "bea", text: "No vayan por el paso junto al farol del patio" },
    ],
  });
  assert.equal(calls, 1);
  assert.equal(planned.intents.length, 0);
});

test("runtime 2 narration respects hero gender in entangle, partyGenders and checkNarration", (t) => {
  const campaign = loadDemoKitCampaign();
  campaign.kit.topologies[0].entrySceneId = "camara_del_portal";
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  const init = { ...ctx, actor: "setup" };
  store.initialize(campaign, 7, init, { topologyId: campaign.kit.topologies[0].id });
  store.record({ type: "enter_scene", sceneId: "camara_del_portal", cause: { sourceId: "setup" } }, init);
  store.record({ type: "set_sheet", playerId: "mara", sheet: { ...sheet("mara", "Mara"), gender: "femenino" } }, init);
  store.record({ type: "set_sheet", playerId: "ivo", sheet: { ...sheet("ivo", "Ivo"), gender: "masculino" } }, init);
  store.record({ type: "set_sheet", playerId: "noa", sheet: { ...sheet("noa", "Noa"), gender: "neutro" } }, init);

  const syntheticEntangle = (targetId: string, seq: number): Extract<CanonEvent, { type: "boss_tactic_used" }> => ({
    seq, sessionId: ctx.sessionId, actor: "dm", rng: [], type: "boss_tactic_used",
    payload: {
      actorId: "queen", sceneId: "camara_del_portal",
      cue: "La Reina Druida apoya el bastón sobre la runa partida.",
      tactic: "Las raíces se tensan e inmovilizan la zona.",
      effect: { kind: "entangle", targetId },
    },
  });
  const base = store.read();
  const state = replay(base, d20Ruleset);
  const execFor = (seq: number): PlanExecutionResult => ({
    plan: { runId: "run_1", turn: 1, sequence: base.at(-1)!.seq, inputs: [], intents: [] },
    results: [], committedSeqs: [seq], combatSeqs: [seq], directorSeqs: [],
  });

  const maraOutcome = buildSceneOutcome({ events: [...base, syntheticEntangle("mara", 90)], state, sessionId: ctx.sessionId, execution: execFor(90), delivered: [] });
  const entangle = syntheticEntangle("mara", 90);
  const frighten: CanonEvent = { ...entangle, payload: {
    ...entangle.payload, tactic: "Ruge de frente para amedrentar.", effect: { kind: "frighten", targetId: "mara" },
  } };
  const fear = buildSceneOutcome({ events: [...base, frighten], state, sessionId: ctx.sessionId, execution: execFor(90), delivered: [] }).beats[0];
  assert.equal(fear.requiredText, undefined);
  assert.ok(Object.hasOwn(fear, "frightened"));
  assert.match(maraOutcome.beats[0].fact, /Mara queda en el suelo, enredada en las raíces/u);
  assert.doesNotMatch(maraOutcome.beats[0].fact, /enredado/u);
  assert.deepEqual(maraOutcome.partyGenders, { Mara: "femenino", Ivo: "masculino", Noa: "neutro" });

  const ivoOutcome = buildSceneOutcome({ events: [...base, syntheticEntangle("ivo", 91)], state, sessionId: ctx.sessionId, execution: execFor(91), delivered: [] });
  assert.match(ivoOutcome.beats[0].fact, /Ivo queda en el suelo, enredado en las raíces/u);

  const noaOutcome = buildSceneOutcome({ events: [...base, syntheticEntangle("noa", 92)], state, sessionId: ctx.sessionId, execution: execFor(92), delivered: [] });
  assert.match(noaOutcome.beats[0].fact, /Noa queda en el suelo entre las raíces/u);

  const dodgeOutcome = buildSceneOutcome({
    events: [...base, {
      seq: 93, sessionId: ctx.sessionId, actor: "dm", rng: [], type: "rule_resolved",
      payload: { action: "dodge", args: { actorId: "mara" }, outcome: { kind: "dodged", actorId: "mara" } },
    }],
    state, sessionId: ctx.sessionId, execution: execFor(93), delivered: [],
  });
  assert.match(dodgeOutcome.beats[0].fact, /^Mara /u);
  const wrongGender = { ...goodDraft(dodgeOutcome), segments: [{ kind: "narration", text: "Mara adopta una postura defensiva, listo para esquivar." }] };
  assert.notEqual(checkNarration(dodgeOutcome, wrongGender).length, 0);
  const rightGender = { ...goodDraft(dodgeOutcome), segments: [{ kind: "narration", text: "Mara adopta una postura defensiva, lista para esquivar." }] };
  assert.deepEqual(checkNarration(dodgeOutcome, rightGender), []);
});

test("off-turn combat support is rejected as timing without phantom paralysis, and dodge names the hero", (t) => {
  const campaign = loadDemoKitCampaign();
  campaign.kit.topologies[0].entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "atk", kind: "attack", actor: "ana", span: "Ataco a la Reina Druida", targetId: "queen" },
    { id: "supB", kind: "support", actor: "bea", span: "Monto guardia para proteger a Ana", supportAction: "guard", targetId: "ana" },
    { id: "supC", kind: "support", actor: "cai", span: "Monto guardia para proteger a Ana", supportAction: "guard", targetId: "ana" },
  ]);
  const offTurn = execution.results.find(({ intentId, status }) => intentId.startsWith("sup") && status === "rejected");
  assert.ok(offTurn, "at least one off-turn support is rejected");
  assert.equal(offTurn?.rejection?.code, "invalid_timing");
  assert.doesNotMatch(renderSceneOutcome(outcome), /cuerpo.*no.*responde/iu);
  assert.match(renderSceneOutcome(outcome), /Soberana del calabozo del sur se pone en guardia ante el ataque del grupo/u);

  const combat = replay(store.read(), d20Ruleset).sessions.get(ctx.sessionId)?.combat;
  assert.ok(combat?.actor);
  const activeActor = combat!.actor;
  const dodgeTurn = play(store, ctx, 2, [
    { id: "def", kind: "defend", actor: activeActor, span: "Uso Esquivar" },
  ]);
  assert.equal(dodgeTurn.execution.results[0].status, "applied");
  const activeName = replay(store.read(), d20Ruleset).party.get(activeActor)?.sheet.name as string;
  assert.ok(dodgeTurn.outcome.beats.some(({ fact }) => fact.includes(activeName) && /esquivar/iu.test(fact)),
    `expected named dodge beat for ${activeName}, got ${JSON.stringify(dodgeTurn.outcome.beats)}`);
});

test("asking for help in combat answers privately without reopening exploration", async (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 3 },
    { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "guard", initiative: 10 }] }, ctx);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "help", kind: "scene_question", actor: "ana", span: "¿Qué podemos hacer?" },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(outcome.invitation, null);
  const text = renderSceneOutcome(outcome);
  assert.doesNotMatch(text, /Esquivar|Pasar turno/iu);
  assert.doesNotMatch(text, /Sereno|Encender el farol|Sala de cadenas/iu);
  const events = store.read();
  const narration = await narrateTurnOutcome({ async generate() { assert.fail("no public narration needed"); } },
    { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution });
  assert.equal(narration.text, "");
  assert.equal(narration.combatGuidance?.[0].seat, "ana");
  assert.match(narration.combatGuidance?.[0].text ?? "", /Esquivar.*Pasar turno/iu);
});

test("an off-turn combat question privately tells the asking seat to wait", async (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 3 }, { id: "bea", isPlayer: true, agi: 1 },
    { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "bea", initiative: 10 }, { id: "guard", initiative: 5 }],
    resume: { actor: "ana", round: 1 } }, ctx);
  const { execution } = play(store, ctx, 1, [
    { id: "help", kind: "scene_question", actor: "bea", span: "¿Qué puedo hacer?" },
  ]);
  assert.equal(execution.results[0].status, "applied");
  const events = store.read();
  const narration = await narrateTurnOutcome({ async generate() { assert.fail("no public narration needed"); } },
    { events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution });
  assert.equal(narration.text, "");
  assert.deepEqual(narration.combatGuidance, [{ seat: "bea", text: "Todavía no es tu turno en el combate." }]);
});

test("a sealed combat scene answer keeps movement controls private", (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "bea", initiative: 10 }],
    resume: { actor: "ana", round: 1 } }, ctx);
  const control = "Ya usaste tu movimiento en este turno.";
  const sceneFact = "No se ve quién dejó el farol allí.";
  const { execution } = play(store, ctx, 1, [{
    id: "ask", kind: "scene_question", actor: "ana", span: "¿Cómo está el farol y quién lo dejó allí?",
    questionOutcome: { status: "partially_answered", unresolved: `${sceneFact} ${control}` },
  }]);
  const combatGuidance: { seat: string; text: string }[] = [];
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution, delivered: [], combatGuidance });
  assert.doesNotMatch(JSON.stringify(outcome), /Ya usaste/u);
  assert.match(renderSceneOutcome(outcome), /No se ve quién dejó el farol allí/u);
  assert.deepEqual(combatGuidance, [{ seat: "ana", text: control }]);
});

test("combat banter spends the active hero's action and hands off initiative", (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 3 },
    { id: "bea", isPlayer: true, agi: 2 },
    { id: "guard", isPlayer: false, agi: 1, monster: createMonster("E", { id: "guard", name: "Sereno" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "bea", initiative: 15 },
    { id: "guard", initiative: 10 }] }, ctx);
  store.record({ type: "next_turn" }, ctx);
  store.record({ type: "resolve_rule", action: "start_turn", args: { actorId: "ana" } }, ctx);
  const { execution, outcome } = play(store, ctx, 1, [{
    id: "banter", kind: "talk", actor: "ana", span: "Le doy las gracias", npcId: "herbalist", dialogueKind: "banter",
    questionOutcome: { status: "social", reply: "Me alegra poder ayudar." },
  }]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(execution.results[0].spentAction, true);
  assert.equal(replay(store.read(), d20Ruleset).sessions.get(ctx.sessionId)?.combat?.actor, "bea");
  assert.match(renderSceneOutcome(outcome), /«Me alegra poder ayudar\.» —le dice herbolaria a Ana/iu);
  assert.doesNotMatch(renderSceneOutcome(outcome), /Prefiero guardarme eso/iu);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
});

test("stock cues (Ya está acordado, spotlight cue, Recuerdan el trato) do not appear in runtime 2 outcomes", (t) => {
  const campaign = kit();
  campaign.kit.npcs[1].offers.push({ id: "show", terms: "Te muestro el pestillo", cost: "No toques las ramas" });
  campaign.kit.clues[0].prop = { name: "el estuche de hierro", holderNpcId: "herbalist", openable: true, releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [{ id: "deal", kind: "talk", actor: "ana", span: "Acepto", npcId: "herbalist", dialogueKind: "deal", offerId: "show" }]);

  // Redundant acknowledge alongside substantive action by same NPC is suppressed completely
  const combined = play(store, ctx, 2, [
    { id: "ack", kind: "talk", actor: "ana", span: "Como quedamos", npcId: "herbalist", dialogueKind: "acknowledge", offerId: "show" },
    { id: "hand", kind: "handoff", actor: "ana", span: "Pasame el estuche", clueId: "latch", fromId: "herbalist", targetId: "ana" },
  ]);
  assert.doesNotMatch(renderSceneOutcome(combined.outcome), /Ya está acordado/u);

  // Standalone acknowledge never uses literal "Ya está acordado" and does not replay initial offer.seal
  campaign.kit.npcs[1].offers.at(-1)!.seal = "Solo te lo muestro en el patio.";
  const soloAck = play(store, ctx, 3, [
    { id: "ack2", kind: "talk", actor: "ana", span: "¿Sigue en pie?", npcId: "herbalist", dialogueKind: "acknowledge", offerId: "show" },
  ]);
  assert.doesNotMatch(renderSceneOutcome(soloAck.outcome), /Ya está acordado|Solo te lo muestro/u);

  // Acknowledge paired with an unrelated question to the same NPC keeps both beats
  const ackPlusFear = play(store, ctx, 4, [
    { id: "ack3", kind: "talk", actor: "ana", span: "¿Sigue en pie el trato?", npcId: "herbalist", dialogueKind: "acknowledge", offerId: "show" },
    { id: "fear1", kind: "talk", actor: "bea", span: "¿A qué le tenés miedo?", npcId: "herbalist", dialogueKind: "fear" },
  ]);
  assert.equal(ackPlusFear.outcome.beats.length, 2);
  assert.match(ackPlusFear.outcome.beats[0].fact, /Seguimos como quedamos/u);
  assert.match(ackPlusFear.outcome.beats[1].fact, /De eso no quiero hablar/iu);

  // Travel turn: no "Recuerdan el trato" callback, and exploration_turn_completed folds invitedId into invitation instead of spotlight beat
  const travel = play(store, ctx, 5, [
    { id: "w1", kind: "travel", actor: "ana", span: "Cruzamos", routeId: "walk" },
  ]);
  assert.ok(!travel.outcome.callbacks.some(({ fact }) => /Recuerdan el trato/u.test(fact)));

  const directorEvent = store.record({
    type: "complete_exploration_turn", sceneId: "inside", turn: 5, seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [],
  }, ctx);
  assert.equal(directorEvent.type, "exploration_turn_completed");
  assert.ok(directorEvent.payload.invitedId);
  const events = store.read();
  const invitedOutcome = buildSceneOutcome({
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution: { plan: plan(store, 5, []), results: [], committedSeqs: [directorEvent.seq], combatSeqs: [], directorSeqs: [directorEvent.seq] },
    delivered: [],
  });
  assert.ok(!invitedOutcome.beats.some(({ fact }) => /La escena se vuelve hacia|La atención se vuelve hacia/iu.test(fact)));
  assert.equal(invitedOutcome.invitation?.addressedTo, "Bea");
  const stockSpotlight = { ...goodDraft(invitedOutcome), invitation: "La atención se vuelve hacia Bea. ¿Qué hacés?" };
  assert.notEqual(checkNarration(invitedOutcome, stockSpotlight).length, 0);
});

test("Lucho's private goals stay out of narration before and after handing off the sealed tube", (t) => {
  const campaign = loadDemoKitCampaign();
  const flooded = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  const init = { ...ctx, actor: "setup" };
  store.initialize(campaign, 1, init, { topologyId: flooded.id });
  store.record({ type: "enter_scene", sceneId: flooded.entrySceneId, cause: { sourceId: "setup" } }, init);
  store.record({ type: "set_sheet", playerId: "ana", sheet: sheet("ana", "Ana") }, init);
  store.record({ type: "set_sheet", playerId: "bea", sheet: sheet("bea", "Bea") }, init);
  store.record({ type: "set_sheet", playerId: "cai", sheet: sheet("cai", "Caio") }, init);
  // Move from crossroads to boveda_de_raices with Lucho escorting
  play(store, ctx, 1, [
    { id: "d1", kind: "talk", actor: "ana", span: "Te cubrimos hasta la Bóveda", npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
  ]);
  play(store, ctx, 2, [
    { id: "w1", kind: "travel", actor: "ana", span: "Vamos a la Bóveda", routeId: "escoltar_mensajero" },
    { id: "w2", kind: "travel", actor: "bea", span: "Voy", routeId: "escoltar_mensajero" },
    { id: "w3", kind: "travel", actor: "cai", span: "Voy", routeId: "escoltar_mensajero" },
  ]);
  const before = play(store, ctx, 3, [
    { id: "a0", kind: "talk", actor: "ana", span: "¿Qué buscás, Lucho?", npcId: "mensajero", dialogueKind: "agenda" },
  ]);
  assert.match(before.outcome.beats[0].fact, /Prefiero guardarme eso/iu);
  assert.doesNotMatch(before.outcome.beats[0].fact, /Entregar el tubo sellado/iu);

  // Handoff to Mireya
  const handoff = play(store, ctx, 4, [
    { id: "h1", kind: "handoff", actor: "ana", span: "Lucho, entregale el tubo a Mireya", clueId: "carta_de_contencion", fromId: "mensajero", targetId: "vigia" },
  ]);
  assert.equal(handoff.execution.results[0].status, "applied");

  const after = play(store, ctx, 5, [
    { id: "a1", kind: "talk", actor: "ana", span: "Lucho, quedate cerca", npcId: "mensajero", dialogueKind: "agenda" },
  ]);
  assert.doesNotMatch(after.outcome.beats[0].fact, /Entregar el tubo/iu);
  assert.match(after.outcome.beats[0].fact, /Prefiero guardarme eso/iu);
  assert.doesNotMatch(after.outcome.beats[0].fact, /salir vivo|Mireya ya tiene/iu);
  assert.ok(!after.outcome.callbacks.some(({ fact }) => /Entregar el tubo/iu.test(fact)));
});

test("a committed escort crossing is staged before arrival without repeated acknowledgments", (t) => {
  const campaign = loadDemoKitCampaign();
  const { store, ctx } = setup(t, campaign, campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!);
  play(store, ctx, 1, [
    { id: "deal", kind: "talk", actor: "ana", span: "Lucho, te cubrimos hasta la Bóveda", npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
  ]);
  const { outcome } = play(store, ctx, 2, ["ana", "bea", "cai"].flatMap((actor): TurnPlanIntent[] => [
    { id: `ack_${actor}`, kind: "talk", actor, span: "Vamos como quedamos, Lucho", npcId: "mensajero", dialogueKind: "acknowledge", offerId: "paso_del_mensajero" },
    { id: `go_${actor}`, kind: "travel", actor, span: "Voy a la Bóveda", routeId: "escoltar_mensajero" },
  ]));
  const text = renderSceneOutcome(outcome);
  assert.match(text, /pasarela alta.*grupo llega a Bóveda de Raíces junto a el mensajero/isu);
  assert.doesNotMatch(text, /Seguimos como quedamos/u);
});

test("a blocked gate names the current maneuver while keeping the open trail to the Vault", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const travel = ["ana", "bea", "cai"].map((actor): TurnPlanIntent =>
    ({ id: `go_${actor}`, kind: "travel", actor, span: "Voy a la Bóveda por el canal", routeId: "deslizarse_compuerta" }));
  const before = play(store, ctx, 1, [...travel,
    { id: "help", kind: "scene_question", actor: "ana", span: "¿Qué podemos hacer?" },
  ], [], { narration: [{ text: "El sendero va hacia la Bóveda de Raíces." }] });
  assert.match(before.outcome.beats.find(({ kind }) => kind === "rejected")?.requiredText ?? "", /calzar el pasador de bronce/iu);
  assert.deepEqual(before.outcome.invitation?.choices, []);
  const after = play(store, ctx, 2, [
    { id: "pin", kind: "interact", actor: "bea", span: "Calzo el pasador", featureId: "compuerta_lateral", transitionId: "aflojar_pasador" },
    ...travel,
  ]);
  assert.match(renderSceneOutcome(after.outcome), /Bea consigue calzar el pasador.*falta levantar la compuerta/isu);
  assert.match(after.outcome.beats.find(({ kind }) => kind === "rejected")?.requiredText ?? "", /levantar la compuerta sin hacer sonar la cadena/iu);
});

test("Terra receives a structured action refusal, not forced host prose", async (t) => {
  const { store, ctx } = setup(t);
  const { outcome } = play(store, ctx, 1, [
    { id: "plea", kind: "talk", actor: "bea", span: "Te suplico que nos dejes pasar", npcId: "guard", dialogueKind: "plea" },
    { id: "cover", kind: "support", actor: "bea", span: "Cubro a Ana", supportAction: "cover", targetId: "ana" },
  ]);
  const draft = goodDraft(outcome);
  const index = outcome.beats.findIndex(({ kind }) => kind === "rejected");
  draft.segments[index].text = "Bea sigue con el centinela, sin poder cubrir a Ana.";
  const terra = narratorReturning(draft);
  const result = await narrateSceneOutcome(terra.model, outcome, []);
  assert.equal(result.fallback, false);
  const message = terra.seen[0].messages[0];
  assert.ok("text" in message && message.text);
  const beat = JSON.parse(message.text).beats[index];
  assert.deepEqual(beat.rejectedAction, { actor: "Bea", reason: "action_used", declaration: "Cubro a Ana" });
  assert.equal(beat.requiredText, undefined);
  assert.equal(beat.fact, undefined);
});

test("a budget refusal anchors what the hero actually did", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "cover", kind: "support", actor: "bea", span: "Cubro a Ana", supportAction: "cover", targetId: "ana" },
    { id: "light", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  ]);
  assert.equal(execution.results[1].rejection?.code, "action_budget_exhausted");
  assert.equal(outcome.beats[0].confirmedResult, "Bea se queda cubriendo a Ana.");
  const dialogue = play(store, ctx, 2, [
    { id: "threat", kind: "talk", actor: "bea", span: "Dejame pasar o vas a ver", npcId: "guard", dialogueKind: "threat" },
    { id: "light", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
  ]);
  assert.equal(dialogue.execution.results[1].rejection?.code, "action_budget_exhausted");
  assert.equal(dialogue.outcome.beats[0].confirmedResult, "Bea habla con centinela.");
  assert.equal(dialogue.outcome.beats[1].npc?.name, "Centinela");
  const separate = setup(t);
  const cover = play(separate.store, separate.ctx, 1, [
    { id: "plea", kind: "talk", actor: "bea", span: "Te suplico que nos dejes pasar", npcId: "guard", dialogueKind: "plea" },
    { id: "cover", kind: "support", actor: "bea", span: "Cubro a Ana", supportAction: "cover", targetId: "ana" },
  ]);
  const refused = cover.outcome.beats.find(({ kind }) => kind === "rejected");
  assert.match(refused?.fact ?? "", /cubrir a Ana.*se ocupa de lo anterior/u);
  assert.doesNotMatch(renderSceneOutcome(cover.outcome), /no llega a hacer otra cosa/u);
  const draft = goodDraft(cover.outcome);
  const coverLine = draft.segments[cover.outcome.beats.indexOf(refused!)];
  coverLine.text = "Bea sigue con el centinela, sin poder cubrir a Ana.";
  assert.deepEqual(checkNarration(cover.outcome, draft), []);
  coverLine.text = "Bea se pone delante de Ana y la cubre.";
  assert.match(checkNarration(cover.outcome, draft).join(), /no llega a hacer lo segundo/);
});

test("a deal that waits on a refused question is told in the scene, not as an engine step", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const intents: TurnPlanIntent[] = [
    { id: "near", kind: "move_local", actor: "ana", span: "Me acerco al mensajero.", targetId: "mensajero", moveAction: "step" },
    { id: "way", kind: "talk", actor: "ana", span: "Le pregunto por dónde nos puede guiar.", dependsOn: ["near"],
      npcId: "mensajero", dialogueKind: "local_guidance", routeId: "escoltar_mensajero", questionOutcome: { status: "answered" } },
    { id: "deal", kind: "talk", actor: "ana", span: "Le prometo que lo cubriremos hasta la Bóveda.", dependsOn: ["way"],
      npcId: "mensajero", dialogueKind: "deal", offerId: "paso_del_mensajero", escort: true },
  ];
  const execution = executeTurnPlan({ ...plan(store, 1, intents), dispositions: [] }, store, ctx, { manualRolls: false });
  assert.equal(execution.results.find(({ intentId }) => intentId === "way")?.status, "rejected");
  assert.equal(execution.results.find(({ intentId }) => intentId === "deal")?.rejection?.code, "dependency_not_met");
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  const deal = outcome.beats.find(({ ref }) => ref === "r:deal");
  assert.ok(deal, "the deal clause keeps its beat");
  assert.doesNotMatch(deal.fact, /paso (?:anterior|previo)|sin resolver/iu);
  assert.match(deal.fact, /Ana.*mensajero/u);
  assert.deepEqual(checkNarration(outcome, goodDraft(outcome)), []);
});

test("a refused gate maneuver does not hide another hero's conditional crossing", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "lift", kind: "interact", actor: "ana", span: "Levanto la compuerta de servicio",
      featureId: "compuerta_lateral", transitionId: "abrir_compuerta" },
    { id: "cross", kind: "travel", actor: "bea", span: "Si Ana la levanta, cruzo por la compuerta hacia la Bóveda",
      routeId: "deslizarse_compuerta", dependsOn: ["lift"] },
    { id: "help", kind: "scene_question", actor: "ana", span: "¿Qué podemos hacer?" },
  ], [], { narration: [{ text: "El sendero va hacia la Bóveda de Raíces." }] });
  assert.equal(execution.results.find(({ intentId }) => intentId === "lift")?.status, "rejected");
  assert.equal(execution.results.find(({ intentId }) => intentId === "cross")?.rejection?.code, "dependency_not_met");
  assert.equal(outcome.scene?.name, "Encrucijada");
  assert.equal(outcome.beats.find(({ ref }) => ref === "r:lift")?.kind, "rejected");
  const crossing = outcome.beats.find(({ ref }) => ref === "r:cross");
  assert.match(crossing?.fact ?? "", /Bea.*cruce hacia Bóveda de Raíces no se concreta/iu);
  assert.match(crossing?.requiredText ?? "", /falta calzar el pasador de bronce/iu);
  assert.deepEqual(outcome.invitation?.choices, []);
});

test("a shared departure waits for a conditional handoff, even after a promised reply", (t) => {
  const { store, ctx } = setup(t);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "ask", kind: "talk", actor: "ana", npcId: "herbalist",
      span: "Espero a que bajes y nos des la nota.", dialogueKind: "banter",
      questionOutcome: { status: "social", reply: "Enseguida les doy la nota." } },
    { id: "first", kind: "travel", actor: "ana", span: "Y nos vamos todos juntos.", routeId: "walk", sharedDeparture: true },
    { id: "second", kind: "travel", actor: "bea", span: "En cuanto nos dé la nota, nos vamos.",
      routeId: "walk", sharedDeparture: true, dependsOn: ["ask"], departureCondition: [{ kind: "item_received", clueId: "latch" }] },
  ]);
  assert.equal(execution.results.find(({ intentId }) => intentId === "ask")?.status, "applied");
  assert.equal(replay(store.read(), d20Ruleset).sessions.get(ctx.sessionId)?.sceneId, "yard");
  assert.equal(store.read().some(({ type }) => type === "scene_traveled"), false);
  assert.match(renderSceneOutcome(outcome), /Enseguida les doy la nota/u);
});

test("a successful stakes transition satisfies its dependent departure", (t) => {
  const { store, ctx } = setup(t, checkKit());
  const { execution } = play(store, ctx, 1, [
    { id: "light", kind: "check", actor: "ana", span: "Trepo hasta el farol", checkId: "trepar" },
    { id: "walk", kind: "travel", actor: "bea", span: "Con el farol encendido, cruzamos.", routeId: "walk",
      departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "light" }], dependsOn: ["light"] },
  ]);
  assert.equal(store.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  assert.equal(execution.results.find(({ intentId }) => intentId === "walk")?.status, "applied");
});

test("a travel purpose phrased as a question does not block departure", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "travel", actor: "ana", kind: "travel", routeId: "walk",
      span: "Volvamos todos a la Sala de cadenas para ver si nos invita un brindis." },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("a committed farewell and a lit lantern satisfy both prerequisites for departure", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" },
    { id: "bye", kind: "talk", actor: "bea", span: "Hasta luego, Ilse.", npcId: "herbalist", dialogueKind: "farewell" },
    { id: "walk", kind: "travel", actor: "cai", span: "Con el farol encendido y después de despedirnos, cruzamos.",
      routeId: "walk", departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "light" },
        { kind: "act_completed", intentId: "bye" }], dependsOn: ["light", "bye"] },
  ]);
  assert.ok(store.read().some((event) => event.type === "npc_utterance" && event.payload.response?.kind === "farewell"));
  assert.equal(store.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  assert.equal(execution.results.find(({ intentId }) => intentId === "walk")?.status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

for (const earlier of [false, true]) {
  test(`a canonical prop transfer ${earlier ? "from the previous beat" : "in this beat"} satisfies departure without dialogue`, (t) => {
    const campaign = kit();
    campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
      releases: [{ topologyId: "dique", sceneId: "yard" }] };
    campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
      "La herbolaria les entrega una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
    const { store, ctx } = setup(t, campaign);
    const transfer: TurnPlanIntent = { id: "letter", kind: "handoff", actor: "ana", span: "Ilse, pasame la carta sellada.",
      clueId: "latch", fromId: "herbalist", targetId: "ana" };
    const travel: TurnPlanIntent = { id: "walk", kind: "travel", actor: "bea", span: "Con la carta sellada en mano, cruzamos.",
      routeId: "walk", departureCondition: [{ kind: "item_received", clueId: "latch" }], ...(earlier ? {} : { dependsOn: ["letter"] }) };
    const before = play(store, ctx, 1, [{ ...travel, dependsOn: undefined }]);
    assert.equal(before.execution.results[0].rejection?.code, "dependency_not_met");
    if (earlier) play(store, ctx, 2, [transfer]);
    const { execution, outcome } = play(store, ctx, earlier ? 3 : 2, earlier ? [travel] : [transfer, travel]);
    assert.ok(store.read().some(({ type }) => type === "clue_handed_off"));
    assert.ok(store.read().every(({ type }) => type !== "npc_utterance"));
    assert.equal(execution.results.find(({ intentId }) => intentId === "walk")?.status, "applied");
    assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
    const text = renderSceneOutcome(outcome);
    assert.match(text, /El grupo cruza el canal/u);
    assert.match(text, /Mostrásela al guardia/u);
    assert.doesNotMatch(text, /les entrega una carta sellada/u);
  });
}

test("departure as soon as the party receives the letter requires no second act", (t) => {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
    releases: [{ topologyId: "dique", sceneId: "yard" }] };
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria les entrega una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  play(store, ctx, 1, [{ id: "letter", kind: "handoff", actor: "ana", span: "Ilse, pasame la carta sellada.",
    clueId: "latch", fromId: "herbalist", targetId: "ana" }]);
  assert.ok(store.read().some(({ type }) => type === "clue_handed_off"));
  const { execution } = play(store, ctx, 2, [{ id: "walk", kind: "travel", actor: "bea",
    span: "En cuanto nos dé la carta, cruzamos.", routeId: "walk", departureCondition: [{ kind: "item_received", clueId: "latch" }] }]);
  assert.equal(execution.results[0].status, "applied");
});

test("departure after hearing the terms does not require accepting the deal", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "terms", kind: "talk", actor: "ana", span: "¿Qué trato proponés?", npcId: "guard", dialogueKind: "offer", offerId: "proof" },
    { id: "walk", kind: "travel", actor: "bea", span: "En cuanto oigamos tus condiciones, cruzamos.",
      routeId: "walk", departureCondition: [{ kind: "terms_heard", npcId: "guard", offerId: "proof" }], dependsOn: ["terms"] },
  ]);
  assert.ok(store.read().some((event) => event.type === "npc_utterance" && event.payload.response?.kind === "offer"));
  assert.equal(execution.results.find(({ intentId }) => intentId === "walk")?.status, "applied");
});

test("an unconditional companion cannot bypass one of two required stakes changes", (t) => {
  const { store, ctx } = setup(t, checkKit());
  const { execution } = play(store, ctx, 1, [
    { id: "light", kind: "check", actor: "ana", span: "Trepo hasta el farol", checkId: "trepar" },
    { id: "unlock", kind: "check", actor: "bea", span: "Fuerzo el mecanismo", checkId: "forzar" },
    { id: "walk", kind: "travel", actor: "bea", span: "Con el farol encendido y el mecanismo libre, cruzamos.",
      routeId: "walk", sharedDeparture: true,
      departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "light" },
        { kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "unlock" }], dependsOn: ["light", "unlock"] },
    { id: "follow", kind: "travel", actor: "cai", span: "Vamos a la Sala de cadenas.", routeId: "walk", sharedDeparture: true },
  ]);
  assert.equal(store.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "lit");
  assert.equal(execution.results.find(({ intentId }) => intentId === "follow")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
});

test("a conditional departure waits for acceptance, not merely proposed terms", (t) => {
  const { store, ctx } = setup(t);
  const offer: TurnPlanIntent = { id: "terms", kind: "talk", actor: "ana", span: "¿Qué trato proponés?",
    npcId: "guard", dialogueKind: "offer", offerId: "proof" };
  const travel: TurnPlanIntent = { id: "walk", kind: "travel", actor: "bea", span: "Cuando cerremos el trato, cruzamos.",
    routeId: "walk", departureCondition: [{ kind: "deal_accepted", npcId: "guard", offerId: "proof" }], dependsOn: ["terms"] };
  const proposed = play(store, ctx, 1, [offer, travel]).execution;
  assert.ok(store.read().some((event) => event.type === "npc_utterance" && event.payload.response?.kind === "offer"));
  assert.equal(proposed.results.find(({ intentId }) => intentId === "walk")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
  const accepted = play(store, ctx, 2, [{ ...offer, span: "Acepto el trato.", dialogueKind: "deal" }, travel]).execution;
  assert.equal(accepted.results.find(({ intentId }) => intentId === "walk")?.status, "applied");
});

test("a renewed request completes an authored narrative handoff without repeating it on crossing", async (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs.find(({ id }) => id === "herbalist")!;
  npc.answers = [{ id: "constancia", topic: "carta", line: "En cuanto pueda bajar sin peligro, te doy una carta sellada." }];
  const route = campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!;
  route.crossing = "Con la entrada despejada, la herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  const request = (actor: string, span: string): TurnPlanIntent => ({
    id: actor, kind: "talk", actor, span, npcId: "herbalist", dialogueKind: "known", answerId: "constancia",
    questionOutcome: { status: "answered" },
  });
  const first = play(store, ctx, 1, [request("ana", "¿Puede bajar con la carta?")]);
  assert.match(renderSceneOutcome(first.outcome), /sin peligro/u);
  const second = play(store, ctx, 2, [
    request("ana", "¿Podés bajar ahora y darnos la carta?"),
    { ...request("bea", "Tiranos la carta por la ventana."), questionOutcome: {
      status: "partially_answered", unresolved: "No sé si puedo pasarla por la ventana.",
    } },
  ]);
  const text = renderSceneOutcome(second.outcome);
  assert.match(text, /baja y les pone en la mano una carta sellada/u);
  assert.match(text, /ventana/u);
  assert.doesNotMatch(text, /sin peligro|No sé si puedo/u);
  const narration = await narrateSceneOutcome(narratorReturning(goodDraft(second.outcome)).model, second.outcome, []);
  assert.equal(narration.fallback, false);
  assert.match(narration.text, /carta sellada y dice: «Mostrásela al guardia/u);
  assert.equal(store.read().filter(({ type }) => type === "clue_handed_off").length, 0);
  const third = play(store, ctx, 3, ["ana", "bea", "cai"].map((actor) => ({
    id: actor, kind: "travel", actor, span: "Cruzo a la Sala de cadenas.", routeId: "walk",
  })));
  assert.match(renderSceneOutcome(third.outcome), /El grupo cruza el canal/u);
  assert.doesNotMatch(renderSceneOutcome(third.outcome), /carta sellada/u);
});

test("a numbered clarification preserves the authored handoff request when it executes", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "En cuanto pueda bajar sin peligro, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "Con la entrada despejada, la herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  const originalText = "¿Podés bajar ahora y darnos la carta?";
  const selected: TurnPlanIntent = { id: "option", kind: "talk", actor: "ana", span: originalText,
    npcId: "herbalist", dialogueKind: "known", answerId: "constancia" };
  const first = play(store, ctx, 1, [{ ...selected, span: "¿Puede bajar con la carta?" }]);
  assert.match(renderSceneOutcome(first.outcome), /sin peligro/u);

  const planned = await planTurn({
    async generate() {
      return { calls: [{ id: "plan", name: "submit_turn_plan", args: {
        intents: [{ ...selected, span: "1", questionOutcome: { status: "answered" } }],
      } }] };
    },
  }, {
    runId: ctx.sessionId, turn: 2, sessionId: ctx.sessionId, state: store.project(), events: store.read(),
    inputs: [{ seat: "ana", text: "1" }],
    clarification: { seat: "ana", originalText, question: "¿A quién le pedís la carta?",
      readings: ["A la herbolaria", "Al sereno"], plannedSpans: [], optionIntents: [
        selected, { id: "other", kind: "talk", actor: "ana", span: originalText, npcId: "guard", dialogueKind: "agenda" },
      ] },
  });
  executeTurnPlan(planned, store, ctx, { manualRolls: false });
  assert.ok(store.read().some((event) => event.type === "npc_utterance"
    && event.payload.narrativeHandoff?.answerId === "constancia"));
  assert.equal(planned.intents[0].span, originalText);
});

test("an explicit departure with the letter in hand follows its narrative handoff without another declaration", (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  const ask: TurnPlanIntent = { id: "ask", actor: "ana", kind: "talk", npcId: "herbalist",
    dialogueKind: "known", answerId: "constancia", span: "¿Podés bajar ahora y darnos la carta?" };
  for (const turn of [1, 2]) {
    const current = plan(store, turn, [ask]);
    current.inputs[0].text += " Con la carta en mano, vamos a la Sala de cadenas.";
    current.inputs.push({ seat: "bea", text: "Con la carta en mano, vamos a la Sala de cadenas." });
    current.intents.push(...["ana", "bea"].map((actor): TurnPlanIntent => ({
      id: `travel_${actor}`, kind: "travel", actor, span: "Con la carta en mano, vamos a la Sala de cadenas.",
      routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }],
    })));
    const result = executeTurnPlan(current, store, ctx);
    assert.deepEqual(result.results.filter(({ kind }) => kind === "travel").map(({ status }) => status),
      turn === 1 ? ["rejected", "rejected"] : ["applied", "applied"]);
    assert.equal(store.read().filter(({ type }) => type === "scene_traveled").length, turn - 1);
  }
  const events = store.read();
  const handoff = events.find((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff);
  const arrival = events.find(({ type }) => type === "scene_traveled");
  assert.ok(handoff && arrival && handoff.seq < arrival.seq);
});

test("hosted travel consent survives a follow-up that obtains the promised handoff", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const first = "¿Puede bajar con la carta?";
  const followup = "¿Podés bajar ahora y darnos la carta?";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => text === departure ? {
      id: "travel", kind: "travel", actor: seat, span: text, routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }],
    } : {
      id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "known", answerId: "constancia",
    }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.submit(bea, first, "first");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, followup, "followup");
  table.ready(ana, "ready");
  await table.until(({ turn }) => turn >= 3);
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
  } finally {
    canon.close();
  }
  await table.until(({ sceneId }) => sceneId === "inside");
});

test("a departure that waits for its handoff passes the trip's time when the party finally crosses", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const rephrased = "Apenas tengamos la carta, cruzamos.";
  const detour = "Probemos el pasaje tapiado.";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => text === departure || text === rephrased ? {
      id: "travel", kind: "travel", actor: seat, span: text, routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }],
    } : text === detour ? {
      id: "detour", kind: "travel", actor: seat, span: text, routeId: "walled_passage",
    } : {
      id: "ask", kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "known", answerId: "constancia",
    }),
    ...(inputs.some(({ text, carriedOver }) => text === departure && !carriedOver)
      && { tableActions: { passTime: { minutes: 12, reason: "Cruzar el canal" } } }),
    ...(inputs.some(({ text }) => text === detour) && { tableActions: { passTime: { minutes: 30, reason: "El pasaje" } } }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.submit(bea, "¿Puede bajar con la carta?", "first");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, rephrased, "rephrased");
  table.ready(bea, "ready-rephrased");
  await table.until(({ turn }) => turn === 3);
  table.submit(bea, detour, "detour");
  table.ready(ana, "ready-detour");
  await table.until(({ turn }) => turn === 4);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, "¿Podés bajar ahora y darnos la carta?", "followup");
  table.ready(ana, "ready");
  await table.until(({ sceneId }) => sceneId === "inside");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    const events = canon.read();
    assert.deepEqual(events.flatMap((event) => event.type === "time_passed" ? [event.payload.minutes] : []), [12]);
    assert.equal(replay(events, d20Ruleset).sceneWorld!.tables.minute, 12);
  } finally {
    canon.close();
  }
});

async function hostedPropDeparture(t: TestContext, extra: string) {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
    releases: [{ topologyId: "dique", sceneId: "yard" }] };
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria les entrega una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const condition = `Con la carta sellada en mano${extra}`;
  const departure = `${condition}, vamos a la Sala de cadenas.`;
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === departure ? { kind: "travel", routeId: "walk", departureCondition: [{ kind: "item_received", clueId: "latch" },
        ...(extra ? [{ kind: "feature_changed" as const, featureId: "lantern", state: "lit" }] : [])] }
        : { kind: "handoff", clueId: "latch", fromId: "herbalist", targetId: seat }),
    })),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, departure, "departure");
  table.ready(bea, "pass");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(bea, "Ilse, pasame la carta sellada.", "handoff");
  table.ready(ana, "ready");
  await table.until(({ turn }) => turn >= 3);
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
    assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
  } finally {
    canon.close();
  }
  if (extra) {
    await table.until(({ phase }) => phase === "waiting");
    assert.equal(table.state().sceneId, "yard");
  } else {
    await table.until(({ sceneId }) => sceneId === "inside");
  }
}

test("a prop transfer on the follow-up fulfills a hosted standing departure", (t) => hostedPropDeparture(t, ""));
test("a prop transfer cannot fulfill a compound hosted standing departure", (t) =>
  hostedPropDeparture(t, " y el farol encendido"));

for (const dependency of [false, true]) {
  test(dependency ? "a hosted retry cannot discard another traveler's rejected dependency" :
    "standing travel waits for both travelers' separate conditions", async (t) => {
    const campaign = kit();
    campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
      releases: [{ topologyId: "dique", sceneId: "yard" }] };
    if (dependency) {
      const feature = campaign.kit.topologies[0].scenes[0].features.find(({ id }) => id === "lantern")!;
      feature.states.push("ready");
      feature.transitions = [
        { id: "prime", from: "unlit", to: "ready", action: "Preparar el farol" },
        { id: "light", from: "ready", to: "lit", action: "Encender el farol" },
      ];
    }
    const letter = "Con la carta en mano, cruzamos.";
    const lantern = dependency ? "Enciendo el farol. Con la carta en mano, cruzamos." : "Con el farol encendido, cruzamos.";
    const table = hostedBeats(t, ({ inputs }) => ({
      intents: inputs.flatMap(({ seat, text }): TurnPlanIntent[] => {
        const of = { actor: seat, span: text };
        if (text === letter) return [{ ...of, id: "letter-trip", kind: "travel", routeId: "walk", sharedDeparture: true,
          departureCondition: [{ kind: "item_received", clueId: "latch" }] }];
        if (text === lantern) return [
          ...(dependency ? [{ ...of, span: "Enciendo el farol.", id: "light", kind: "interact" as const,
            featureId: "lantern", transitionId: "light" }] : []),
          { ...of, id: "lantern-trip", kind: "travel", routeId: "walk", sharedDeparture: true,
            ...(dependency ? { span: letter, departureCondition: [{ kind: "item_received", clueId: "latch" }], dependsOn: ["light"] }
              : { departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit" }] }) },
        ];
        if (text === "Pasame la carta.") return [{ ...of, id: "transfer", kind: "handoff", clueId: "latch", fromId: "herbalist", targetId: seat }];
        if (text === "Cruzamos.") return [{ ...of, id: "retry", kind: "travel", routeId: "walk" }];
        if (text === "Preparo el farol.") return [{ ...of, id: "prime", kind: "interact", featureId: "lantern", transitionId: "prime" }];
        return [{ ...of, id: "light-now", kind: "interact", featureId: "lantern", transitionId: "light" }];
      }).sort((a, b) => Number(a.kind === "travel") - Number(b.kind === "travel")),
    }), 2, 30_000, undefined, campaign);
    const ana = table.join("Ana");
    const bea = table.join("Bea");
    table.submit(ana, letter, "letter");
    table.submit(bea, lantern, "lantern");
    await table.until(({ turn }) => turn === 2);
    table.submit(ana, "Pasame la carta.", "transfer");
    if (dependency) table.submit(bea, "Cruzamos.", "retry");
    else table.ready(bea, "pass");
    await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
    assert.equal(table.state().sceneId, "yard");
    const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
    try {
      assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
      assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
    } finally {
      canon.close();
    }
    if (dependency) {
      table.ready(ana, "pass-prime");
      table.submit(bea, "Preparo el farol.", "prime");
      await table.until(({ turn, phase }) => turn >= 4 && phase === "waiting");
      assert.equal(table.state().sceneId, "yard");
    }
    table.ready(ana, "pass-light");
    table.submit(bea, "Enciendo el farol.", "light");
    await table.until(({ sceneId }) => sceneId === "inside");
  });
}

test("a rejected explicit travel dependency blocks a companion joining the declared crossing", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol.", featureId: "lantern", transitionId: "missing" },
    { id: "wait", kind: "travel", actor: "ana", span: "Después de encenderlo, cruzamos juntos.",
      routeId: "walk", sharedDeparture: true, dependsOn: ["light"] },
    { id: "follow", kind: "travel", actor: "bea", span: "Cruzamos juntos.", routeId: "walk", sharedDeparture: true },
  ]);
  assert.equal(execution.results.find(({ intentId }) => intentId === "light")?.status, "rejected");
  assert.equal(execution.results.find(({ intentId }) => intentId === "follow")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
});

test("an independent crossing does not fulfill or inherit another traveler's personal condition", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "go", kind: "travel", actor: "ana", span: "Cruzo ahora.", routeId: "walk" },
    { id: "wait", kind: "travel", actor: "bea", span: "Cruzo cuando esté encendido el farol.", routeId: "walk",
      departureCondition: [{ kind: "feature_changed", featureId: "lantern", state: "lit" }] },
  ]);
  assert.equal(execution.results.find(({ intentId }) => intentId === "go")?.status, "applied");
  assert.equal(execution.results.find(({ intentId }) => intentId === "wait")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("an applied scene question is committed departure evidence without a canonical event", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "ask", kind: "scene_question", actor: "ana", span: "¿Qué se ve al otro lado?" },
    { id: "go", kind: "travel", actor: "ana", span: "Después de saberlo, cruzo.", routeId: "walk",
      dependsOn: ["ask"], departureCondition: [{ kind: "act_completed", intentId: "ask" }] },
  ]);
  const question = execution.results.find(({ intentId }) => intentId === "ask");
  assert.equal(question?.status, "applied");
  assert.deepEqual(question.eventSeqs, []);
  assert.ok(question.questionSequence);
  assert.equal(execution.results.find(({ intentId }) => intentId === "go")?.status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("an unknown scene question outcome cannot unlock departure to learn the fact", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "ask", kind: "scene_question", actor: "ana", span: "¿Quién nos espera al otro lado?",
      questionOutcome: { status: "unknown", voice: "narrator", reason: "No se sabe quién los espera." } },
    { id: "go", kind: "travel", actor: "ana", span: "Cruzo cuando sepa quién nos espera.", routeId: "walk",
      dependsOn: ["ask"], departureCondition: [{ kind: "act_completed", intentId: "ask" }] },
  ]);
  const question = execution.results.find(({ intentId }) => intentId === "ask");
  assert.equal(question?.status, "applied");
  assert.deepEqual(question.eventSeqs, []);
  assert.equal(execution.results.find(({ intentId }) => intentId === "go")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
});

test("an unknown scene question outcome still satisfies a sequencing dependency", (t) => {
  const { store, ctx } = setup(t);
  const { execution } = play(store, ctx, 1, [
    { id: "ask", kind: "scene_question", actor: "ana", span: "¿Quién nos espera al otro lado?",
      questionOutcome: { status: "unknown", voice: "narrator", reason: "No se sabe quién los espera." } },
    { id: "go", kind: "travel", actor: "ana", span: "Pregunto y después cruzo.", routeId: "walk", dependsOn: ["ask"] },
  ]);
  const question = execution.results.find(({ intentId }) => intentId === "ask");
  assert.equal(question?.status, "applied");
  assert.deepEqual(question.eventSeqs, []);
  assert.equal(execution.results.find(({ intentId }) => intentId === "go")?.status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("a later eventless answer wakes the pending crossing only for its own question", (t) => {
  const { store, ctx } = setup(t);
  const ask: TurnPlanIntent = { id: "ask", kind: "scene_question", actor: "ana", span: "¿Qué se ve al otro lado?" };
  const original = play(store, ctx, 1, [
    { id: "light", kind: "interact", actor: "ana", span: "Enciendo el farol.", featureId: "lantern", transitionId: "missing" },
    { ...ask, dependsOn: ["light"] },
    { id: "go", kind: "travel", actor: "ana", span: "Después de saberlo, cruzo.", routeId: "walk", dependsOn: ["ask"] },
  ]).execution;
  assert.notEqual(original.results.find(({ intentId }) => intentId === "ask")?.status, "applied");
  const unrelated = play(store, ctx, 2, [{ ...ask, span: "¿Cómo está el farol?" }]).execution;
  const answer = play(store, ctx, 3, [ask]).execution;
  const departures = (entries: PlanExecutionResult[], turn: number) => {
    const state = store.project();
    return completedConditionalDepartures(state, store.read(), ctx.sessionId, entries, { seq: state.seq, turn });
  };
  assert.deepEqual(departures([original, unrelated], 2), []);
  assert.deepEqual(departures([original, unrelated, answer], 3).map(({ routeId }) => routeId), ["walk"]);
  assert.deepEqual(departures([original, unrelated, answer], 4), []);
});

test("a pending shared crossing does not wait for its own follower links after a handoff", async (t) => {
  const campaign = kit();
  campaign.kit.clues[0].prop = { name: "la carta sellada", holderNpcId: "herbalist",
    releases: [{ topologyId: "dique", sceneId: "yard" }] };
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => {
      const base = { actor: seat, span: text };
      if (text === "Pasame la carta.") return { ...base, id: "transfer", kind: "handoff", clueId: "latch",
        fromId: "herbalist", targetId: seat };
      if (text === "Con la carta, cruzamos juntos.") return { ...base, id: "lead", kind: "travel", routeId: "walk",
        sharedDeparture: true, departureCondition: [{ kind: "item_received", clueId: "latch" }] };
      return { ...base, id: "follow", kind: "travel", routeId: "walk", sharedDeparture: true, dependsOn: ["lead"] };
    }),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "Con la carta, cruzamos juntos.", "lead");
  table.submit(bea, "Te sigo.", "follow");
  await table.until(({ turn }) => turn === 2);
  assert.equal(table.state().sceneId, "yard");
  table.submit(ana, "Pasame la carta.", "transfer");
  table.ready(bea, "pass");
  await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some(({ type }) => type === "clue_handed_off"));
    await table.until(({ sceneId }) => sceneId === "inside");
    assert.equal(canon.read().filter(({ type }) => type === "scene_traveled").length, 1);
  } finally {
    canon.close();
  }
});

test("a named prerequisite replaces the same traveler's earlier unnamed act", (t) => {
  const { store, ctx } = setup(t);
  const original = play(store, ctx, 1, [
    { id: "wait", kind: "travel", actor: "ana", span: "Cruzo después de hacer una cosa.", routeId: "walk",
      departureCondition: [{ kind: "act_completed" }] },
  ]).execution;
  const pendingDepartures = [{ plan: original.plan, results: original.results }];
  const retry = executeTurnPlan(plan(store, 2, [
    { id: "retry", kind: "travel", actor: "ana", span: "Cruzo ahora.", routeId: "walk" },
  ]), store, ctx, { manualRolls: false, pendingDepartures });
  assert.equal(retry.results[0].rejection?.code, "dependency_not_met");
  const clarified = executeTurnPlan(plan(store, 3, [
    { id: "bye", kind: "talk", actor: "ana", span: "Hasta luego, Ilse.", npcId: "herbalist", dialogueKind: "farewell" },
    { id: "go", kind: "travel", actor: "ana", span: "Me refería a despedirme y después cruzar.", routeId: "walk",
      departureCondition: [{ kind: "act_completed", intentId: "bye" }], dependsOn: ["bye"] },
  ]), store, ctx, { manualRolls: false, pendingDepartures });
  assert.equal(clarified.results.find(({ intentId }) => intentId === "bye")?.status, "applied");
  assert.equal(clarified.results.find(({ intentId }) => intentId === "go")?.status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("clarifying one of two unnamed departure acts leaves the other required", (t) => {
  const { store, ctx } = setup(t);
  const original = play(store, ctx, 1, [
    { id: "wait", kind: "travel", actor: "ana", span: "Cruzo después de hacer esas dos cosas.", routeId: "walk",
      departureCondition: [{ kind: "act_completed" }, { kind: "act_completed" }] },
  ]).execution;
  const pendingDepartures = [{ plan: original.plan, results: original.results }];
  const goodbye: TurnPlanIntent = { id: "bye", kind: "talk", actor: "ana", span: "Hasta luego, Ilse.",
    npcId: "herbalist", dialogueKind: "farewell" };
  const go: TurnPlanIntent = { id: "go", kind: "travel", actor: "ana", span: "Primero me despido y después cruzo.",
    routeId: "walk", departureCondition: [{ kind: "act_completed", intentId: "bye" }] };
  const partial = executeTurnPlan(plan(store, 2, [goodbye, go]), store, ctx, { manualRolls: false, pendingDepartures });
  assert.equal(partial.results.find(({ intentId }) => intentId === "bye")?.status, "applied");
  assert.equal(partial.results.find(({ intentId }) => intentId === "go")?.rejection?.code, "dependency_not_met");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
});

test("a delivered handoff does not start a departure round while a stay veto remains", async (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const stay = "Me quedo acá.";
  const departure = "Con la carta en mano, vamos a la Sala de cadenas.";
  const table = hostedBeats(t, ({ inputs }) => ({
    declarations: inputs.filter(({ text }) => text === stay).map(({ seat, text }) => ({ actor: seat, kind: "stay", span: text })),
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === stay ? { kind: "stay" }
        : text === departure ? { kind: "travel", routeId: "walk", departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }] }
        : { kind: "talk", npcId: "herbalist", dialogueKind: "known", answerId: "constancia" }),
    })),
  }), 2, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  table.submit(ana, "¿Puede bajar con la carta?", "promise");
  table.submit(bea, stay, "stay");
  await table.until(({ turn }) => turn === 2);
  table.submit(ana, departure, "departure");
  table.ready(bea, "pass-departure");
  await table.until(({ turn }) => turn === 3);
  table.submit(ana, "¿Podés bajar ahora y darnos la carta?", "handoff");
  table.ready(bea, "pass-handoff");
  await table.until(({ turn }) => turn >= 4 && table.state().phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
  } finally {
    canon.close();
  }
  assert.equal(table.state().sceneId, "yard");
  assert.equal(table.state().turn, 4);
});

test("a hosted letter handoff cannot carry travel past a failed stakes prerequisite", async (t) => {
  const campaign = checkKit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const check = "Fuerzo el farol.";
  const departure = "Con la carta en mano y el farol encendido, vamos a la Sala de cadenas.";
  const table = hostedBeats(t, ({ inputs }) => ({
    intents: inputs.map(({ seat, text }): TurnPlanIntent => ({
      id: seat, actor: seat, span: text,
      ...(text === check ? { kind: "check", checkId: "forzar" }
        : text === departure ? { kind: "travel", routeId: "walk", departureCondition: [
          { kind: "item_received", npcId: "herbalist", answerId: "constancia" },
          { kind: "feature_changed", featureId: "lantern", state: "lit", intentId: "hero_3" },
        ], dependsOn: ["hero_3"] }
        : { kind: "talk", npcId: "herbalist", dialogueKind: "known", answerId: "constancia" }),
    })).sort((a, b) => Number(a.kind === "travel") - Number(b.kind === "travel")),
  }), 3, 30_000, undefined, campaign);
  const ana = table.join("Ana");
  const bea = table.join("Bea");
  const cai = table.join("Caio");
  table.submit(ana, departure, "departure");
  table.submit(bea, "¿Puede bajar con la carta?", "promise");
  table.submit(cai, check, "check");
  await table.until(({ turn }) => turn === 2);
  table.ready(ana, "pass-ana");
  table.submit(bea, "¿Podés bajar ahora y darnos la carta?", "handoff");
  table.ready(cai, "pass-cai");
  await table.until(({ turn, phase }) => turn >= 3 && phase === "waiting");
  const canon = new SqliteCanonLog(table.path, d20Ruleset, { readOnly: true });
  try {
    assert.ok(canon.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
    assert.equal(canon.project().sceneWorld?.scenes.get("yard")?.features.get("lantern")?.state, "unlit");
  } finally {
    canon.close();
  }
  assert.equal(table.state().sceneId, "yard");
});

test("an activated fallback can depart with a letter delivered in an earlier beat", (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  const ask: TurnPlanIntent = { id: "ask", actor: "ana", kind: "talk", npcId: "herbalist", dialogueKind: "known",
    answerId: "constancia", span: "¿Podés bajar ahora y darnos la carta?" };
  play(store, ctx, 1, [ask]);
  play(store, ctx, 2, [ask]);
  assert.ok(store.read().some((event) => event.type === "npc_utterance" && event.payload.narrativeHandoff));
  const { execution } = play(store, ctx, 3, [
    { id: "primary", actor: "ana", kind: "travel", routeId: "finish", span: "Voy directo a la salida." },
    { id: "backup", actor: "ana", kind: "travel", routeId: "walk", span: "Si no, con la carta en mano voy a la Sala de cadenas.",
      departureCondition: [{ kind: "item_received", npcId: "herbalist", answerId: "constancia" }], fallbackFor: { intentId: "primary", onRejection: ["route_unavailable"] } },
  ]);
  assert.equal(execution.results.find(({ intentId }) => intentId === "primary")?.rejection?.code, "route_unavailable");
  assert.equal(execution.results.find(({ intentId }) => intentId === "backup")?.status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
});

test("a handoff travel question without an opening question mark is not a declaration", (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  const { store, ctx } = setup(t, campaign);
  const ask: TurnPlanIntent = { id: "ask", actor: "ana", kind: "talk", npcId: "herbalist", dialogueKind: "known",
    answerId: "constancia", span: "¿Podés bajar ahora y darnos la carta?" };
  play(store, ctx, 1, [ask]);
  play(store, ctx, 2, [ask]);
  assert.ok(store.read().some((e) => e.type === "npc_utterance" && e.payload.narrativeHandoff));
  const question = plan(store, 3, []);
  question.inputs = [{ seat: "ana", text: "Con la carta en mano, vamos a la Sala de cadenas?" }];
  executeTurnPlan(question, store, ctx);
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "yard");
});

test("a job return pays once, keeps town open for questions, and lets the party leave again", (t) => {
  const campaign = kit();
  const topology = campaign.kit.topologies[0];
  topology.entrySceneId = "inside";
  topology.scenes = topology.scenes.filter(({ id }) => id !== "end");
  topology.routes = topology.routes.filter(({ id }) => id !== "finish");
  topology.routes.push({ id: "out", from: "inside", to: "yard", method: "travel", requires: [] });
  topology.scenes[0].resolutionRouteId = "fight";
  const fight = topology.routes.find((route) => route.id === "fight");
  assert.ok(fight?.method === "combat");
  fight.npcId = "queen";
  fight.requires.push("walk");
  topology.scenes[0].npcIds.push("queen");
  for (const route of topology.routes.filter(({ id }) => ["fight", "bargain", "search"].includes(id))) {
    route.crossing = "Vuelven con el plano del dique.";
  }
  campaign.kit.npcs[0].answers = [{ id: "flood", topic: "crecida", line: "El agua baja desde el norte." }];
  Object.assign(topology, { openEnded: true, jobRewards: [
    { id: "survey", routeIds: ["fight", "bargain", "search"], npcId: "guard", amount: 25, proof: "el plano del dique" },
  ] });
  const { store, ctx } = setup(t, campaign);
  const travel = (turn: number, routeId: string, span: string) =>
    play(store, ctx, turn, [{ id: "go", kind: "travel", actor: "bea", routeId, span }]);
  assert.equal(travel(1, "out", "Voy al Patio del dique.").execution.results[0].status, "applied");
  play(store, ctx, 2, [{ id: "look", kind: "talk", actor: "bea", npcId: "herbalist", dialogueKind: "answer",
    clueId: "latch", span: "¿Sabés cómo se abre la reja?" }]);
  assert.equal(buildPlanContext(store.project(), store.read(), ctx.sessionId, []).scene?.resolutionRouteId, "search");
  travel(3, "walk", "Vuelvo a la Sala de cadenas.");
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 0);
  travel(4, "out", "Voy al Patio del dique.");
  const { outcome } = travel(5, "search", "Vuelvo a la Sala de cadenas.");
  assert.ok(outcome.invitation);
  assert.match(renderSceneOutcome(outcome), /25 po/u);
  const { outcome: answer } = play(store, ctx, 6, [
    { id: "question", actor: "bea", kind: "talk", npcId: "guard", dialogueKind: "known",
      answerId: "flood", span: "¿De dónde viene la crecida?" },
  ]);
  assert.match(renderSceneOutcome(answer), /El agua baja desde el norte/u);
  assert.equal(travel(7, "out", "Voy al Patio del dique.").execution.results[0].status, "applied");
  travel(8, "search", "Vuelvo a la Sala de cadenas.");
  assert.equal(store.read().filter(({ type }) => type === "quest_set").length, 1);
  assert.deepEqual([...store.project().party.values()].map(({ inventory }) => inventory.get("coins")), [8, 9, 8]);
});

test("jobs finished through their deals pay when the party reaches the payer by a plain road", (t) => {
  const campaign = kit();
  const topology = campaign.kit.topologies[0];
  topology.scenes = topology.scenes.filter(({ id }) => id !== "end");
  topology.routes = topology.routes.filter(({ id }) => id !== "finish");
  topology.routes.push({ id: "back", from: "inside", to: "yard", method: "travel", requires: [] },
    { id: "trade", from: "yard", to: "inside", method: "social", npcId: "herbalist", offerId: "moss", requires: [] });
  topology.scenes.find(({ id }) => id === "inside")!.npcIds.push("queen");
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.offers.push({ id: "moss", terms: "Juntar musgo del dique", cost: "Una hora" });
  for (const route of topology.routes.filter(({ id }) => ["fight", "bargain", "search", "trade"].includes(id))) {
    route.crossing = "Vuelven con el plano del dique.";
  }
  Object.assign(topology, { openEnded: true, jobRewards: [
    { id: "survey", routeIds: ["fight", "bargain", "search"], npcId: "queen", amount: 25, proof: "el plano del dique" },
    { id: "moss", routeIds: ["trade"], npcId: "queen", amount: 10, proof: "el musgo" },
  ] });
  const { store, ctx } = setup(t, campaign);
  const paid = () => store.read().filter((event) => event.type === "quest_set" && event.payload.questId.startsWith("job_reward_"));
  const travel = (turn: number, routeId: string) =>
    play(store, ctx, turn, [{ id: "go", kind: "travel", actor: "bea", routeId, span: "Vamos." }]);
  travel(1, "walk");
  assert.equal(paid().length, 0, "walking in without finishing the job pays nothing");
  travel(2, "back");
  play(store, ctx, 3, [
    { id: "d1", kind: "talk", actor: "ana", span: "Acepto el trato", npcId: "guard", dialogueKind: "deal", offerId: "proof" },
  ]);
  play(store, ctx, 4, [
    { id: "d2", kind: "talk", actor: "cai", span: "Trato hecho", npcId: "herbalist", dialogueKind: "deal", offerId: "moss" },
  ]);
  const { outcome } = travel(5, "walk");
  assert.deepEqual(paid().map((event) => event.type === "quest_set" && event.payload.questId), ["job_reward_survey", "job_reward_moss"]);
  assert.match(renderSceneOutcome(outcome), /el plano del dique.*25 po/u);
  assert.match(renderSceneOutcome(outcome), /el musgo.*10 po/u);
  assert.deepEqual([...store.project().party.values()].map(({ inventory }) => inventory.get("coins")), [11, 13, 11]);
  travel(6, "back");
  travel(7, "walk");
  assert.equal(paid().length, 2, "each job pays once");
});

test("a crossing narrates its committed action and host-inserted dialogue without allowing invented lines", async (t) => {
  const campaign = kit();
  const action = "La guardiana levanta el rastrillo:";
  const quote = "Pisen las tablas secas.";
  const crossing = `${action} «${quote}» El grupo cruza por el puente.`;
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing = crossing;
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "go", kind: "travel", actor: "ana", routeId: "walk", span: "Vamos a la Sala de cadenas." },
  ]);
  const draft = goodDraft(outcome);
  draft.invitation = outcome.invitation?.question ?? null;
  assert.deepEqual(checkNarration(outcome, draft), []);
  const { model } = narratorReturning(draft);
  const narration = await narrateSceneOutcome(model, outcome, []);
  assert.equal(narration.fallback, false);
  assert.ok(narration.text.includes(crossing));
  assert.ok(renderSceneOutcome(outcome).includes(crossing));
  const sealed = outcome.beats.findIndex((beat) => beat.quote === quote);
  assert.equal(outcome.beats[sealed].kind, "utterance");
  assert.equal(outcome.beats[sealed - 1].confirmedResult, action);
  draft.segments[sealed] = { kind: "narration", text: "«El puente está cerrado.»" };
  assert.match(checkNarration(outcome, draft).join(), /réplica sellada/u);
  draft.segments[sealed - 1] = { kind: "narration", text: `${action} «El puente está cerrado.»` };
  assert.match(checkNarration(outcome, draft).join(), /no escribas diálogo/u);
});

for (const [shape, crossing] of [
  ["dash attribution", "La guardiana levanta el rastrillo. —Dice ella—: «Pisen las tablas secas.»"],
  ["dash dialogue", "—Pisen las tablas secas —dice la guardiana. El grupo cruza por el puente."],
  ["repeated words", "La guardiana señala las tablas secas: «Las tablas secas». El grupo cruza por el puente."],
  ["bracketed route text", "La guardiana señala el cartel [Paso libre]: «Pisen las tablas secas». El grupo cruza por el puente."],
]) {
  test(`an exact authored crossing with ${shape} passes without allowing new dialogue`, async (t) => {
    const campaign = kit();
    campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing = crossing;
    const { store, ctx } = setup(t, campaign);
    const { outcome } = play(store, ctx, 1, [
      { id: "go", kind: "travel", actor: "ana", routeId: "walk", span: "Vamos a la Sala de cadenas." },
    ]);
    const draft = goodDraft(outcome);
    draft.invitation = outcome.invitation?.question ?? null;
    assert.deepEqual(checkNarration(outcome, draft), []);
    const narration = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
    assert.equal(narration.fallback, false);
    assert.ok(narration.text.includes(crossing));
    draft.segments[0].text += " —Pero ya es tarde.";
    assert.match(checkNarration(outcome, draft).join(), /no escribas diálogo/u);
  });
}

test("crossing audio keeps sentence punctuation outside the closing quotation mark", async (t) => {
  const campaign = kit();
  const crossing = "La guardiana señala las tablas: «Pisen las secas». El grupo cruza por el puente.";
  campaign.kit.topologies[0].routes.find(({ id }) => id === "walk")!.crossing = crossing;
  const { store, ctx } = setup(t, campaign);
  const { outcome } = play(store, ctx, 1, [
    { id: "go", kind: "travel", actor: "ana", routeId: "walk", span: "Vamos a la Sala de cadenas." },
  ]);
  const draft = goodDraft(outcome);
  draft.invitation = outcome.invitation?.question ?? null;
  const narration = await narrateSceneOutcome(narratorReturning(draft).model, outcome, []);
  assert.equal(narration.fallback, false);
  assert.ok(narration.text.includes(crossing));
  assert.match(narration.speech?.map(({ text }) => text).join(" ") ?? "", /Pisen las secas\. El grupo cruza por el puente\./u);
});

test("runtime 2 retries a rejected crossing draft after restart without paying the travel reward twice", async (t) => {
  const campaign = kit();
  const topology = campaign.kit.topologies[0];
  const quote = "El puente es suyo.";
  topology.routes.find(({ id }) => id === "walk")!.crossing =
    `La guardiana baja las cadenas: «${quote}». El paso queda abierto.`;
  topology.openEnded = true;
  topology.jobRewards = [{ id: "survey", routeIds: ["walk"], npcId: "guard", amount: 24, proof: "el mapa del canal" }];
  const dir = mkdtempSync(join(tmpdir(), "astarion-crossing-retry-"));
  const path = join(dir, "game.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audit: Record<string, unknown>[] = [];
  let reject = true;
  let planCalls = 0;
  const model: DmModel = {
    async generate(_system, messages, tools) {
      const payload = JSON.parse((messages[0] as { text: string }).text);
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        planCalls++;
        const inputs = payload.inputs as { seat: string; text: string }[];
        const intents = inputs.map(({ seat, text }, i): TurnPlanIntent => ({
          id: `go${i}`, kind: "travel", actor: seat, span: text, routeId: "walk", sharedDeparture: true,
        }));
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      if (!payload.beats) return { text: "" };
      const draft = goodDraft(payload);
      draft.callback = null;
      if (payload.invitation?.destination) draft.invitation = payload.invitation.question;
      if (reject) draft.segments[0] = { kind: "narration", text: "«El puente se rompió.»" };
      return { text: JSON.stringify(draft) };
    },
  };
  const host = { strictNarration: true };
  let game = new MultiplayerGame(model, "crossing-retry", path, (event) => audit.push(event), {
    size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2, seed: 7, kitCampaign: campaign,
  }, host);
  const state = () => game.state(0, 0, 0, null);
  const until = async (phase: "retryable" | "waiting", turn: number) => {
    for (let i = 0; i < 300; i++) {
      const current = state();
      if (current.phase === phase && current.turn === turn) return current;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`Expected turn ${turn} to be ${phase}; got turn ${state().turn} ${state().phase}`);
  };
  const travelAndReward = () => {
    const store = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
    try {
      return store.read().filter((event) => event.type === "scene_traveled"
        || (event.type === "inventory_set" && event.payload.itemId === "coins")
        || (event.type === "quest_set" && event.payload.questId === "job_reward_survey"));
    } finally { store.close(); }
  };
  try {
    const ana = game.join("Ana", "guerrero");
    const bea = game.join("Bea", "sanador");
    const openingCursor = state().cursor;
    game.submit(ana.token, 1, "Cruzamos juntos a la Sala de cadenas.");
    game.submit(bea.token, 1, "Cruzo con Ana a la Sala de cadenas.");
    const paused = await until("retryable", 1);
    assert.equal(paused.paused, true);
    assert.equal(paused.sceneId, "inside");
    assert.ok(!paused.narration.some(({ kind, cursor }) => kind === "dm" && cursor > openingCursor));
    assert.ok(audit.some(({ event }) => event === "narration_fallback"));
    const before = travelAndReward();
    assert.deepEqual(before.map(({ type }) => type), ["scene_traveled", "inventory_set", "inventory_set", "quest_set"]);
    await game.close();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT json_type(journal, '$.narrationPending') AS pending FROM turn_journal WHERE turn = 1")
        .get()?.pending, "object");
    } finally { db.close(); }
    const committedPlanCalls = planCalls;
    reject = false;
    game = new MultiplayerGame(model, "crossing-retry", path, (event) => audit.push(event), undefined, host);
    game.setPaused(false);
    game.retry(ana.token, 1);
    const resumed = await until("waiting", 2);
    const published = resumed.narration.filter(({ kind, turn, cursor }) => kind === "dm" && turn === 1 && cursor > openingCursor);
    assert.equal(published.length, 1);
    assert.ok(published[0].text.includes(`«${quote}».`));
    assert.match(published[0].text, /24 po/u);
    assert.equal(planCalls, committedPlanCalls);
    assert.deepEqual(travelAndReward(), before);
  } finally { await game.close(); }
});

test("a legal terminal crossing without proof does not award coins", (t) => {
  const campaign = kit();
  const topology = campaign.kit.topologies[0];
  topology.scenes.find(({ id }) => id === "inside")!.terminal = true;
  topology.scenes = topology.scenes.filter(({ id }) => id !== "end");
  topology.routes = topology.routes.filter(({ id }) => id !== "finish");
  campaign.kit.objectives[0].routeIds.push("walk");
  const { store, ctx } = setup(t, campaign);
  const { execution } = play(store, ctx, 1, [
    { id: "go", actor: "ana", kind: "travel", routeId: "walk", span: "Vamos a la Sala de cadenas." },
  ]);
  assert.equal(execution.results[0].status, "applied");
  assert.equal(store.project().sessions.get(ctx.sessionId)?.sceneId, "inside");
  const config = { fromSceneId: "yard", sceneId: "inside", npcId: "guard", recipientTitle: "el centinela", presenterId: "ana", amount: 25 };
  assert.deepEqual(terminalRewardCommands(config, store.project(), ctx.sessionId, store.read(), execution.plan.sequence), []);
});

test("a terminal reward consumes the narrative proof once and credits the presenter the remainder", (t) => {
  const campaign = kit();
  campaign.kit.npcs.find(({ id }) => id === "herbalist")!.answers = [
    { id: "constancia", topic: "carta", line: "Cuando pueda bajar, te doy una carta sellada." },
  ];
  const topology = campaign.kit.topologies[0];
  topology.scenes.find(({ id }) => id === "inside")!.terminal = true;
  topology.scenes = topology.scenes.filter(({ id }) => id !== "end");
  topology.routes = topology.routes.filter(({ id }) => id !== "finish");
  topology.routes.find(({ id }) => id === "walk")!.crossing =
    "La herbolaria baja y les pone en la mano una carta sellada: «Mostrásela al guardia». El grupo cruza el canal.";
  campaign.kit.objectives[0].routeIds.push("walk");
  const { store, ctx } = setup(t, campaign);
  const ask: TurnPlanIntent = { id: "ask", actor: "ana", kind: "talk", npcId: "herbalist", dialogueKind: "known",
    answerId: "constancia", span: "¿Podés bajar ahora y darnos la carta?" };
  play(store, ctx, 1, [ask]);
  play(store, ctx, 2, [ask]);
  const { execution } = play(store, ctx, 3, [
    { id: "go", actor: "ana", kind: "travel", routeId: "walk", span: "Vamos a la Sala de cadenas." },
  ]);
  const config = { fromSceneId: "yard", sceneId: "inside", npcId: "guard", recipientTitle: "el centinela", presenterId: "bea", amount: 25 };
  const reward = () => terminalRewardCommands(config, store.project(), ctx.sessionId, store.read(), execution.plan.sequence);
  const commands = reward();
  assert.equal(commands.length, 4);
  execution.committedSeqs.push(...commands.map((command) => store.record(command, ctx).seq));
  assert.deepEqual(reward(), []);
  assert.deepEqual([...store.project().party].map(([id, player]) => [id, player.inventory.get("coins")]),
    [["ana", 8], ["bea", 9], ["cai", 8]]);
  const outcome = buildSceneOutcome({ events: store.read(), state: store.project(), sessionId: ctx.sessionId, execution, delivered: [] });
  const rendered = renderSceneOutcome(outcome);
  assert.match(rendered, /Bea le entrega la nota firmada al centinela.*25 po: 8 po para cada integrante y 1 po más para Bea/u);
  assert.equal(rendered.match(/25 po/gu)?.length, 1);
});

for (const { openRoute, obstacle } of [
  { openRoute: false, obstacle: "falta acordar el salvoconducto con centinela para llegar a Sala de cadenas" },
  { openRoute: true, obstacle: "falta acordar el salvoconducto con centinela para cruzar con su escolta" },
]) {
  test(`a handed-off prop does not hide the missing safe conduct (${openRoute ? "open alternate route" : "no open route"})`, (t) => {
    const campaign = kit();
    const topology = campaign.kit.topologies[0];
    if (!openRoute) topology.routes = topology.routes.filter(({ id }) => id !== "walk");
    campaign.kit.clues[0].prop = { name: "el estuche de hierro", holderNpcId: "herbalist", openable: true, releases: [{ topologyId: "dique", sceneId: "yard" }] };
    const { store, ctx } = setup(t, campaign);
    const { execution, outcome } = play(store, ctx, 1, [
      { id: "cover", kind: "support", actor: "ana", span: "Cubro a Bea", supportAction: "cover", targetId: "bea" },
      { id: "handoff", kind: "handoff", actor: "bea", span: "Ilse, entregale el estuche al Sereno", clueId: "latch", fromId: "herbalist", targetId: "guard" },
      { id: "deal", kind: "talk", actor: "ana", span: "Sereno, danos salvoconducto", npcId: "guard", dialogueKind: "deal", offerId: "proof" },
      { id: "help", kind: "scene_question", actor: "cai", span: "¿Qué podemos hacer?" },
      ...["bea", "cai"].map((actor): TurnPlanIntent => (
        { id: `go_${actor}`, kind: "travel", actor, span: "Voy si nos da paso", routeId: "bargain", dependsOn: ["deal"] }
      )),
    ], [], { narration: [{ text: "Este paso lleva a la Sala de cadenas." }] });
    assert.equal(execution.results.find(({ intentId }) => intentId === "go_bea")?.rejection?.code, "dependency_not_met");
    assert.equal(outcome.beats.find(({ ref }) => ref === "r:go_bea")?.requiredText, obstacle);
    assert.deepEqual(outcome.invitation?.choices, []);
    const text = renderSceneOutcome(outcome);
    assert.ok(text.includes("Herbolaria le entrega el estuche de hierro a centinela"));
    assert.ok(text.includes(obstacle));
    assert.doesNotMatch(text, /queda en el aire/u);
  });
}

test("a party wipe closes the outcome even though the scene has open exits", (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "start_combat", order: ["ana", "bea", "cai"].map((id) => ({ id, initiative: 10 })) }, ctx);
  for (const id of ["ana", "bea", "cai"]) {
    store.record({ type: "set_sheet", playerId: id, sheet: { ...sheet(id, id), hp: 0, caido: true } }, ctx);
  }
  const ending = store.record({ type: "end_combat", reason: "party_defeated" }, ctx);
  const events = store.read();
  const outcome = buildSceneOutcome({
    events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution: { plan: plan(store, 1, []), results: [], committedSeqs: [ending.seq], combatSeqs: [ending.seq] },
    delivered: [],
  });
  assert.equal(outcome.invitation, null);
  assert.equal(outcome.callbacks.length, 0);
  assert.match(renderSceneOutcome(outcome), /el grupo cae\.$/u);
  assert.notDeepEqual(checkNarration(outcome, { ...goodDraft(outcome), invitation: "¿A dónde van ahora?" }), []);
});

test("victory keeps XP out of the story and returns the decision to the party", (t) => {
  const { store, ctx } = setup(t);
  const actionPlan = plan(store, 1, []);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] }, ctx);
  const xp = store.record({ type: "grant_xp", playerId: "ana", amount: 25 }, ctx);
  const victory = store.record({ type: "end_combat", reason: "party_won" }, ctx);
  const director = store.record({ type: "complete_exploration_turn", sceneId: replay(store.read(), d20Ruleset).sessions.get(ctx.sessionId)!.sceneId!,
    turn: 1, seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [] }, ctx);
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
    execution: { plan: actionPlan, results: [], committedSeqs: [xp.seq, victory.seq], combatSeqs: [xp.seq, victory.seq], directorSeqs: [director.seq] },
    delivered: [] });
  assert.equal(outcome.invitation?.addressedTo, undefined);
  assert.doesNotMatch(renderSceneOutcome(outcome), /\bXP\b|el combate termina/iu);
  assert.match(renderSceneOutcome(outcome), /¿Qué hacen ahora\?/u);
  const draft = goodDraft(outcome);
  draft.invitation = "Ana, ¿seguís hacia el camino?";
  assert.notDeepEqual(checkNarration(outcome, draft), []);
  draft.invitation = "¿Qué hacen ahora?";
  draft.segments[0] = { kind: "narration", text: "Desde donde estás no se distingue si sigue en pie." };
  assert.notDeepEqual(checkNarration(outcome, draft), []);
});

test("the first exploration turn after victory closes to the party", (t) => {
  const { store, ctx } = setup(t);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 12 }, { id: "guard", initiative: 10 }] }, ctx);
  store.record({ type: "change_npc_disposition", sceneId: "yard", npcId: "guard", disposition: "defeated",
    cause: { sourceId: "ana" } }, ctx);
  store.record({ type: "end_combat", reason: "party_won" }, ctx);
  const { outcome } = play(store, ctx, 2, []);
  assert.equal(outcome.afterVictory, true);
  assert.equal(outcome.invitation?.question, "¿Qué hacen ahora?");
});

test("reading the South Marker says what its trail marks show, and the table can ask again", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const question = (turn: number, seq: number) => {
    return renderSceneOutcome(play(store, ctx, turn, [
      { id: "question", kind: "scene_question", actor: "bea", span: "¿Qué dicen las marcas del sendero?",
        findingRef: `${seq}:hito_del_sur:despejar_hito` },
    ]).outcome);
  };
  assert.match(question(1, store.read().at(-1)!.seq + 1), /no alcanza para saberlo/iu);
  const { execution, outcome } = play(store, ctx, 2, [
    { id: "read", kind: "interact", actor: "ana", span: "Aparto la corteza del hito para leer las marcas",
      featureId: "hito_del_sur", transitionId: "despejar_hito" },
  ]);
  const finding = /Las marcas indican que el sendero baja hacia la Bóveda de Raíces/iu;
  assert.match(renderSceneOutcome(outcome), finding);
  assert.match(question(3, execution.results[0].eventSeqs[0]), finding);
});

test("an earned finding stays public even when its text overlaps private NPC motivations", async (t) => {
  const campaign = kit();
  const npc = campaign.kit.npcs[0];
  npc.fear = "La sombra del puente";
  npc.want = "Encontrar la llave azul";
  const finding = "La sombra del puente indica dónde encontrar la llave azul.";
  campaign.kit.topologies[0].scenes[0].features[0].transitions![0].finding = finding;
  const { store, ctx } = setup(t, campaign);
  const { execution, outcome } = play(store, ctx, 1, [firstTurn[0]]);
  const events = store.read();
  const state = replay(events, d20Ruleset);
  const knowledge = tableKnowledge(state, ctx.sessionId);
  const [earned] = committedFindings(state, events, ctx.sessionId, state.seq);
  assert.equal(publicFinding(earned?.fact, knowledge), finding);
  assert.equal(publicFinding(undefined, knowledge), undefined);
  assert.equal(publicFinding(SECRET, knowledge), undefined);
  assert.equal(knowledge.isPublicTranscriptText(npc.fear), false);
  assert.equal(knowledge.isPublicTranscriptText(npc.want), false);
  assert.ok(renderSceneOutcome(outcome).includes(finding));

  const good = goodDraft(outcome);
  const bad = structuredClone(good);
  const otherBeat = bad.segments.find(({ text }) => text && !text.includes(finding));
  assert.ok(otherBeat);
  otherBeat.text += ` ${npc.fear}.`;
  const narrator = narratorReturning(bad, good);
  const narration = await narrateTurnOutcome(narrator.model, { events, state, sessionId: ctx.sessionId, execution });
  assert.equal(narrator.seen.length, 2);
  assert.equal(narration.fallback, false);
  assert.ok(narration.text.includes(finding));

  const followUp = play(store, ctx, 2, [
    { id: "question", kind: "scene_question", actor: "bea", span: "¿Qué vemos al encender el farol?", findingRef: earned.ref },
  ]);
  assert.ok(renderSceneOutcome(followUp.outcome).includes(finding));
});

test("a question can refer to another hero's successful read in the same turn", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const question = { id: "ask", kind: "scene_question", actor: "bea", span: "¿Qué dicen las marcas del sendero?",
    findingFromIntentId: "read" } as const;
  const read = { id: "read", kind: "interact", actor: "ana", span: "Aparto la corteza del hito para leer las marcas",
    featureId: "hito_del_sur", transitionId: "despejar_hito" } as const;
  const { intents } = turnPlanDraftSchema.parse({ intents: [question, read] });
  const { execution, outcome } = play(store, ctx, 1, intents);
  assert.deepEqual(execution.results.map(({ status }) => status), ["applied", "applied"]);
  const narration = renderSceneOutcome(outcome);
  assert.equal(narration.match(/Las marcas indican que el sendero baja hacia la Bóveda de Raíces/giu)?.length, 1);
  assert.doesNotMatch(narration, /no hay indicios/iu);
});

test("a question about a same-turn reread still reveals the known marker finding", (t) => {
  const { store, ctx } = setup(t, loadDemoKitCampaign());
  const read = { id: "read", kind: "interact", actor: "ana", span: "Aparto la corteza del hito para leer las marcas",
    featureId: "hito_del_sur", transitionId: "despejar_hito" } as const;
  const first = play(store, ctx, 1, [read]);
  assert.equal(first.execution.results[0].status, "applied");
  const { intents } = turnPlanDraftSchema.parse({ intents: [read,
    { id: "ask", kind: "scene_question", actor: "ana", span: "¿Qué dicen las marcas del sendero?", findingFromIntentId: "read" },
  ] });
  const { execution, outcome } = play(store, ctx, 2, intents);
  assert.equal(execution.results[0].rejection?.code, "already_resolved");
  assert.deepEqual(execution.results[0].eventSeqs, []);
  assert.equal(execution.results[1].status, "applied");
  const narration = renderSceneOutcome(outcome);
  assert.match(narration, /Las marcas indican que el sendero baja hacia la Bóveda de Raíces/iu);
  assert.doesNotMatch(narration, /no hay indicios/iu);
});

for (const face of [2, 16]) {
  test(`the black-roots recall makes its canonical lore public only on success (d20=${face})`, (t) => {
    const campaign = loadDemoKitCampaign();
    const dry = campaign.kit.topologies[0];
    dry.entrySceneId = "boveda_de_raices";
    const { store, ctx } = setup(t, campaign, dry);
    const proposal = plan(store, 1, [
      { id: "recall", kind: "improvise", actor: "ana", span: "Intento recordar algo sobre las raíces negras", recallId: "raices_negras" },
    ]);
    const finding = /se tensan al compás del pulso del portal/iu;
    const context = () => {
      const events = store.read();
      return buildPlanContext(replay(events), events, ctx.sessionId, proposal.inputs).scene;
    };
    assert.deepEqual(context()?.recalls, [{ id: "raices_negras", subject: "Recordar saber arcano sobre las raíces negras" }]);
    assert.doesNotMatch(JSON.stringify(context()), finding);
    const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
    assert.ok(pending.pendingRoll);
    assert.doesNotMatch(JSON.stringify(context()), finding);
    const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
      resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [face] } } });
    const events = store.read();
    const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
    const resolved = events.filter(({ type }) => type === "rule_resolved").at(-1)!;
    const answer = play(store, ctx, 2, [
      { id: "question", kind: "scene_question", actor: "bea", span: "¿Qué recordó Ana sobre las raíces?",
        findingRef: `${resolved.seq}:recall` },
    ]);
    assert.equal(answer.execution.results[0].spentAction, false);
    assert.equal(answer.execution.results[0].eventSeqs.length, 0);
    if (face === 16) {
      assert.match(renderSceneOutcome(outcome), finding);
      assert.match(renderSceneOutcome(answer.outcome), finding);
      assert.match(JSON.stringify(context()?.knownFindings), finding);
    } else {
      assert.doesNotMatch(renderSceneOutcome(outcome), finding);
      assert.match(renderSceneOutcome(answer.outcome), /no alcanza para saberlo/iu);
      assert.deepEqual(context()?.knownFindings, []);
    }
  });
}

for (const face of [2, 16]) {
  test(`a passed Identify on a creature tells the table its name and a concrete fact; a failed one tells neither (d20=${face})`, (t) => {
    const campaign = kit();
    const creature = campaign.kit.npcs[0];
    creature.name = "Babosa de turba";
    const { store, ctx } = setup(t, campaign);
    const fact = "Es una babosa de turba: la sal la hace retroceder";
    const withheld = () => withheldNames(replay(store.read(), d20Ruleset), ctx.sessionId).includes(creature.name);
    assert.equal(withheld(), true);
    const proposal = plan(store, 1, [
      { id: "identify", kind: "improvise", actor: "ana", span: "Trato de identificar a la criatura", targetId: creature.id,
        improvisation: { id: "identificar_criatura", name: "Identificar a la criatura", target: "any", roll: "check", stat: "INT",
          skill: "saber_arcano", difficulty: "media", finding: fact } },
    ]);
    const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
    assert.ok(pending.pendingRoll);
    const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
      resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [face] } } });
    const events = store.read();
    const outcome = renderSceneOutcome(buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId,
      execution, delivered: [] }));
    if (face === 16) {
      assert.match(outcome, /babosa de turba/iu);
      assert.equal(outcome.match(/la sal la hace retroceder/giu)?.length, 1);
      assert.equal(withheld(), false);
    } else {
      assert.doesNotMatch(outcome, /babosa de turba|sal la hace/iu);
      assert.equal(withheld(), true);
    }
  });
}

for (const face of [2, 16]) {
  test(`a passed improvised Perception check answers its linked question with the finding and keeps it known (d20=${face})`, (t) => {
    const { store, ctx } = setup(t);
    const fact = "Hay rasguños frescos de ganzúa alrededor del cerrojo";
    const proposal = plan(store, 1, [
      { id: "look", kind: "improvise", actor: "ana", span: "Miro con atención el cerrojo de la puerta",
        improvisation: { id: "mirar_cerrojo", name: "Examinar el cerrojo", target: "self", roll: "check", stat: "PER",
          skill: "percibir", difficulty: "media", finding: fact } },
      { id: "ask", kind: "scene_question", actor: "ana", span: "¿Qué tiene el cerrojo?", findingFromIntentId: "look" },
    ]);
    const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
    assert.ok(pending.pendingRoll);
    const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
      resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [face] } } });
    const events = store.read();
    const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
    const known = buildPlanContext(replay(events, d20Ruleset), events, ctx.sessionId, []).scene?.knownFindings;
    if (face === 16) {
      assert.equal(renderSceneOutcome(outcome).match(/rasguños frescos de ganzúa/giu)?.length, 1);
      assert.deepEqual(known?.map(({ fact: knownFact }) => knownFact), [fact]);
    } else {
      assert.doesNotMatch(renderSceneOutcome(outcome), /rasguños/iu);
      assert.deepEqual(known, []);
    }
  });
}

for (const face of [2, 16]) {
  test(`an untargeted Perception look around the scene resolves as the hero's own check (d20=${face})`, (t) => {
    const { store, ctx } = setup(t);
    const fact = "Hay huellas de botas embarradas que cruzan el patio hacia el portón";
    const proposal = plan(store, 1, [
      { id: "look", kind: "improvise", actor: "ana", span: "Miro alrededor por si hay algo raro",
        improvisation: { id: "mirar_alrededor", name: "Mirar alrededor", target: "any", roll: "check", stat: "PER",
          skill: "percibir", difficulty: "media", finding: fact } },
    ]);
    const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
    assert.equal(pending.results[0].rejection?.code, undefined);
    assert.ok(pending.pendingRoll);
    const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
      resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [face] } } });
    assert.equal(execution.results[0].status, "applied");
    const events = store.read();
    const outcome = buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
    if (face === 16) assert.equal(renderSceneOutcome(outcome).match(/huellas de botas embarradas/giu)?.length, 1);
    else assert.doesNotMatch(renderSceneOutcome(outcome), /huellas/iu);
  });
}

test("the table can ask about reading the failing rune without touching it, and a successful read identifies it", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies[0];
  dry.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, dry);
  const question = play(store, ctx, 1, [
    { id: "question", kind: "scene_question", actor: "ana", span: "¿Puedo usar saber arcano para identificar la runa sin tocarla?",
      checkId: "leer_sello" },
  ]);
  assert.equal(question.execution.results[0].eventSeqs.length, 0);
  assert.match(renderSceneOutcome(question.outcome), /puede intentarlo con una prueba de saber arcano/iu);
  assert.doesNotMatch(renderSceneOutcome(question.outcome), /la runa partida/iu);
  const proposal = plan(store, 2, [
    { id: "rune", kind: "check", actor: "ana", span: "Identifico la runa que cede al pie del arco", checkId: "leer_sello" },
  ]);
  const pending = executeTurnPlan(proposal, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(proposal, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [16] } } });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
  const finding = "La runa partida ya no sostiene el sello: por esa grieta empuja la brecha.";
  assert.ok(outcome.beats.some(({ requiredText }) => requiredText === finding));
  const inversion = "Invertir el pulso del sello para estabilizar el portal";
  assert.ok(!outcome.beats.some(({ ref }) => ref.endsWith(":guidance")));
  assert.ok(!renderSceneOutcome(outcome).includes(inversion));
  const seq = execution.results[0].eventSeqs.at(-1)!;
  const followUp = play(store, ctx, 3, [
    { id: "question", kind: "scene_question", actor: "bea", span: "¿Cuál de las runas cede?",
      findingRef: `${seq}:sello_de_raices:leer_runas` },
  ]);
  assert.ok(renderSceneOutcome(followUp.outcome).includes(finding));

  const invert = { id: "invert", kind: "interact", actor: "bea", span: "Invierto el pulso del sello",
    featureId: "sello_de_raices", transitionId: "invertir_sello" } satisfies TurnPlanIntent;
  const distant = play(store, ctx, 4, [invert]);
  assert.equal(distant.execution.results[0].rejection?.code, "out_of_range");
  const closer = play(store, ctx, 5, [
    { id: "approach", kind: "move_local", actor: "bea", span: "Me acerco a la runa partida", targetId: "sello_de_raices" },
  ]);
  assert.ok(!renderSceneOutcome(closer.outcome).includes(inversion));
  assert.equal(play(store, ctx, 6, [invert]).execution.results[0].status, "applied");
});

test("observing the seal in combat names no maneuver, and a zone step still reaches it", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies[0];
  dry.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, dry);
  const read = store.record({ type: "resolve_stakes_check", checkId: "leer_sello", playerId: "ana", manual: true }, { ...ctx, actor: "ana" });
  assert.equal(read.type, "roll_requested");
  store.record({ type: "answer_roll", rollId: read.payload.rollId, answer: { faces: [16] } }, { ...ctx, actor: "ana" });
  store.record(resumeRule(store.project(), read.payload.rollId), ctx);
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "ana", isPlayer: true, agi: 1 },
    { id: "queen", isPlayer: false, agi: 1, monster: createMonster("E", { id: "queen", name: "Reina Druida" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [{ id: "ana", initiative: 20 }, { id: "queen", initiative: 10 }],
    resume: { actor: "ana", round: 1 } }, ctx);
  assert.equal(store.project().sessions.get(ctx.sessionId)?.combat?.actor, "ana");

  const look = play(store, ctx, 1, [
    { id: "look", kind: "observe", actor: "ana", span: "Miro la runa", featureId: "sello_de_raices" },
  ]);
  assert.equal(look.execution.results[0].status, "applied");
  assert.ok(!look.outcome.beats.some(({ ref }) => ref.endsWith(":guidance")));

  const blocked = play(store, ctx, 2, [
    { id: "feature", kind: "move_local", actor: "ana", span: "Me acerco a la runa", targetId: "sello_de_raices" },
  ]);
  assert.equal(blocked.execution.results[0].rejection?.code, "invalid_target");
  const step = play(store, ctx, 3, [
    { id: "step", kind: "move_local", actor: "ana", span: "Doy un paso a la zona de cuerpo a cuerpo", zone: "cuerpo_a_cuerpo" },
  ]);
  assert.equal(step.execution.results[0].status, "applied");
  assert.ok(store.read().some((event) => event.type === "local_moved" && event.payload.action === "step"
    && event.payload.actorId === "ana" && event.payload.targetZone === "cuerpo_a_cuerpo"));
});

test("a check eligibility question is answered for the scene the party leaves that turn", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies[0];
  dry.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, dry);
  const { outcome } = play(store, ctx, 1, [
    { id: "ask", kind: "scene_question", actor: "bea", span: "¿Puedo intentarlo con saber arcano?", checkId: "leer_sello" },
    ...["ana", "bea", "cai"].map((actor): TurnPlanIntent => ({
      id: actor, kind: "travel", actor, span: "Voy a la Bóveda", routeId: "retroceder_boveda",
    })),
  ]);
  assert.equal(outcome.scene?.name, "Bóveda de Raíces");
  assert.match(renderSceneOutcome(outcome), /Bea podía intentarlo antes de salir, con una prueba de saber arcano/iu);
});

test("a public answer and same-turn rune reading disclose the finding once and answer the other reader directly", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies[0];
  dry.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, dry);
  const turn = plan(store, 1, [
    { id: "ask", kind: "talk", actor: "cai", span: "¿Cuál de las runas cede?", npcId: "queen",
      dialogueKind: "known", answerId: "estado_de_la_brecha" },
    { id: "question", kind: "scene_question", actor: "bea", span: "¿Puedo usar saber arcano para identificarla sin tocarla?",
      checkId: "leer_sello" },
    { id: "read", kind: "check", actor: "ana", span: "Identifico la runa al pie del arco", checkId: "leer_sello" },
  ]);
  const pending = executeTurnPlan(turn, store, ctx, { manualRolls: true });
  assert.ok(pending.pendingRoll);
  const execution = executeTurnPlan(turn, store, ctx, { manualRolls: true, existingResults: pending.results,
    resumedRoll: { rollId: pending.pendingRoll.rollId, answer: { faces: [16] } } });
  const events = store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: ctx.sessionId, execution, delivered: [] });
  const text = renderSceneOutcome(outcome);
  assert.equal(text.match(/La runa partida ya no sostiene el sello/giu)?.length, 1);
  assert.match(text, /Bea, Ana ya hizo la prueba; no hace falta repetirla/iu);
  assert.ok(outcome.beats.some(({ featureResult }) => featureResult?.actor === "Ana"));
  assert.equal(outcome.beats.filter(({ requiredText }) => requiredText?.includes("por esa grieta empuja la brecha")).length, 1);
});

test("scene_question answers directly from committed feature state instead of saying no hay indicios", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  const { store, ctx } = setup(t, campaign, dry);

  const locked = play(store, ctx, 1, [
    { id: "q1", kind: "scene_question", actor: "ana", span: "¿Qué impide abrir la compuerta de servicio?" },
  ]);
  const lockedFact = locked.outcome.beats.find(({ ref }) => ref === "r:q1")?.confirmedResult ?? "";
  assert.doesNotMatch(lockedFact, /no hay indicios/iu);
  assert.match(lockedFact, /Compuerta de Servicio.*trabada/iu);
  assert.doesNotMatch(lockedFact, /pasador de bronce|para avanzar/iu);

  store.record({ type: "transition_feature", sceneId: "crossroads", featureId: "compuerta_lateral", transitionId: "aflojar_pasador", cause: { sourceId: "bea" } }, ctx);
  store.record({ type: "transition_feature", sceneId: "crossroads", featureId: "compuerta_lateral", transitionId: "abrir_compuerta", cause: { sourceId: "bea" } }, ctx);

  const open = play(store, ctx, 2, [
    { id: "q2", kind: "scene_question", actor: "ana", span: "¿Ya quedó abierta la compuerta, o falta algo para pasar?" },
  ]);
  const openFact = open.outcome.beats.find(({ ref }) => ref === "r:q2")?.confirmedResult ?? "";
  assert.doesNotMatch(openFact, /no hay indicios/iu);
  assert.match(openFact, /Compuerta de Servicio.*abierta/iu);
});

test("repeated known NPC answer confirms the canonical state directly and combat boss tactics are never recalled", (t) => {
  const campaign = loadDemoKitCampaign();
  const flooded = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  flooded.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, flooded);

  const first = play(store, ctx, 1, [
    { id: "t1", kind: "talk", actor: "ana", span: "¿Qué pasa con la brecha?", npcId: "queen", dialogueKind: "known", answerId: "estado_de_la_brecha" },
  ]);
  assert.equal(first.outcome.beats[0].kind, "utterance");

  const second = play(store, ctx, 2, [
    { id: "t2", kind: "talk", actor: "bea", span: "¿La Reina sigue sosteniendo la brecha?", npcId: "queen", dialogueKind: "known", answerId: "estado_de_la_brecha" },
  ]);
  const repeatedFact = second.outcome.beats.find(({ ref }) => ref === "r:t2")?.confirmedResult ?? "";
  assert.doesNotMatch(repeatedFact, /remite a sus indicaciones anteriores/iu);
  assert.match(repeatedFact, /Soberana del calabozo del sur.*(?:runa partida|arco todavía aguanta)/iu);
});

test("two standing players asking distinct questions to the same NPC both get answered in one turn", (t) => {
  const campaign = loadDemoKitCampaign();
  const flooded = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  flooded.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, flooded);

  const turn = play(store, ctx, 1, [
    { id: "t1", kind: "talk", actor: "ana", span: "¿Por qué empuja la brecha?", npcId: "queen", dialogueKind: "known", answerId: "estado_de_la_brecha" },
    { id: "t2", kind: "talk", actor: "bea", span: "¿Cómo sostenemos las runas exteriores?", npcId: "queen", dialogueKind: "known", answerId: "sostener_las_runas" },
  ]);
  const text = renderSceneOutcome(turn.outcome);
  assert.match(text, /runa partida/iu);
  assert.match(text, /glifo exterior/iu);
});

test("departure invitation addresses both explicit vetoes instead of asking one player to answer for two", (t) => {
  const { store, ctx } = setup(t);
  const execution = executeTurnPlan(
    plan(store, 1, [
      { id: "go", kind: "travel", actor: "ana", span: "Voy hacia la sala de cadenas", routeId: "walk" },
      { id: "stay_q", kind: "stay", actor: "bea", span: "Me quedo acá." },
      { id: "stay_q2", kind: "stay", actor: "cai", span: "Yo también me quedo." },
    ]),
    store,
    ctx,
  );
  const director = store.record({
    type: "complete_exploration_turn", sceneId: "yard", turn: 1, seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [],
  }, ctx);
  const events = store.read();
  const outcome = buildSceneOutcome({
    events,
    state: replay(events, d20Ruleset),
    sessionId: ctx.sessionId,
    execution: { ...execution, directorSeqs: [director.seq] },
    delivered: [],
  });
  assert.equal(outcome.invitation?.addressedTo, "Bea y Caio");
  assert.notDeepEqual(
    checkNarration(outcome, { ...goodDraft(outcome), invitation: "Bea, ¿vos y Caio van con Ana hacia Sala de cadenas o se quedan acá?" }),
    [],
  );
  assert.deepEqual(
    checkNarration(outcome, { ...goodDraft(outcome), invitation: "Bea y Caio, ¿se quedan o van con el grupo?" }),
    [],
  );
});

test("settling a scene's handoff retires its stale initial scene question", (t) => {
  const campaign = loadDemoKitCampaign();
  const flooded = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  flooded.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, flooded);

  const handoff = play(store, ctx, 1, [
    { id: "h1", kind: "handoff", actor: "ana", span: "Lucho, dale el tubo sellado a Mireya", clueId: "carta_de_contencion", fromId: "mensajero", targetId: "vigia" },
  ]);
  assert.doesNotMatch(handoff.outcome.invitation?.question ?? "", /prueba del mensajero/iu);
});

test("an NPC warning delivered in the current scene visit is not echoed as a callback on the next turn", (t) => {
  const campaign = loadDemoKitCampaign();
  const dry = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  dry.entrySceneId = "boveda_de_raices";
  const { store, ctx } = setup(t, campaign, dry);

  const first = play(store, ctx, 1, [
    { id: "t1", kind: "talk", actor: "ana", span: "Mireya, ¿qué hay con la baldosa?", npcId: "vigia", dialogueKind: "answer", clueId: "mecanismo_baldosa" },
  ]);
  assert.match(renderSceneOutcome(first.outcome), /losa floja|pasador izquierdo/iu);

  const second = play(store, ctx, 2, [
    { id: "q1", kind: "scene_question", actor: "bea", span: "¿Se escucha algo desde abajo?" },
  ]);
  assert.ok(!second.outcome.callbacks.some(({ fact }) => /losa floja|pasador izquierdo|campana/iu.test(fact)));
});

test("scene_question disambiguates head nouns and answers with visible state only, including after crossing", (t) => {
  const vaultCampaign = loadDemoKitCampaign();
  const dryVault = vaultCampaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  dryVault.entrySceneId = "boveda_de_raices";
  const vault = setup(t, vaultCampaign, dryVault);

  const gateQuestion = play(vault.store, vault.ctx, 1, [
    { id: "q1", kind: "scene_question", actor: "ana", span: "¿Ya quedó abierta la reja del umbral?" },
  ]);
  const gateText = renderSceneOutcome(gateQuestion.outcome);
  assert.match(gateText, /Reja de la Bóveda está cerrada/u);
  assert.doesNotMatch(gateText, /Baldosa del Umbral/u);
  assert.doesNotMatch(gateText, /para avanzar|Forzar la reja|acercarse al umbral/u);
  assert.doesNotMatch(gateText, /cerrojo|baldosa/iu);

  const trailQuestion = play(vault.store, vault.ctx, 2, [
    { id: "q_trail", kind: "scene_question", actor: "ana", span: "¿El sendero de vuelta a la bóveda está libre?" },
  ]);
  const trailText = renderSceneOutcome(trailQuestion.outcome);
  assert.doesNotMatch(trailText, /Reja de la Bóveda/u);
  assert.match(trailText, /no alcanza para saberlo/u);

  const ironDoorQuestion = play(vault.store, vault.ctx, 3, [
    { id: "q_door", kind: "scene_question", actor: "ana", span: "¿Ya está abierta la puerta de hierro del umbral?" },
  ]);
  const ironDoorText = renderSceneOutcome(ironDoorQuestion.outcome);
  assert.doesNotMatch(ironDoorText, /Baldosa del Umbral/u);
  assert.match(ironDoorText, /no alcanza para saberlo/u);

  const backRoute = dryVault.routes.find(({ from, to }) => from === "boveda_de_raices" && to === "crossroads")!.id;
  const leaveWithGateQ = play(vault.store, vault.ctx, 4, [
    { id: "q_leave", kind: "scene_question", actor: "bea", span: "¿Qué falta para abrir la reja de la bóveda de raíces?" },
    { id: "t_back_1", kind: "travel", actor: "ana", span: "Vuelvo a la Encrucijada", routeId: backRoute },
    { id: "t_back_2", kind: "travel", actor: "bea", span: "Vuelvo con Ana a la Encrucijada", routeId: backRoute },
  ]);
  const leaveText = renderSceneOutcome(leaveWithGateQ.outcome);
  assert.match(leaveText, /Reja de la Bóveda está cerrada/u);
  assert.doesNotMatch(leaveText, /para avanzar|Forzar la reja/u);

  const crossingCampaign = loadDemoKitCampaign();
  const dry = crossingCampaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  const crossing = setup(t, crossingCampaign, dry);
  crossing.store.record({ type: "transition_feature", sceneId: dry.entrySceneId, featureId: "compuerta_lateral",
    transitionId: "aflojar_pasador", cause: { sourceId: "ana" } }, { ...crossing.ctx, actor: "ana" });
  crossing.store.record({ type: "transition_feature", sceneId: dry.entrySceneId, featureId: "compuerta_lateral",
    transitionId: "abrir_compuerta", cause: { sourceId: "ana" } }, { ...crossing.ctx, actor: "ana" });
  const gateRoute = dry.routes.find(({ from, to }) => from === dry.entrySceneId && to === "boveda_de_raices")!.id;

  const crossed = play(crossing.store, crossing.ctx, 1, [
    { id: "q2", kind: "scene_question", actor: "bea", span: "¿Ya quedó abierta la compuerta?" },
    { id: "t1", kind: "travel", actor: "ana", span: "Bajo por la compuerta", routeId: gateRoute },
    { id: "t2", kind: "travel", actor: "bea", span: "Voy con Ana por la compuerta", routeId: gateRoute },
  ]);
  const crossedText = renderSceneOutcome(crossed.outcome);
  assert.match(crossedText, /Compuerta de Servicio ya está abierta/u);
  assert.doesNotMatch(crossedText, /no hay indicios/u);

  const notice = setup(t, crossingCampaign, dry);
  const confirmedQuestion = play(notice.store, notice.ctx, 1, [
    { id: "q3", kind: "scene_question", actor: "bea", span: "¿Qué dice el aviso de la compuerta?",
      questionOutcome: { status: "partially_answered", confirmed: "El aviso dice que ese encargo ya se cumplió y se pagó.",
        unresolved: "No dice quién lo escribió." } },
  ]);
  const confirmedText = renderSceneOutcome(confirmedQuestion.outcome);
  assert.match(confirmedText, /ya se cumplió y se pagó/u);
  assert.doesNotMatch(confirmedText, /Compuerta de Servicio/u);

  const stale = play(notice.store, notice.ctx, 2, [
    { id: "loosen", kind: "interact", actor: "ana", span: "Aflojo el pasador", featureId: "compuerta_lateral",
      transitionId: "aflojar_pasador" },
    { id: "q4", kind: "scene_question", actor: "bea", span: "¿Cómo quedó la compuerta?",
      questionOutcome: { status: "partially_answered", confirmed: "La compuerta sigue igual que antes.",
        unresolved: "No se sabe si cede." } },
  ]);
  const staleText = renderSceneOutcome(stale.outcome);
  assert.match(staleText, /Compuerta de Servicio/u);
  assert.doesNotMatch(staleText, /sigue igual/u);

  const notePlan = plan(notice.store, 3, [
    { id: "q5", kind: "scene_question", actor: "bea", span: "¿Qué dice el aviso de la compuerta?",
      questionOutcome: { status: "partially_answered", confirmed: "El aviso dice que ese encargo ya se cumplió y se pagó.",
        unresolved: "No dice quién lo escribió." } },
  ]);
  notice.store.record({ type: "set_inventory", playerId: "ana", itemId: "coins", quantity: 1 }, notice.ctx);
  const noteExecution = executeTurnPlan(notePlan, notice.store, notice.ctx, { manualRolls: false });
  const noteEvents = notice.store.read();
  const unrelatedText = renderSceneOutcome(buildSceneOutcome({ events: noteEvents, state: replay(noteEvents, d20Ruleset),
    sessionId: notice.ctx.sessionId, execution: noteExecution, delivered: [] }));
  assert.match(unrelatedText, /ya se cumplió y se pagó/u);
  assert.doesNotMatch(unrelatedText, /Compuerta de Servicio/u);
});

test("partial travel and return to an unconscious ally never credit unmoved heroes with arriving", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_seca")!;
  topology.entrySceneId = "camara_del_portal";
  topology.routes.push({ id: "regresar", from: "boveda_de_raices", to: "camara_del_portal", method: "travel", requires: [] });
  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  t.after(() => store.close());
  const ctx = { sessionId: "run_1", actor: "dm" };
  const init = { ...ctx, actor: "setup" };
  store.initialize(campaign, 1, init, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, init);
  store.record({ type: "set_sheet", playerId: "mara", sheet: sheet("mara", "Mara") }, init);
  store.record({ type: "set_sheet", playerId: "ivo", sheet: { ...sheet("ivo", "Ivo"), hp: 0, caido: true } }, init);

  // Partial retreat: Mara escapes to Bóveda de Raíces while Ivo stays unconscious in Cámara del Portal.
  store.record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
    { id: "mara", isPlayer: true, agi: 1 },
    { id: "ivo", isPlayer: true, agi: 1 },
    { id: "queen", isPlayer: false, agi: 1, monster: createMonster("E", { id: "queen", name: "Reina Druida" }) },
  ] } }, ctx);
  store.record({ type: "start_combat", order: [
    { id: "mara", initiative: 20 }, { id: "ivo", initiative: 15 }, { id: "queen", initiative: 10 },
  ], resume: { actor: "mara", round: 1 } }, ctx);
  const flee = play(store, ctx, 1, [
    { id: "f1", kind: "flee", actor: "mara", span: "Huyo hacia la Bóveda", exitId: "retroceder_boveda" },
  ]);
  assert.equal(flee.execution.results[0].status, "applied", JSON.stringify(flee.execution.results[0].rejection));
  const retreatArrival = flee.outcome.beats.find(({ fact }) => fact.includes("llega a Bóveda de Raíces"));
  assert.ok(retreatArrival, JSON.stringify(flee.outcome.beats));
  assert.equal(retreatArrival.fact, "Mara llega a Bóveda de Raíces. Ivo queda inconsciente en Cámara del Portal.");
  assert.equal(retreatArrival.requiredText, retreatArrival.fact);
  assert.deepEqual(retreatArrival.notMoved, ["Ivo"]);

  // Scene B246: Mara returns alone to Cámara del Portal without a pact; Ivo never moved.
  const back = play(store, ctx, 2, [
    { id: "b1", kind: "travel", actor: "mara", span: "Vuelvo a la Cámara del Portal", routeId: "regresar" },
  ]);
  assert.equal(back.execution.results[0].status, "applied", JSON.stringify(back.execution.results[0].rejection));
  const arrivalIndex = back.outcome.beats.findIndex(({ fact }) => fact.includes("Cámara del Portal"));
  assert.ok(arrivalIndex >= 0, JSON.stringify(back.outcome.beats));
  const arrival = back.outcome.beats[arrivalIndex];
  assert.equal(arrival.fact, "Mara llega a Cámara del Portal. Ivo sigue inconsciente en Cámara del Portal.");
  assert.equal(arrival.requiredText, arrival.fact);
  assert.deepEqual(arrival.notMoved, ["Ivo"]);

  const base = goodDraft(back.outcome);
  for (const goodText of [
    `${arrival.fact} En el fondo del calabozo del sur, un arco de raíces vivas pulsa con luz pálida.`,
    `${arrival.fact} Al llegar, Mara se encuentra con Ivo junto al arco de raíces.`,
    `${arrival.fact} Mara llega a la cámara y se encuentra con Ivo.`,
  ]) {
    const valid = {
      ...base,
      segments: base.segments.map((b, i) => i === arrivalIndex ? { ...b, text: goodText } : b),
    };
    assert.deepEqual(checkNarration(back.outcome, valid), [], goodText);
  }

  // Rewriting the arrival as "Mara e Ivo llegan" must fail.
  const movedBoth = {
    ...base,
    segments: base.segments.map((b, i) => i === arrivalIndex
      ? { ...b, text: "Mara e Ivo llegan a Cámara del Portal." }
      : b),
  };
  assert.notEqual(checkNarration(back.outcome, movedBoth).length, 0);

  // Even if requiredText is included, crediting Ivo with moving or saying "El grupo llega" must fail.
  for (const badText of [
    `${arrival.fact} Mara e Ivo entran bajo el arco de raíces.`,
    `El grupo llega a Cámara del Portal. ${arrival.fact}`,
    `Mara vuelve a Cámara del Portal junto a Ivo. ${arrival.fact}`,
    `${arrival.fact} Mara vuelve a Cámara del Portal, acompañada de Ivo.`,
    `${arrival.fact} Mara entra cargando a Ivo.`,
    `${arrival.fact} Mara cruza el umbral llevando en brazos a Ivo.`,
  ]) {
    const bad = {
      ...base,
      segments: base.segments.map((b, i) => i === arrivalIndex ? { ...b, text: badText } : b),
    };
    assert.notEqual(checkNarration(back.outcome, bad).length, 0, badText);
  }

  // Another beat on the same turn crediting Ivo with returning or claiming "Todos entran" must also fail.
  const reactionIndex = back.outcome.beats.findIndex(({ fact }) => /soberana del calabozo del sur/iu.test(fact));
  assert.ok(reactionIndex >= 0);
  for (const badReactionText of [
    `${back.outcome.beats[reactionIndex].fact} Reina Druida ve volver a Mara e Ivo.`,
    `${back.outcome.beats[reactionIndex].fact} Todos entran bajo el arco.`,
  ]) {
    const badReaction = {
      ...base,
      segments: base.segments.map((b, i) => i === reactionIndex ? { ...b, text: badReactionText } : b),
    };
    assert.notEqual(checkNarration(back.outcome, badReaction).length, 0, badReactionText);
  }
});

test("a frustrated table that keeps getting nowhere is steered in the fiction, never handed a hint", async (t) => {
  const { store, ctx } = setup(t);
  const completeTurn = (turn: number) => store.record({ type: "complete_exploration_turn", sceneId: "yard", turn,
    seatIds: ["ana", "bea", "cai"], actedIds: ["ana"], passedIds: [] }, ctx);
  // Like the hosted game: the turn's actions commit, the Director closes the turn, then the outcome is narrated.
  const turn = (n: number, intent: TurnPlanIntent, frustrated = false) => {
    const execution = executeTurnPlan({ ...plan(store, n, [intent]), ...(frustrated && { frustrated }) }, store, ctx, { manualRolls: false });
    completeTurn(n);
    const events = store.read();
    return buildSceneOutcome({ events, state: replay(events, d20Ruleset), sessionId: ctx.sessionId, execution, delivered: [] });
  };
  const vent = (n: number, frustrated = true) =>
    turn(n, { id: `q${n}`, kind: "scene_question", actor: "ana", span: "No sé qué hacer, estamos trabados" }, frustrated);
  const steers = (outcome: ReturnType<typeof vent>) => outcome.beats.filter(({ steer }) => steer);

  assert.deepEqual(steers(vent(1)), [], "one turn without progress is not being stuck yet");
  assert.deepEqual(steers(vent(2, false)), [], "being stuck without frustration steers nothing");
  const steered = vent(3);
  const [beat] = steers(steered);
  assert.equal(beat?.steer, "Farol del patio");
  assert.equal(beat?.fact, "La atención vuelve a Farol del patio.");
  assert.deepEqual(steered.invitation, { question: "¿Qué hacen ahora?", choices: [] });
  assert.doesNotMatch(renderSceneOutcome(steered), /Ahora pueden|Por ejemplo|Encender|Para seguir/u);
  assert.deepEqual(checkNarration(steered, goodDraft(steered)), []);
  const vague = goodDraft(steered);
  vague.segments = vague.segments.map((segment, i) => steered.beats[i] === beat ? { kind: "narration", text: "Algo cambia en el patio." } : segment);
  assert.match(checkNarration(steered, vague).join(" "), /volver a atraer la atención hacia Farol del patio/u);
  const steerTold = (text: string, steer = "Farol del patio") => {
    const outcome = { ...steered, beats: steered.beats.map((b) => b === beat ? { ...b, steer } : b) };
    const draft = goodDraft(outcome);
    draft.segments = draft.segments.map((segment, i) => outcome.beats[i].steer ? { kind: "narration", text } : segment);
    return checkNarration(outcome, draft);
  };
  assert.deepEqual(steerTold("La llama del farol, allá en el patio, tiembla."), [], "a paraphrase points at the lead");
  assert.match(steerTold("Un farol de la calle parpadea.").join(" "), /volver a atraer la atención hacia Farol del patio/u);
  const digger = "excavador con un martillo al cinto";
  assert.deepEqual(steerTold("El excavador con el martillo al cinto se mueve y la atención vuelve hacia él.", digger), []);
  assert.deepEqual(steerTold("El excavador del martillo al cinto se mueve, y la atención vuelve hacia él.", digger), []);
  assert.match(steerTold("Un excavador levanta la vista.", digger).join(" "), /volver a atraer la atención hacia excavador/u);
  assert.match(steerTold("Un martillo cae al piso.", digger).join(" "), /volver a atraer la atención hacia excavador/u);
  const { model, seen } = narratorReturning(vague);
  const narration = await narrateSceneOutcome(model, steered, []);
  assert.equal(seen.length, 2);
  assert.match(JSON.stringify(seen[1].messages), /volver a atraer la atención hacia Farol del patio/u, "the first miss is repaired");
  assert.equal(narration.fallback, false, "a steer the last draft misses never pauses the table");

  const lit = turn(4, { id: "light", kind: "interact", actor: "bea", span: "Enciendo el farol", featureId: "lantern", transitionId: "light" }, true);
  assert.deepEqual(steers(lit), [], "the turn that makes progress is not idle");
  assert.deepEqual(steers(vent(5)), [], "progress resets the count: one idle turn after it is not enough");
  assert.equal(steers(vent(6)).length, 1, "two idle turns after progress steer again");
});

test("a seal that still needs steadying asks for the step in the table's words, not as an engine requirement", (t) => {
  const campaign = loadDemoKitCampaign();
  const topology = campaign.kit.topologies.find(({ id }) => id === "compuerta_inundada")!;
  topology.entrySceneId = "camara_del_portal";
  const { store, ctx } = setup(t, campaign, topology);
  store.record({ type: "move_local", sceneId: topology.entrySceneId, actorId: "ana", action: "step",
    targetZone: "cuerpo_a_cuerpo", cause: { sourceId: "ana" } }, ctx);
  const { execution, outcome } = play(store, ctx, 1, [
    { id: "close", kind: "interact", actor: "ana", span: "Trazo el cierre sobre la grieta",
      featureId: "sello_de_raices", transitionId: "invertir_sello" },
  ]);
  assert.equal(execution.results[0]?.rejection?.code, "invalid_timing");
  const refusal = outcome.beats.find(({ ref }) => ref === "r:close");
  assert.equal(refusal?.requiredText, "estabilizar el Sello de Raíces antes de que ceda por la crecida");
  assert.doesNotMatch(renderSceneOutcome(outcome), /primero hace falta|para avanzar con/u);
  const draft = goodDraft(outcome);
  draft.segments = draft.segments.map((segment, index) => outcome.beats[index] === refusal ? { kind: "narration",
    text: "El agua helada sube por la grieta y Ana entiende que antes tiene que estabilizar el Sello de Raíces antes de que ceda por la crecida." }
    : segment);
  assert.deepEqual(checkNarration(outcome, draft), []);
});
