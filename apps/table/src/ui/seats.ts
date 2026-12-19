import type { Seat } from "../protocol/table";

const JOB_FEMININE: Record<string, string> = { Guerrero: "Guerrera", Asesino: "Asesina", Mago: "Maga", Sanador: "Sanadora" };
const JOB_BLURB: Record<string, string> = {
  Guerrero: "Aguanta golpes y protege al grupo",
  Asesino: "Golpes certeros desde las sombras",
  Mago: "Magia a distancia con su Intelecto",
  Sanador: "Cura heridas y sostiene al grupo",
};
const SEAT_COUNT = 5;

export const jobBlurb = (job: string) => JOB_BLURB[job] ?? "";

/** The engine names jobs in the masculine; heroes read in their own gender. */
export const jobLabel = (job: string, gender?: string) => (gender === "femenino" ? (JOB_FEMININE[job] ?? job) : job);

/** Seat identity: the `a-seat-N` class that colours a player's disc and line, in seating order. */
export function seatClass(seats: Seat[], id: string) {
  const index = seats.findIndex((seat) => seat.id === id);
  return `a-seat-${((index === -1 ? 0 : index) % SEAT_COUNT) + 1}`;
}

export const STAT_NAMES = { FUE: "Fuerza", AGI: "Agilidad", PER: "Percepción", VIT: "Vitalidad", INT: "Intelecto" } as const;
