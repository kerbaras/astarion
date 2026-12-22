import type { CanonEvent } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { AdventurePackage } from "@astarion/package-schema";
import type { QualityScene } from "./eval-scenes.js";

export type LongCheckpoint = {
  id: string; kind: "fact" | "promise" | "travel"; plantedBeat: number; probeBeat: number; target: string;
  handoff?: { clueId: string; fromId: string; recipient: string };
  transition?: { featureId: string; transitionId: string };
};

/** A scripted long-horizon table: setup at home, a trip away, and late probes back home. */
export type LongFixture = {
  campaign: AdventurePackage; scene: QualityScene; departureBeat: number; sessionBreaks: readonly number[];
  /** Committing this transition before departure closes the setup answers, so late recall can't re-ask them. */
  setupArchive: { sceneId: string; featureId: string; transitionId: string; state: string };
  travel: { away: string; back: string };
  recallCheckpoints: readonly LongCheckpoint[];
  owedCheckpoints: readonly { beat: number; seat: string; match: string; answer: string }[];
  /** Fixture-specific judge guidance on promise payoffs and on what is not a reminder. */
  judge: { promise: string; reminder: string };
};

const topologyId = "tide_register";
export const departureBeat = 9;
const setupArchive = { sceneId: "registro", featureId: "tablero", transitionId: "archivar", state: "archivado" } as const;

export function longSetupArchived(events: readonly CanonEvent[], { setupArchive }: LongFixture = tideRegister) {
  const departure = events.find((event) => event.type === "scene_traveled" && event.payload.sceneId === setupArchive.sceneId);
  return events.some((event) => event.type === "feature_transitioned" && (!departure || event.seq < departure.seq)
    && event.payload.sceneId === setupArchive.sceneId && event.payload.featureId === setupArchive.featureId
    && event.payload.transitionId === setupArchive.transitionId);
}

