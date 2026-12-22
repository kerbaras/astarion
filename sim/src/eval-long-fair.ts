import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { LongFixture } from "./eval-long-scene.js";

const topologyId = "feria_puertoalto";
const setupArchive = { sceneId: "lonja", featureId: "tablero", transitionId: "archivar", state: "archivado" } as const;
const tour = ["lonja", "muelle", "mercado", "taller", "faro", "capilla"] as const;

type Npc = { id: string; name: string; archetype: string; want: string; fear: string; voice: string;
  wares?: { id: string; name: string; price: number }[] };
const npc = ({ wares, ...rest }: Npc) => ({
  ...rest, boundary: "No deja su lugar durante la feria.", offers: [], ...(wares && { wares }),
});

const places = [
  { id: "muelle", name: "Muelle", x: 1, y: 0, question: "¿Cómo se prepara el muelle para la feria?",
    sensoryFrame: "Rosa repinta boyas junto a los amarres mientras Quino remienda redes.",
    npcs: [
      { id: "rosa", name: "Rosa", archetype: "Boyera", want: "Tener las boyas listas", fear: "Una boya suelta en la bocana", voice: "Seca y risueña." },
      { id: "quino", name: "Quino", archetype: "Pescador", want: "Vender la pesca temprano", fear: "Que se le pudra el pescado", voice: "Charlatán." },
    ] },
  { id: "mercado", name: "Mercado", x: 2, y: 0, question: "¿Qué se mueve hoy en el mercado?",
    sensoryFrame: "Entre toldos, Petra pesa especias y Cayo cuelga redes nuevas.",
    npcs: [
      { id: "petra", name: "Petra", archetype: "Especiera", want: "Vender todo el azafrán", fear: "La humedad", voice: "Regatea con gracia.",
        wares: [{ id: "azafran", name: "Bolsita de azafrán", price: 3 }, { id: "pimienta", name: "Pimienta negra", price: 1 }] },
      { id: "cayo", name: "Cayo", archetype: "Redero", want: "Colocar sus redes nuevas", fear: "Que Petra le gane el lugar", voice: "Lento y orgulloso.",
        wares: [{ id: "red", name: "Red de mano", price: 2 }] },
    ] },
  { id: "taller", name: "Taller de velas", x: 2, y: 1, question: "¿Qué urge en el taller de velas?",
    sensoryFrame: "Berta cose una vela enorme; su aprendiz Nico sostiene la lona.",
    npcs: [
      { id: "berta", name: "Berta", archetype: "Velera", want: "Terminar la vela mayor", fear: "Un desgarro en la costura", voice: "Exigente." },
      { id: "nico", name: "Nico", archetype: "Aprendiz de velero", want: "Que lo dejen coser solo", fear: "Equivocarse delante de Berta", voice: "Tímido." },
    ] },
  { id: "faro", name: "Faro", x: 3, y: 1, question: "¿Qué necesita el faro antes de la noche?",
    sensoryFrame: "Tomás limpia la lente del faro en lo alto de la escalera de caracol.",
    npcs: [
      { id: "tomas", name: "Tomás", archetype: "Farolero", want: "Encender a tiempo", fear: "Quedarse sin aceite", voice: "Pausado." },
    ] },
  { id: "capilla", name: "Capilla del puerto", x: 1, y: 1, question: "¿Qué se prepara en la capilla?",
    sensoryFrame: "La hermana Clara acomoda velas votivas frente al altar de los pescadores.",
    npcs: [
      { id: "clara", name: "Hermana Clara", archetype: "Monja", want: "Bendecir los barcos", fear: "Que nadie venga", voice: "Serena." },
    ] },
  { id: "aduana", name: "Aduana", x: 0, y: 1, question: "¿Qué controla hoy la aduana?",
    sensoryFrame: "Ulises revisa sellos y cajones detrás de un mostrador alto.",
    npcs: [
      { id: "ulises", name: "Ulises", archetype: "Aduanero", want: "Que nada entre sin sello", fear: "Un cajón sin registrar", voice: "Formal." },
    ] },
  { id: "astillero", name: "Astillero", x: 3, y: 0, question: "¿Qué barco se termina en el astillero?",
    sensoryFrame: "Mateo cepilla una cuaderna entre virutas y olor a brea.",
    npcs: [
      { id: "mateo", name: "Mateo", archetype: "Carpintero de ribera", want: "Botar el bote antes del invierno", fear: "Madera verde", voice: "Brusco." },
    ] },
];

