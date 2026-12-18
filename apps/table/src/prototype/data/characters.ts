import type { Character } from "./types";

const brenna: Character = {
  seatId: "brenna",
  pronoun: "ella",
  hp: 18, maxHp: 24, mp: 4, maxMp: 8, defense: 14, rank: 2, xp: 40, nextXp: 100, inspiration: 1,
  stats: { FUE: 0, AGI: 3, PER: 2, VIT: 1, INT: 0 },
  skills: [
    { name: "Atletismo", stat: "FUE" },
    { name: "Sigilo", stat: "AGI", trained: true },
    { name: "Cerraduras", stat: "AGI", trained: true },
    { name: "Acrobacia", stat: "AGI" },
    { name: "Buscar", stat: "PER", trained: true },
    { name: "Intuición", stat: "PER" },
    { name: "Aguante", stat: "VIT" },
    { name: "Engaño", stat: "INT", trained: true },
  ],
  conditions: [{ name: "Empapada", effect: "−1 a Sigilo hasta que te seques junto a un fuego." }],
  gifts: [
    {
      id: "paso-de-sombra", name: "Paso de sombra", cost: 3,
      summary: "Desaparecés en una sombra y salís por otra cercana. Tu próximo ataque tiene Ventaja.",
      range: "Hasta 6 m, entre dos sombras", duration: "Instantáneo", tip: "Cuando un enemigo te tiene acorralada o un aliado necesita que lo flanquees.",
      effect: "Te movés sin provocar ataques. Si atacás antes de que termine tu próximo turno, tirás dos d20 y te quedás con el más alto.",
    },
    {
      id: "golpe-a-traicion", name: "Golpe a traición", cost: 2,
      summary: "Si el blanco no te vio o tiene a un aliado tuyo al lado, sumás 1d6 al daño.",
      range: "Cuerpo a cuerpo", duration: "Un ataque", tip: "Después de Paso de sombra, o cuando Tomás ya está trabado con el blanco.",
      effect: "Sumá 1d6 de daño a un ataque que acierte. No se acumula con otros golpes por sorpresa.",
    },
    {
      id: "ojo-de-cerradura", name: "Ojo de cerradura", cost: 1,
      summary: "Mirás un mecanismo un momento y entendés cómo está armado.",
      range: "Lo que tocás", duration: "Un minuto", tip: "Antes de abrir un cofre o una puerta que nadie usa hace años.",
      effect: "Tu próxima prueba de Cerraduras o para encontrar una trampa tiene Ventaja.",
    },
    {
      id: "nube-de-hollin", name: "Nube de hollín", cost: 6,
      summary: "Rompés una cápsula y una nube negra tapa todo a tu alrededor.",
      range: "Un círculo de 4 m", duration: "Hasta tu próximo turno", tip: "Para cortar una línea de tiro o escapar con el grupo.",
      effect: "Nadie ve a través de la nube. Los que están adentro tienen Desventaja para atacar.",
    },
    {
      id: "danza-de-cuchillos", name: "Danza de cuchillos", cost: 4, level: 4,
      summary: "Dos ataques con dagas contra dos blancos distintos.",
      range: "Cuerpo a cuerpo", duration: "Tu turno", tip: "Cuando el grupo está rodeado.",
      effect: "Hacés un ataque con cada daga; cada uno a un blanco distinto a tu alcance.",
    },
    {
      id: "veneno-lento", name: "Veneno lento", cost: 3, level: 4,
      summary: "Untás la hoja: el próximo blanco que cortes se debilita turno a turno.",
      range: "Tu arma", duration: "Tres turnos del blanco", tip: "Contra algo grande que no vas a tumbar en un golpe.",
      effect: "El blanco pierde 1d4 PV al empezar cada uno de sus turnos.",
    },
  ],
  items: [
    { id: "dagas", name: "Dagas de hoja negra", kind: "arma", count: 2, detail: "Ataque +5 · Daño 1d6 + 3", use: "Ataco con las dagas", lore: "Forjadas en Salmuera; la hoja no brilla con la luz de una linterna." },
    { id: "arco", name: "Arco corto", kind: "arma", detail: "Ataque +5 · Daño 1d8 + 3 · 24 m", use: "Disparo el arco", lore: "Doce flechas en la aljaba." },
    { id: "cuero", name: "Cuero curtido", kind: "armadura", detail: "Defensa 14 · Puesta", lore: "Liviano y silencioso. Mojado, rechina un poco." },
    { id: "pocion", name: "Poción de vida", kind: "consumible", count: 2, detail: "Recuperás 2d4 + 2 PV", use: "Tomo una poción de vida" },
    { id: "tonico", name: "Tónico de maná", kind: "consumible", count: 1, detail: "Recuperás 3 PM", use: "Tomo el tónico de maná" },
    { id: "ganzuas", name: "Ganzúas", kind: "herramienta", count: 6, detail: "Para Cerraduras; una se rompe si fallás por 5 o más" },
    { id: "soga", name: "Soga de cáñamo", kind: "herramienta", detail: "15 m, con gancho" },
    { id: "sello", name: "Sello de cera azul", kind: "historia", detail: "Lo encontraron en la casa del farero", art: "sello", lore: "Una campana con tres olas debajo. Remo dice que no es del faro." },
    { id: "diario", name: "Diario mojado de Odalys", kind: "historia", detail: "Las últimas páginas están arrancadas", lore: "«Si la campana suena sola, no bajen al muelle con la marea baja.»" },
  ],
  coins: 34,
  lines: [
    "Me pego a la pared y sigo el ruido de la cadena sin hacer ruido.",
    "Le digo a Remo, bajito: si nos mentís, la marea no va a ser lo único que suba.",
    "Busco en el piso marcas frescas: pisadas, algo arrastrado.",
  ],
  combatLine: "Paso de sombra hasta la espalda del ahogado más cercano y le clavo las dagas.",
  callout: "¡Ilse, tenés uno atrás!",
  attack: { stat: "AGI", bonus: 5 },
};

