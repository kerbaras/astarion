// Plain-Spanish explanations of the sheet's terms, for players who have never
// read a character sheet. Rules live in the engine; this is only how we say them.
import type { StatId } from "../protocol/table";

export type Entry = { title: string; body: string };

export const STAT_INFO: Record<StatId, Entry> = {
  FUE: { title: "Fuerza", body: "Golpear con armas pesadas, empujar, trepar y cargar. Se suma a tus ataques cuerpo a cuerpo y a su daño." },
  AGI: { title: "Agilidad", body: "Esquivar, moverte en silencio y apuntar. Se suma a ataques a distancia o con armas ligeras, y sube tu Defensa." },
  PER: { title: "Percepción", body: "Notar lo que está escondido: huellas, trampas, una mentira, un ruido detrás de la puerta." },
  VIT: { title: "Vitalidad", body: "Aguante físico: resistir venenos, cansancio y golpes. Te da más puntos de vida." },
  INT: { title: "Intelecto", body: "Saber, investigar y lanzar magia. Se suma a los ataques mágicos y a su daño." },
};

export const TERMS = {
  PV: { title: "Puntos de vida (PV)", body: "Cuánto daño aguantás. Si llegan a 0 caés al piso y el grupo tiene que ayudarte a levantarte." },
  PM: { title: "Puntos de maná (PM)", body: "La energía para tus dones. Cada don cuesta PM; si no te alcanzan, no podés usarlo hasta recuperarlos." },
  DEF: { title: "Defensa (DEF)", body: "Lo difícil que es pegarte. Un enemigo tiene que sacar tu Defensa o más en su tirada para acertarte." },
  CD: { title: "Dificultad (CD)", body: "El número que tenés que igualar o superar con tu tirada para lograr lo que intentás." },
  Rango: { title: "Rango", body: "Tu experiencia. Se suma a tus ataques y a las pruebas de tus competencias. Sube con el nivel." },
  PX: { title: "Experiencia (PX)", body: "Lo que ganás al superar desafíos. Al juntar suficiente, subís de nivel." },
  Competencias: { title: "Competencias", body: "Lo que tu personaje sabe hacer bien. Cuando el DM te pide una prueba de una competencia tuya, sumás tu Rango." },
  Dados: { title: "Cómo se lee un dado", body: "«1d10 + INT» quiere decir: tirás un dado de 10 caras y le sumás tu Intelecto." },
} satisfies Record<string, Entry>;

export const CONDITION_INFO: Record<string, Entry> = {
  derribado: { title: "Derribado", body: "Estás en el piso: los ataques contra vos tienen Ventaja y levantarte te cuesta el movimiento." },
  aturdido: { title: "Aturdido", body: "Perdés tu próxima acción." },
  envenenado: { title: "Envenenado", body: "Tus ataques tienen Desventaja y perdés 1d4 PV al empezar cada turno." },
  asustado: { title: "Asustado", body: "No podés acercarte a lo que te asusta y tus pruebas tienen Desventaja." },
};

export const conditionInfo = (id: string): Entry =>
  CONDITION_INFO[id] ?? { title: id.charAt(0).toUpperCase() + id.slice(1), body: "Un estado que el DM aplicó a tu personaje." };

export const MODE_INFO = {
  ventaja: "Tirás dos d20 y te quedás con el más alto.",
  desventaja: "Tirás dos d20 y te quedás con el más bajo.",
};
