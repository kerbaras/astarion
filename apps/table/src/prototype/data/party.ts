import type { Enemy, Seat, StatId } from "./types";

export const SEATS: Seat[] = [
  { id: "brenna", name: "Brenna", job: "Asesina", level: 3, hue: "#D9A441" },
  { id: "tomas", name: "Tomás", job: "Guerrero", level: 3, hue: "#6FB3D9", taken: true },
  { id: "ilse", name: "Ilse", job: "Maga", level: 3, hue: "#B98EDB" },
  { id: "kael", name: "Kael", job: "Sanador", level: 2, hue: "#8FBF6A", taken: true },
];

export const ENEMIES: Enemy[] = [
  { id: "ahogado-1", name: "Ahogado" },
  { id: "ahogado-2", name: "Ahogado" },
];

/** Strict initiative order for the demo fight, by id. */
export const INITIATIVE = ["tomas", "ahogado-1", "brenna", "kael", "ahogado-2", "ilse"];

export const seat = (id: string) => SEATS.find((candidate) => candidate.id === id);
export const actorName = (id: string) => seat(id)?.name ?? ENEMIES.find((enemy) => enemy.id === id)?.name ?? id;

export const STAT_NAMES: Record<StatId, string> = { FUE: "Fuerza", AGI: "Agilidad", PER: "Percepción", VIT: "Vitalidad", INT: "Intelecto" };

export const STAT_HELP: Record<StatId, string> = {
  FUE: "Empujar, trepar, cargar y pegar con armas pesadas. Se suma a esos ataques y a su daño.",
  AGI: "Esquivar, moverte sin ruido y apuntar. Se suma a ataques con armas ligeras o a distancia.",
  PER: "Notar lo escondido: huellas, trampas, una mentira, un ruido detrás de la puerta.",
  VIT: "Aguantar venenos, frío y cansancio. Te da más puntos de vida.",
  INT: "Saber, investigar y hacer magia. Se suma a los ataques mágicos y a su daño.",
};

export const STAT_ORDER: StatId[] = ["FUE", "AGI", "PER", "VIT", "INT"];
