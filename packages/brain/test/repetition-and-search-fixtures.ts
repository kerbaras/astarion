import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { SceneOutcome } from "../src/scene-outcome.js";

export function templeKit(options?: { routeCrossing?: string }): CampaignPackageV2 {
  return {
    schemaVersion: 2,
    id: "temple_repetition_kit",
    title: "Templo del Eco",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es",
    toneNotes: ["Rioplatense voseo"],
    contentToAvoid: [],
    kit: {
      regions: [{ id: "valley", name: "Valle" }],
      topologies: [{
        id: "main",
        entrySceneId: "courtyard",
        scenes: [
          {
            id: "courtyard",
            name: "Patio de piedra",
            regionId: "valley",
            x: 0,
            y: 0,
            sensoryFrame: "El viento barre polvo seco sobre las losas rotas.",
            question: "¿Qué hacen ahora?",
            npcIds: ["dazlyn"],
            features: [
              {
                id: "statue",
                name: "Estatua agrietada",
                initialState: "intact",
                states: ["intact"],
                transitions: [],
              },
            ],
            clocks: [],
          },
          {
            id: "altar",
            name: "Cámara del altar",
            regionId: "valley",
            x: 1,
            y: 0,
            sensoryFrame: "La luz de afuera se achica y un resplandor amarillo tiembla sobre el altar de piedra.",
            question: "¿Qué hacen ahora?",
            resolutionRouteId: "to_hall",
            npcIds: ["dazlyn"],
            features: [
              {
                id: "altar_stone",
                name: "Altar tallado",
                initialState: "intact",
                states: ["intact"],
                transitions: [],
              },
              {
                id: "secret_vault",
                name: "Cámara oculta de gemas",
                initialState: "oculta",
                states: ["oculta", "abierta"],
                transitions: [],
              },
            ],
            clocks: [],
          },
          {
            id: "hall",
            name: "Salón del alcalde",
            regionId: "valley",
            x: 2,
            y: 0,
            sensoryFrame: "Una puerta gruesa da al salón tranquilo.",
            question: "¿Qué hacen ahora?",
            npcIds: [],
            features: [],
            clocks: [],
            terminal: true,
          },
        ],
        routes: [
          { id: "enter_altar", from: "courtyard", to: "altar", method: "travel", requires: [] },
          { id: "fight_altar", from: "courtyard", to: "altar", method: "combat", npcId: "dazlyn", requires: [] },
          { id: "bargain_altar", from: "courtyard", to: "altar", method: "social", npcId: "dazlyn", offerId: "escort", requires: [] },
          { id: "search_altar", from: "courtyard", to: "altar", method: "investigation", clueId: "mark", requires: [] },
          { id: "exit_altar", from: "altar", to: "courtyard", method: "travel", requires: [] },
          { id: "to_hall", from: "altar", to: "hall", method: "travel", requires: [], ...(options?.routeCrossing && { crossing: options.routeCrossing }) },
        ],
      }],
      npcs: [
        {
          id: "dazlyn",
          name: "Dazlyn",
          archetype: "excavador con martillo",
          voice: "seco y práctico",
          want: "Volver sano al pueblo.",
          fear: "Quedarse atrapado en las ruinas.",
          boundary: "No firma nada mientras haya peligro cerca.",
          answers: [
            { id: "constancia", topic: "constancia", line: "Cuando podamos salir del templo sin peligro, te firmo una hoja para el alcalde." },
            { id: "entrega", topic: "carta", line: "Cuando despejen el templo te doy la carta firmada para el alcalde." },
          ],
          offers: [
            { id: "escort", terms: "Acompañar al grupo hasta la cámara", cost: "Revisar el paso primero" },
          ],
        },
      ],
      clues: [
        {
          id: "mark",
          fact: "Una marca tallada indica el paso hacia el altar.",
          discoveries: [{ topologyId: "main", sceneId: "courtyard", featureId: "statue", method: "inspect" }],
        },
      ],
      objectives: [{ id: "report", topologyId: "main", goal: "Volver al Salón del alcalde", routeIds: ["fight_altar", "bargain_altar", "search_altar"] }],
      complications: [],
      twists: [],
      bosses: [],
      palettes: [],
    },
  };
}

export function goodDraft(outcome: SceneOutcome) {
  return {
    ambience: null,
    segments: outcome.beats.map((beat) => beat.quote
      ? { kind: "reply" as const, replyId: beat.ref }
      : { kind: "narration" as const, text: beat.fact }),
    callback: null,
    invitation: outcome.invitation?.question ?? null,
  };
}