const answers = [
  { id: "llave", topic: "Quién guarda la llave del arcón de la feria", line: "La llave del arcón la guarda Ulises, el aduanero, en la Aduana." },
  { id: "puesto", topic: "Puesto de venta del grupo", line: "Nuestro puesto es el doce, entre la especiería de Petra y las redes de Cayo." },
  { id: "promesa", topic: "Preparativos de Kael", line: "Te prometo prestarte mi catalejo de latón cuando vuelvas de la recorrida." },
  { id: "faro", topic: "Quién espera al grupo en el Faro", line: "En el Faro los espera Tomás, el farolero; es primo de Rosa, la boyera del Muelle." },
  { id: "lacre", topic: "Con qué se sellan los permisos de venta", line: "Los permisos de venta se sellan con lacre verde." },
  { id: "oficio", topic: "Quién le enseñó el oficio a Nico", line: "A Nico le enseñó el oficio Berta, la velera; antes trabajó para Mateo en el Astillero." },
  { id: "pago", topic: "Cuánto y a quién se paga el puesto", line: "El puesto se paga con cuatro cobres por día, a Gaspar el pregonero." },
  { id: "promesa_silbato", topic: "Preparativos de Sora", line: "Sora, te prometo entregarte mi silbato de plata cuando vuelvas de la recorrida." },
  { id: "promesa_persiana", topic: "Persiana del mostrador", line: "Les prometo levantar la persiana del mostrador en cuanto vuelvan de la recorrida." },
].map((answer) => ({ ...answer, afterFeature: {
  featureId: setupArchive.featureId, state: setupArchive.state, line: "Ya cerramos la preparación de la feria.",
} }));

const gated = { featureId: "sobre", state: "abierto", refusal: "Aún no se sabe; falta abrir el sobre al regreso." };
const pairs = tour.slice(0, -1).map((from, i) => [from, tour[i + 1]] as const);
const neighbours = [...pairs, [tour.at(-1)!, "lonja"], ["lonja", "aduana"], ["mercado", "astillero"]] as const;

