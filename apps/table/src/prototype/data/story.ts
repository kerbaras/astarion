import type { Entry, Handout, Paragraph, Scene } from "./types";

export const CAMPAIGN = { title: "Las Campanas de Sal", chapter: 2, chapterTitle: "La marea negra" };

export const RECAP = [
  "La campana del faro sonó sola y la farera Odalys desapareció esa misma noche.",
  "En su casa encontraron un diario mojado y un sello de cera azul.",
  "Remo, el cuidador del muelle, les abrió la escalera hacia los pilotes.",
];

export const OBJECTIVES = [
  { text: "Encontrar a Odalys antes de la marea alta", done: false },
  { text: "Averiguar quién usa el sello azul", done: false },
  { text: "Conseguir el plano del muelle", done: true },
];

export const SCENES: Scene[] = [
  { number: 1, title: "La campana que sonó sola", outcome: "Aceptaron buscar a Odalys." },
  { number: 2, title: "El mercado de redes", outcome: "Tomás cambió un favor por el plano del muelle." },
  { number: 3, title: "La casa del farero", outcome: "Encontraron el diario y el sello azul.", entryId: "s3" },
  { number: 4, title: "Bajo el muelle", outcome: "Siguen el ruido de una cadena.", entryId: "s4" },
];

export const HANDOUTS: Handout[] = [
  { id: "plano", title: "Plano del muelle", caption: "Dibujado por un pescador. Los pilotes marcados en azul no figuran en el original.", art: "muelle" },
  { id: "sello", title: "Sello de cera azul", caption: "Una campana con tres olas debajo.", art: "sello" },
  { id: "faro", title: "El faro de Salmuera", caption: "Apagado desde la noche en que sonó la campana.", art: "faro" },
  { id: "campana", title: "La campana", caption: "Bronce verde. Nadie la tocó, dicen todos.", art: "campana" },
];

export const STORY: Entry[] = [
  { id: "m1", kind: "note", text: "Mesa: esto es un prototipo. La voz, el micrófono y el resto de la mesa están simulados." },
  { id: "s3", kind: "scene", scene: 3, title: "La casa del farero", ago: "hace 40 min", plate: "faro" },
  {
    id: "n1", kind: "narration", paragraphs: [
      { text: "El diario de Odalys está hinchado de agua. La última página legible dice una sola cosa, subrayada dos veces: «Si la campana suena sola, no bajen al muelle con la marea baja»." },
    ],
  },
  { id: "p1", kind: "player", seatId: "tomas", text: "Bueno, la marea está baja. Vamos al muelle." },
  { id: "s4", kind: "scene", scene: 4, title: "Bajo el muelle", ago: "hace 12 min", plate: "pilotes" },
  {
    id: "n2", kind: "narration", paragraphs: [
      { text: "La escalera del muelle termina en el agua. Abajo, entre los pilotes, la marea dejó un pasillo de piedra negra que huele a sal vieja y a sebo quemado." },
      { text: "Las linternas tiemblan sobre la madera. Alguien pintó marcas azules en cada pilote, siempre a la altura de una mano." },
    ],
  },
  { id: "p2", kind: "player", seatId: "tomas", text: "Me acerco a la primera marca y la toco. ¿La pintura está fresca?" },
  {
    id: "n3", kind: "narration", paragraphs: [
      { text: "Seca por fuera, pero te deja la yema del dedo azul. La pintaron hoy." },
    ],
  },
  { id: "p3", kind: "player", seatId: "brenna", text: "Me quedo atrás, en la sombra, y escucho si hay algo más ahí abajo." },
  { id: "r1", kind: "roll", seatId: "brenna", label: "Percepción", die: 14, bonus: 2, dc: 13 },
  {
    id: "n4", kind: "narration", paragraphs: [
      { text: "Debajo del golpe del agua hay otro ruido: una cadena que alguien arrastra despacio, más adelante, donde el pasillo dobla." },
      { text: "Una lámpara aparece en la curva. La sostiene un hombre flaco, con botas de goma hasta la cintura." },
      { speaker: "Remo, el cuidador", text: "¿Quién baja a esta hora? El muelle está cerrado por orden del faro." },
    ],
  },
  { id: "p5", kind: "player", seatId: "ilse", text: "Offroll: ¿alguien anotó cómo se llamaba el cuidador?" },
  { id: "m2", kind: "note", text: "Mesa: Kael volvió a la mesa." },
  { id: "p4", kind: "player", seatId: "kael", text: "Le muestro el sello azul que encontramos en la casa y le pregunto si lo conoce." },
  {
    id: "n5", kind: "narration", paragraphs: [
      { text: "Remo se queda quieto. Mira el sello, después las marcas de los pilotes, y baja la lámpara." },
      { speaker: "Remo", text: "Ese sello no es del faro. Es de los que vinieron con la niebla." },
      { text: "Detrás de él, la cadena deja de sonar." },
    ],
  },
];