const ilse: Character = {
  seatId: "ilse",
  pronoun: "ella",
  hp: 5, maxHp: 20, mp: 9, maxMp: 12, defense: 12, rank: 2, xp: 55, nextXp: 100, inspiration: 0,
  stats: { FUE: -1, AGI: 1, PER: 1, VIT: 0, INT: 3 },
  skills: [
    { name: "Atletismo", stat: "FUE" },
    { name: "Acrobacia", stat: "AGI" },
    { name: "Intuición", stat: "PER" },
    { name: "Aguante", stat: "VIT" },
    { name: "Arcanos", stat: "INT", trained: true },
    { name: "Historia", stat: "INT", trained: true },
    { name: "Investigación", stat: "INT", trained: true },
  ],
  conditions: [{ name: "Escalofrío", effect: "Tus pruebas de Vitalidad tienen Desventaja hasta descansar." }],
  gifts: [
    {
      id: "chispa", name: "Chispa de sal", cost: 1,
      summary: "Una chispa blanca que quema y deja ver lo que está escondido en la sal.",
      range: "18 m", duration: "Instantáneo", tip: "Para pegar desde lejos sin gastar casi nada.",
      effect: "Ataque mágico: 1d8 + INT. Si acierta, el blanco brilla y no puede esconderse este turno.",
    },
    {
      id: "lengua", name: "Lengua de las mareas", cost: 3,
      summary: "Entendés y hablás con cualquier cosa que haya vivido en el agua.",
      range: "Lo que te escucha", duration: "Diez minutos", tip: "Con los ahogados, si todavía queda algo de ellos adentro.",
      effect: "Podés hacer preguntas y entender las respuestas. No los obliga a contestar.",
    },
    {
      id: "muro", name: "Muro de bruma", cost: 4,
      summary: "Levantás una pared de niebla espesa que nada atraviesa con fuerza.",
      range: "Una línea de 6 m", duration: "Hasta el final de la escena", tip: "Para partir una pelea en dos.",
      effect: "Atravesar el muro cuesta todo el movimiento. Ataques a través de él tienen Desventaja.",
    },
    {
      id: "rayo-del-faro", name: "Rayo del faro", cost: 5, level: 4,
      summary: "Una línea de luz que quema todo lo que toca.",
      range: "Línea de 18 m", duration: "Instantáneo", tip: "Contra varios enemigos en fila.",
      effect: "Cada blanco en la línea prueba Agilidad CD 13 o recibe 3d6.",
    },
  ],
  items: [
    { id: "baston", name: "Bastón de deriva", kind: "arma", detail: "Ataque +3 · Daño 1d6 + 1", use: "Golpeo con el bastón", lore: "Madera que el mar devolvió a la playa." },
    { id: "tunica", name: "Túnica forrada", kind: "armadura", detail: "Defensa 12 · Puesta" },
    { id: "pocion", name: "Poción de vida", kind: "consumible", count: 1, detail: "Recuperás 2d4 + 2 PV", use: "Tomo una poción de vida" },
    { id: "tiza", name: "Tiza de sal", kind: "herramienta", count: 3, detail: "Dibuja un círculo que los ahogados no cruzan por un minuto", use: "Dibujo un círculo de sal" },
    { id: "sello", name: "Sello de cera azul", kind: "historia", detail: "Brenna tiene el original; vos un calco", art: "sello" },
  ],
  coins: 12,
  lines: [
    "Uso Lengua de las mareas y le pregunto a la marca azul quién la pintó.",
    "Offroll: ¿la marea sube rápido acá? Quiero saber cuánto tiempo tenemos.",
    "Me quedo cerca de Kael; no me da el cuerpo para otro golpe.",
  ],
  combatLine: "Le tiro una Chispa de sal al ahogado que va hacia Kael.",
  callout: "¡Tomás, agachate!",
  attack: { stat: "INT", bonus: 5 },
};

export const CHARACTERS: Record<string, Character> = { brenna, ilse };