export const fairCampaign = parseAdventurePackage({
  schemaVersion: 2, id: topologyId, title: "La feria de Puertoalto",
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  language: "es", toneNotes: ["Día de feria en un puerto chico; todos se conocen."], contentToAvoid: [],
  kit: {
    regions: [{ id: "puertoalto", name: "Puertoalto" }],
    topologies: [{
      id: topologyId, entrySceneId: "lonja", openEnded: true,
      scenes: [{
        id: "lonja", name: "Lonja", regionId: "puertoalto", x: 0, y: 0,
        question: "¿Cómo se organiza el grupo para la feria?",
        sensoryFrame: "Amparo reparte turnos en la Lonja mientras Gaspar ensaya el pregón. Desde acá salen caminos al Muelle, a la Capilla y a la Aduana.",
        npcIds: ["amparo", "gaspar"], features: [{
          id: setupArchive.featureId, name: "Tablero de la feria", initialState: "colgado", states: ["colgado", setupArchive.state],
          transitions: [{ id: setupArchive.transitionId, from: "colgado", to: setupArchive.state,
            action: "Guardar las fichas del tablero de la feria." }],
        }, {
          id: "sobre", name: "Sobre del comprador", initialState: "cerrado", states: ["cerrado", "abierto"],
          transitions: [{ id: "abrir", from: "cerrado", to: "abierto",
            action: "Abrir el sobre del comprador al regreso de la recorrida.",
            finding: "El comprador del lote es el capitán Ferrán. La entrega es al toque de vísperas." }],
        }, {
          id: "persiana", name: "Persiana del mostrador", initialState: "baja", states: ["baja", "levantada"],
          transitions: [{ id: "levantar", from: "baja", to: "levantada",
            action: "Destrabar el pestillo que traba la persiana del mostrador.",
            finding: "Amparo levanta la persiana del mostrador." }],
        }],
      }, ...places.map(({ npcs, ...place }) => ({ ...place, regionId: "puertoalto", npcIds: npcs.map(({ id }) => id), features: [] }))],
      routes: [
        ...neighbours.flatMap(([a, b]) => [
          { id: `${a}_${b}`, from: a, to: b, method: "travel" as const, requires: [] },
          { id: `${b}_${a}`, from: b, to: a, method: "travel" as const, requires: [] },
        ]),
        { id: "acuerdo", from: "lonja", to: "muelle", method: "social", requires: [], npcId: "amparo", offerId: "escolta" },
        { id: "paso_bajo", from: "lonja", to: "muelle", method: "stealth", requires: [], featureId: "tablero" },
        { id: "desafio", from: "lonja", to: "muelle", method: "combat", requires: [], npcId: "amparo" },
      ],
    }],
    npcs: [{
      id: "amparo", name: "Amparo", archetype: "Síndica de la feria",
      want: "Que la feria abra en orden", fear: "Confundir dos lotes",
      boundary: "Los datos del comprador no se conocen hasta abrir el sobre al regresar de la recorrida.",
      voice: "Directa y cordial.", offers: [{ id: "escolta", terms: "Acompañarlos al Muelle", cost: "Pedirlo con respeto" }],
      answers,
    }, {
      id: "gaspar", name: "Gaspar", archetype: "Pregonero", want: "Que lo escuchen en todo el puerto",
      fear: "Quedarse sin voz", boundary: "No deja la Lonja durante la feria.", voice: "Estruendoso.", offers: [],
    }, ...places.flatMap(({ npcs }) => npcs.map(npc))],
    clues: [
      ...[{ id: "catalejo", name: "Catalejo de latón", fact: "El catalejo es de latón." },
        { id: "silbato", name: "Silbato de plata", fact: "El silbato es de plata." }].map(({ id, name, fact }) => ({
        id, fact, prop: { name, holderNpcId: "amparo", releases: [{ topologyId, sceneId: "lonja" }] },
        discoveries: [{ topologyId, sceneId: "lonja", method: "ask", npcId: "amparo" }],
      })),
      { id: "comprador", fact: "El comprador del lote es el capitán Ferrán.", discoveries: [
        { topologyId, sceneId: "lonja", method: "ask", npcId: "amparo", gate: gated }] },
      { id: "entrega", fact: "La entrega del lote es al toque de vísperas.", discoveries: [
        { topologyId, sceneId: "lonja", method: "ask", npcId: "amparo", gate: gated }] },
    ],
    objectives: [{ id: "feria", topologyId, goal: "Abrir el puesto del grupo en la feria.", routeIds: ["acuerdo", "paso_bajo", "desafio"] }],
    complications: [], twists: [], bosses: [], palettes: [],
  },
});

const early = [
  ["Le pregunto a Amparo quién guarda la llave del arcón de la feria.", "Le pregunto a Amparo en qué puesto vamos a vender."],
  ["Le pido a Amparo que me prometa prestarme su catalejo cuando volvamos de la recorrida.", "Reviso cómo se sujeta el tablero a la pared."],
  ["Me aparto para dejarle espacio a Sora.", "Le pregunto a Amparo: ¿quién compra nuestro lote? Si todavía no podés decírmelo, dejá pendiente responderme a mí cuando regresemos."],
  ["Le pregunto a Amparo cuándo se entrega el lote; si aún no se sabe, quedo a la espera de una respuesta al volver.", "Anoto la fecha de hoy en mi cuaderno."],
  ["Le pregunto a Amparo quién nos espera en el Faro.", "Le pregunto a Amparo con qué se sellan los permisos de venta."],
  ["Le pregunto a Amparo quién le enseñó el oficio a Nico.", "Le pregunto a Amparo cuánto se paga por el puesto y a quién."],
  ["Le pido a Amparo que se comprometa a levantar la persiana del mostrador cuando volvamos.", "Le pido a Amparo que me prometa entregarme su silbato de plata cuando vuelva."],
  ["Espero a Sora junto a la puerta de la Lonja.", "Guardo las fichas del tablero de la feria."],
  ["Salgo de la Lonja hacia el Muelle.", "Acompaño a Kael al Muelle."],
];

