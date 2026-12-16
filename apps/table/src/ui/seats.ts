import { BowArrow, HeartPulse, Shield, Sparkles, Sword, Swords, Wand, Hammer } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Seat } from "../protocol/table";

const JOB_ICONS: Record<string, LucideIcon> = { Guerrero: Shield, Asesino: Swords, Mago: Sparkles, Sanador: HeartPulse };
const JOB_FEMININE: Record<string, string> = { Guerrero: "Guerrera", Asesino: "Asesina", Mago: "Maga", Sanador: "Sanadora" };
const JOB_BLURB: Record<string, string> = {
  Guerrero: "Aguanta golpes y protege al grupo",
  Asesino: "Golpes certeros desde las sombras",
  Mago: "Magia a distancia con su Intelecto",
  Sanador: "Cura heridas y sostiene al grupo",
};
const WEAPON_ICONS: Record<string, LucideIcon> = { baston: Wand, arco: BowArrow, maza: Hammer };
const SEAT_HUES = ["#e0a458", "#6fb3a8", "#a68bd8", "#d47a7a"];

export const jobIcon = (job: string): LucideIcon => JOB_ICONS[job] ?? Shield;
export const weaponIcon = (id: string): LucideIcon => WEAPON_ICONS[id] ?? Sword;
export const jobBlurb = (job: string) => JOB_BLURB[job] ?? "";

/** The engine names jobs in the masculine; heroes read in their own gender. */
export const jobLabel = (job: string, gender?: string) => (gender === "femenino" ? (JOB_FEMININE[job] ?? job) : job);

export function seatHue(seats: Seat[], id: string) {
  const index = seats.findIndex((seat) => seat.id === id);
  return SEAT_HUES[(index === -1 ? 0 : index) % SEAT_HUES.length];
}

export const STAT_NAMES = { FUE: "Fuerza", AGI: "Agilidad", PER: "Percepción", VIT: "Vitalidad", INT: "Intelecto" } as const;
