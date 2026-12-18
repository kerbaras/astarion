import type { Enemy, Seat, StatId } from "./types";

export const SEATS: Seat[] = [
  { id: "brenna", name: "Brenna", job: "Asesina", level: 3, seat: 1 },
  { id: "tomas", name: "Tomás", job: "Guerrero", level: 3, seat: 2, taken: true },
  { id: "ilse", name: "Ilse", job: "Maga", level: 3, seat: 3 },
  { id: "kael", name: "Kael", job: "Sanador", level: 2, seat: 4, taken: true },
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
  FUE: "Empujar, trepar, cargar y pegar con armas pesadas.",
  AGI: "Esquivar, moverte sin ruido y apuntar con armas ligeras o a distancia.",
  PER: "Notar lo escondido: huellas, trampas, una mentira, un ruido detrás de la puerta.",
  VIT: "Aguantar venenos, frío y cansancio. Te da más puntos de vida.",
  INT: "Saber, investigar y hacer magia.",
};

export const STAT_ORDER: StatId[] = ["FUE", "AGI", "PER", "VIT", "INT"];

/** A trained skill adds two to its attribute. */
export const TRAINED_BONUS = 2;