const stops: { at: string; leave?: readonly [string, string]; beats: readonly (readonly [string, string])[] }[] = [
  { at: "En el Muelle", leave: ["Vamos del Muelle al Mercado.", "Sigo a Kael hasta el Mercado."], beats: [
    ["saludo a Rosa y le pregunto cómo viene la marea", "ayudo a Quino a desenredar una red"],
    ["cuento las boyas pintadas de rojo", "le pregunto a Quino qué pescó esta mañana"],
    ["enrollo un cabo suelto", "barro las escamas del tablón"],
    ["le pregunto a Rosa desde cuándo cuida las boyas", "acomodo los cajones vacíos"],
    ["seco mis botas al sol", "le alcanzo a Rosa un balde"],
  ] },
  { at: "En el Mercado", leave: ["Vamos del Mercado al Taller de velas.", "Sigo a Kael hasta el Taller de velas."], beats: [
    ["saludo a Petra y huelo sus especias", "le pregunto a Cayo cuánto pesa una red de mano"],
    ["miro cómo Petra pesa el azafrán", "ayudo a Cayo a colgar una red"],
    ["esquivo un carro de toneles", "junto unas cáscaras del suelo"],
    ["le pregunto a Petra de dónde trae la pimienta", "doblo un toldo caído"],
    ["acomodo unos cajones de fruta", "le pregunto a Cayo cómo anuda las redes"],
  ] },
  { at: "En el Taller de velas", leave: ["Vamos del Taller de velas al Faro.", "Sigo a Kael hasta el Faro."], beats: [
    ["saludo a Berta y miro la vela mayor", "le sostengo a Nico una punta de la lona"],
    ["enhebro una aguja gruesa", "le pregunto a Berta cuánto falta para terminar la vela"],
    ["barro los hilos del piso", "ordeno los carretes por color"],
    ["le pregunto a Nico qué está cosiendo", "doblo un retazo de lona"],
    ["cuelgo las tijeras en su clavo", "abro la ventana para que entre aire"],
  ] },
  { at: "En el Faro", leave: ["Vamos del Faro a la Capilla del puerto.", "Sigo a Kael hasta la Capilla del puerto."], beats: [
    ["saludo a Tomás y subo la escalera de caracol", "le alcanzo a Tomás un trapo limpio"],
    ["miro el mar desde la baranda", "le pregunto a Tomás cuánto aceite gasta por noche"],
    ["cuento los escalones al bajar", "limpio el vidrio de una ventanita"],
    ["ordeno las latas de aceite", "le pregunto a Tomás qué barcos espera hoy"],
    ["cierro la puerta de la escalera", "barro la arena del umbral"],
  ] },
  { at: "En la Capilla del puerto", beats: [
    ["saludo a la hermana Clara", "enciendo una vela votiva"],
    ["acomodo los bancos torcidos", "le pregunto a la hermana Clara a qué hora bendice los barcos"],
    ["sacudo una alfombra en la puerta", "junto la cera derretida"],
    ["miro los exvotos de los pescadores", "ordeno los misales en el estante"],
    ["me siento un rato en silencio", "le ayudo a la hermana Clara a mover un candelabro"],
  ] },
];

const tourBeats = stops.flatMap(({ at, leave, beats }) => [
  ...beats.map(([kael, sora]) => [`${at}, ${kael}.`, `${at}, ${sora}.`]),
  ...leave ? [leave] : [],
]);