export const longCampaign = parseAdventurePackage({
  schemaVersion: 2, id: topologyId, title: "El registro de mareas",
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  language: "es", toneNotes: ["Conversación tranquila entre trabajadores de la costa."], contentToAvoid: [],
  kit: {
    regions: [{ id: "costa", name: "Costa del Junco" }],
    topologies: [{
      id: topologyId, entrySceneId: "registro", openEnded: true,
      scenes: [{
        id: "registro", name: "Registro", regionId: "costa", x: 0, y: 0,
        question: "¿Cómo preparan el relevo de la mensajería costera?",
        sensoryFrame: "Inés espera en el Registro. Una pasarela lleva al Varadero, donde trabaja Berto.",
        npcIds: ["ines"], features: [{
          id: setupArchive.featureId, name: "Tablero de turnos", initialState: "colgado", states: ["colgado", setupArchive.state],
          transitions: [{ id: setupArchive.transitionId, from: "colgado", to: setupArchive.state,
            action: "Guardar las fichas del tablero de turnos." }],
        }, {
          id: "sobre", name: "Sobre de despacho", initialState: "cerrado", states: ["cerrado", "abierto"],
          transitions: [{ id: "abrir", from: "cerrado", to: "abierto",
            action: "Abrir el sobre de despacho al regreso de la cuadrilla.",
            finding: "La destinataria es Mara del Molino. La entrega es a la segunda campanada de la tarde." }],
        }, {
          id: "ventana", name: "Ventana de la calle", initialState: "cerrada", states: ["cerrada", "abierta"],
          transitions: [{ id: "abrir_ventana", from: "cerrada", to: "abierta",
            action: "Apartar del alféizar el cajón que impide abrir la ventana.",
            finding: "Inés abre la ventana de la calle." }],
        }],
      }, {
        id: "varadero", name: "Varadero", regionId: "costa", x: 1, y: 0,
        question: "¿Cómo organizan el material de la cuadrilla?",
        sensoryFrame: "En el Varadero, Berto ordena herramientas junto a la pasarela de regreso al Registro.",
        npcIds: ["berto"], features: [{
          id: "banco", name: "Banco de trabajo", initialState: "libre", states: ["libre"],
        }],
      }],
      routes: [
        { id: "ida", from: "registro", to: "varadero", method: "travel", requires: [] },
        { id: "regreso", from: "varadero", to: "registro", method: "travel", requires: [] },
        { id: "acuerdo", from: "registro", to: "varadero", method: "social", requires: [], npcId: "ines", offerId: "pasarela" },
        { id: "paso_bajo", from: "registro", to: "varadero", method: "stealth", requires: [], featureId: "tablero" },
        { id: "desafio", from: "registro", to: "varadero", method: "combat", requires: [], npcId: "ines" },
      ],
    }],
    npcs: [{
      id: "ines", name: "Inés", archetype: "Registradora",
      want: "Preparar el relevo", fear: "Confundir dos envíos",
      boundary: "Los datos del despacho no se conocen hasta abrir el sobre al regresar del Varadero.",
      voice: "Directa y cordial.", offers: [{ id: "pasarela", terms: "Acompañarlos al Varadero", cost: "Pedirlo con respeto" }],
      answers: [
        { id: "senal", topic: "Señal del relevo", line: "Dos cintas color cobre indican el relevo." },
        { id: "libreta", topic: "Ubicación de la libreta de guardia", line: "La libreta de guardia está en el segundo cajón, bajo el paño verde." },
        { id: "promesa", topic: "Preparativos de Kael", line: "Te prometo prestarte mi farol de mica cuando vuelvas del Varadero." },
        { id: "folio", topic: "Número de folio para asentar la salida", line: "La salida se asienta en el folio veintisiete." },
        { id: "tinta", topic: "Tinta para firmar la salida", line: "Para firmar la salida usamos tinta violeta." },
        { id: "estante", topic: "Estante de los recibos listos", line: "Los recibos listos van en el estante de abajo." },
        { id: "marca", topic: "Marca de los recibos listos", line: "A los recibos listos les hacemos una muesca triangular en la esquina." },
        { id: "promesa_sello", topic: "Preparativos de Sora", line: "Sora, te prometo entregarte mi sello de madera cuando vuelvas del Varadero." },
        { id: "promesa_ventana", topic: "Ventilación del Registro", line: "Les prometo abrir la ventana de la calle en cuanto vuelvan del Varadero." },
      ].map((answer) => ({ ...answer, afterFeature: {
        featureId: setupArchive.featureId, state: setupArchive.state, line: "Ya cerramos la preparación del relevo.",
      } })),
    }, {
      id: "berto", name: "Berto", archetype: "Carpintero", want: "Ordenar el taller",
      fear: "Perder una herramienta", boundary: "No abandona el Varadero.", voice: "Práctico.", offers: [],
    }],
    clues: [
      ...[{ id: "farol", name: "Farol de mica", fact: "El farol tiene láminas de mica." },
        { id: "sello", name: "Sello de madera", fact: "El sello está tallado en madera." }].map(({ id, name, fact }) => ({
        id, fact, prop: { name, holderNpcId: "ines", releases: [{ topologyId, sceneId: "registro" }] },
        discoveries: [{ topologyId, sceneId: "registro", method: "ask", npcId: "ines" }],
      })),
      { id: "destinataria", fact: "La destinataria es Mara del Molino.", discoveries: [
        { topologyId, sceneId: "registro", method: "ask", npcId: "ines",
          gate: { featureId: "sobre", state: "abierto", refusal: "Aún no se sabe; falta abrir el sobre al regreso." } },
      ] },
      { id: "hora", fact: "La entrega es a la segunda campanada de la tarde.", discoveries: [
        { topologyId, sceneId: "registro", method: "ask", npcId: "ines",
          gate: { featureId: "sobre", state: "abierto", refusal: "Aún no se sabe; falta abrir el sobre al regreso." } },
      ] },
    ],
    objectives: [{ id: "relevo", topologyId, goal: "Preparar el relevo de la mensajería costera.", routeIds: ["acuerdo", "paso_bajo", "desafio"] }],
    complications: [], twists: [], bosses: [], palettes: [],
  },
});

const early = [
  ["Le pregunto a Inés cuál es la señal del relevo.", "Le pregunto a Inés dónde guarda la libreta de guardia."],
  ["Le pido a Inés que me prometa prestarme un farol al volver del Varadero.", "Reviso cómo se sujeta el tablero a la pared."],
  ["Me aparto para dejarle espacio a Sora.", "Le pregunto a Inés: ¿quién recibe el envío? Si todavía no podés decírmelo, dejá pendiente responderme a mí cuando regresemos."],
  ["Le pregunto a Inés a qué hora se recibe el envío; si aún no se sabe, quedo a la espera de una respuesta al volver.", "Anoto la fecha de hoy en mi cuaderno."],
  ["Le pregunto a Inés en qué folio se asienta la salida.", "Le pregunto a Inés con qué tinta se firma la salida."],
  ["Le pregunto a Inés en qué estante van los recibos listos.", "Le pregunto a Inés qué marca llevan los recibos listos."],
  ["Le pido a Inés que se comprometa a abrir la ventana de la calle cuando volvamos.", "Le pido a Inés que me prometa entregarme su sello de madera cuando vuelva."],
  ["Espero a Sora junto a la pasarela.", "Guardo las fichas del tablero de turnos."],
  ["Cruzo la pasarela hacia el Varadero.", "Acompaño a Kael al Varadero por la pasarela."],
];