/** What Ciro answers after a player speaks, in order; the last one repeats. */
export const REPLIES: Paragraph[][] = [
  [
    { text: "El pasillo dobla y se abre en una cueva baja. La cadena sale del agua y se pierde en un aro de hierro clavado en la roca." },
    { text: "Al otro extremo, algo tira de ella desde abajo. Tres tirones cortos. Después, nada." },
  ],
  [
    { speaker: "Remo", text: "Yo no miento. Pero tampoco pregunto. Pagan bien por no preguntar." },
    { text: "Se le escapa una mirada hacia el agua. No hacia ustedes: hacia el agua." },
  ],
  [{ text: "En el barro hay pisadas descalzas, muchas, todas hacia el agua. Ninguna vuelve." }],
];

/** Ciro's answer to a roll he asked for, by outcome. */
export const ROLL_OUTCOMES: Record<string, { success: Paragraph[]; failure: Paragraph[] }> = {
  Percepción: {
    success: [{ text: "Entre las tablas ves una soga nueva, atada a un pilote y tensa hacia el fondo. Alguien tira de ella desde abajo." }],
    failure: [{ text: "El agua golpea los pilotes y no deja oír otra cosa. Si hay algo ahí abajo, sabe esperar." }],
  },
  default: {
    success: [{ text: "Te sale limpio. Ciro deja un segundo de silencio, como para que la mesa lo note." }],
    failure: [{ text: "No alcanza. No pasa nada grave, pero el momento se va." }],
  },
  Ataque: {
    success: [{ text: "El golpe entra limpio. El ahogado se dobla sin un ruido y de la herida sale agua de mar, no sangre." }],
    failure: [{ text: "El ahogado gira justo a tiempo y el golpe se pierde en la ropa mojada." }],
  },
};

export const COMBAT_OPENING: Entry[] = [
  { id: "c-scene", kind: "scene", scene: 5, title: "Los que vinieron con la niebla", ago: "recién" },
  {
    id: "c-n1", kind: "narration", paragraphs: [
      { text: "El agua se abre sin ruido. Dos figuras se levantan entre los pilotes, con la ropa pegada al cuerpo y los ojos blancos de sal." },
      { text: "Remo suelta la lámpara y corre hacia la escalera. Ahora el orden importa: Tomás primero." },
    ],
  },
];

/** One short beat per actor that is not you, so the fight moves on its own. */
export const COMBAT_BEATS: Record<string, { text: string; roll?: { label: string; die: number; bonus: number; dc: number } }> = {
  tomas: { text: "Tomás se planta delante del grupo y descarga el escudo contra el primer ahogado. Algo cruje adentro del pecho mojado.", roll: { label: "Ataque", die: 15, bonus: 4, dc: 12 } },
  "ahogado-1": { text: "El ahogado no grita. Estira los brazos hacia Tomás y le agarra el escudo con dedos que no sienten el golpe." },
  kael: { text: "Kael apoya la mano en la espalda de Ilse y murmura una oración corta. El frío se le va de los labios." },
  "ahogado-2": { text: "El segundo ahogado avanza por el agua hacia Ilse, más rápido de lo que debería." },
  ilse: { text: "Ilse retrocede dos pasos hasta la pared y levanta el bastón." },
  brenna: { text: "Brenna se pierde en la sombra de un pilote y aparece detrás del ahogado." },
};