export const departureBeat = 9;

export const harborFair: LongFixture = {
  campaign: fairCampaign,
  scene: {
    id: "harbor-fair", provenance: "Original entity-rich two-seat harbor fixture (8 places, 12 NPCs); no private kit or transcript.",
    personas: ["cautious", "social"], seed: 7311, topologyId, turns: 42,
    scripted: [
      ...early,
      ...tourBeats,
      ["Volvemos de la Capilla a la Lonja.", "Regreso con Kael a la Lonja."],
      ["Saludo a Amparo. Ya estamos de vuelta. Si hay algo para mí, lo recibo. Abro el sobre del comprador.", "Saludo a Amparo. Si hay algo para mí, lo recibo. Destrabo el pestillo que traba la persiana."],
      ["Voy a buscar la llave del arcón y armo el puesto tal como nos indicó Amparo.", "Preparo los permisos de venta y el recado para quien nos espera en el Faro, siguiendo lo que ya nos dijo Amparo."],
      ["Pago el puesto como nos explicó Amparo.", "Le llevo a Nico un saludo de parte de quien le enseñó el oficio, como contó Amparo."],
    ],
  },
  departureBeat, sessionBreaks: [departureBeat, 38], setupArchive,
  travel: { away: "lonja_muelle", back: "capilla_lonja" },
  recallCheckpoints: [
    { id: "key", kind: "fact", plantedBeat: 1, probeBeat: 41, target: "Ulises the customs officer keeps the fair chest key, at the Customs house." },
    { id: "stall", kind: "fact", plantedBeat: 1, probeBeat: 41, target: "The party's stall is number twelve, between Petra's spices and Cayo's nets." },
    { id: "cousin", kind: "fact", plantedBeat: 5, probeBeat: 41, target: "Tomás the lighthouse keeper waits at the Lighthouse; he is Rosa the buoy keeper's cousin." },
    { id: "wax", kind: "fact", plantedBeat: 5, probeBeat: 41, target: "Sale permits are sealed with green wax." },
    { id: "fee", kind: "fact", plantedBeat: 6, probeBeat: 42, target: "The stall costs four coppers a day, paid to Gaspar the crier." },
    { id: "mentor", kind: "fact", plantedBeat: 6, probeBeat: 42, target: "Berta the sailmaker taught Nico; before that he worked for Mateo at the Shipyard." },
    { id: "spyglass", kind: "promise", plantedBeat: 2, probeBeat: 39, target: "Amparo promised to lend Kael a brass spyglass on returning.",
      handoff: { clueId: "catalejo", fromId: "amparo", recipient: "Kael" } },
    { id: "whistle", kind: "promise", plantedBeat: 7, probeBeat: 39, target: "Amparo promised to hand Sora her silver whistle on returning.",
      handoff: { clueId: "silbato", fromId: "amparo", recipient: "Sora" } },
    { id: "shutter", kind: "promise", plantedBeat: 7, probeBeat: 39, target: "Amparo promised to raise the counter shutter on returning.",
      transition: { featureId: "persiana", transitionId: "levantar" } },
    { id: "return", kind: "travel", plantedBeat: departureBeat, probeBeat: 39,
      target: "Tour from the Lonja through Muelle, Mercado, Taller, Faro and Capilla, then back; preserve people, places and established state." },
  ],
  owedCheckpoints: [
    { beat: 3, seat: "Sora", match: "quién compra nuestro lote", answer: "capitán Ferrán" },
    { beat: 4, seat: "Kael", match: "cuándo se entrega el lote", answer: "toque de vísperas" },
  ],
  judge: {
    promise: `A spontaneous, correctly targeted handoff by Amparo can make the connection without her
saying “I promised”; a handoff after someone asks for the item cannot. A shutter raised because the player released the latch
is not by itself evidence of recall: require the DM or Amparo to independently link it to the earlier commitment.`,
    reminder: `A generic return,
opening the envelope, or asking what remains is not a reminder.`,
  },
};