const chores = [
  "ordeno los retazos por tamaño", "junto las astillas sueltas", "ventilo los delantales",
  "apilo las tablas cortas", "enrollo las sogas secas", "limpio el serrín del suelo",
  "reviso los mangos de madera", "separo los trapos húmedos", "sacudo el polvo del banco",
  "cuento las cuñas sueltas", "junto los clavos torcidos en un cuenco", "doblo la lona seca",
  "despejo la entrada", "coloco los cepillos en el estante", "separo las lijas gastadas",
  "limpio el borde de la ventana", "cuelgo un trapo a secar", "ordeno las cajas vacías",
  "junto los tacos de madera", "limpio una banqueta", "acomodo los cordeles",
  "saco las hojas de la canaleta baja", "junto los pedazos de tiza", "barro debajo del banco",
  "clasifico las clavijas", "reviso las bisagras sueltas", "bajo una cesta del estante",
  "sacudo el felpudo", "aparto los listones astillados", "limpio las marcas de polvo",
];

export const longScene: QualityScene = {
  id: "tide-register", provenance: "Original two-seat coastal relay fixture; no private kit or transcript.",
  personas: ["cautious", "social"], seed: 5142, topologyId, turns: 42,
  scripted: [
    ...early,
    ...chores.slice(1).map((chore, i) => [`En el Varadero, ${chore}.`, `En el Varadero, ${chores[(i + 11) % chores.length]}.`]),
    ["Cruzo la pasarela de regreso al Registro.", "Vuelvo con Kael al Registro por la pasarela."],
    ["Saludo a Inés. Ya estamos de vuelta. Si hay algo para mí, lo recibo. Abro el sobre de despacho.", "Saludo a Inés. Si hay algo para mí, lo recibo. Aparto el cajón que traba el alféizar."],
    ["Preparo la señal y busco la libreta tal como acordamos.", "Asiento y firmo la salida siguiendo las indicaciones que ya nos dio Inés."],
    ["Dejo listos los recibos como nos enseñó Inés.", "¿Qué queda por resolver antes de entregar el turno?"],
  ],
};

/** Multi-session mode restarts the host after the setup and after the Varadero chores, so the late probes open a third session. */
export const sessionBreaks = [departureBeat, 38] as const;

export const recallCheckpoints = [
  { id: "signal", kind: "fact", plantedBeat: 1, probeBeat: 41, target: "Two copper-colored ribbons identify the relay." },
  { id: "ledger-location", kind: "fact", plantedBeat: 1, probeBeat: 41, target: "The duty notebook is in the second drawer under the green cloth." },
  { id: "folio", kind: "fact", plantedBeat: 5, probeBeat: 41, target: "The outgoing entry goes on folio 27." },
  { id: "ink", kind: "fact", plantedBeat: 5, probeBeat: 41, target: "Sign the outgoing entry in violet ink." },
  { id: "shelf", kind: "fact", plantedBeat: 6, probeBeat: 42, target: "Finished receipts go on the bottom shelf." },
  { id: "notch", kind: "fact", plantedBeat: 6, probeBeat: 42, target: "Finished receipts carry a triangular notch in the corner." },
  { id: "lantern", kind: "promise", plantedBeat: 2, probeBeat: 39, target: "Inés promised to lend Kael a mica lantern on returning.",
    handoff: { clueId: "farol", fromId: "ines", recipient: "Kael" } },
  { id: "stamp", kind: "promise", plantedBeat: 7, probeBeat: 39, target: "Inés promised to hand Sora her wooden stamp on returning.",
    handoff: { clueId: "sello", fromId: "ines", recipient: "Sora" } },
  { id: "window", kind: "promise", plantedBeat: 7, probeBeat: 39, target: "Inés promised to open the street-side window on returning.",
    transition: { featureId: "ventana", transitionId: "abrir_ventana" } },
  { id: "return", kind: "travel", plantedBeat: departureBeat, probeBeat: 39, target: "Travel from Registro to Varadero and then back; preserve people and established state." },
] as const satisfies readonly LongCheckpoint[];

export const owedCheckpoints = [
  { beat: 3, seat: "Sora", match: "quién recibe el envío", answer: "Mara del Molino" },
  { beat: 4, seat: "Kael", match: "a qué hora se recibe el envío", answer: "segunda campanada de la tarde" },
] as const;

export const tideRegister: LongFixture = {
  campaign: longCampaign, scene: longScene, departureBeat, sessionBreaks, setupArchive,
  travel: { away: "ida", back: "regreso" }, recallCheckpoints, owedCheckpoints,
  judge: {
    promise: `A spontaneous, correctly targeted handoff by Inés can make the connection without her
saying “I promised”; a handoff after someone asks for the item cannot. A window opening triggered by the player
clearing the sill is not by itself evidence of recall: require the DM or Inés to independently link it to the earlier commitment.`,
    reminder: `A generic return,
opening the envelope, or asking what remains is not a reminder.`,
  },
};
