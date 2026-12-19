import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { SceneOutcome } from "../src/scene-outcome.js";

export const SECRET = "La reina duerme bajo el dique";

export function kit(): CampaignPackageV2 {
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

export function checkKit(): CampaignPackageV2 {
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

export type DraftSegment = { kind: "reply" | "narration"; text?: string; lead?: string; replyId?: string };

export function goodDraft(outcome: Pick<SceneOutcome, "beats" | "motifs" | "callbacks" | "invitation" | "stayPromptKeys">) {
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
