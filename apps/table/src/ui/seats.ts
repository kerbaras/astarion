import { HeartPulse, Shield, Sparkles, Swords } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Seat } from "../protocol/table";

const JOB_ICONS: Record<string, LucideIcon> = { Guerrero: Shield, Asesino: Swords, Mago: Sparkles, Sanador: HeartPulse };
const SEAT_HUES = ["#e0a458", "#6fb3a8", "#a68bd8", "#d47a7a"];

export const jobIcon = (job: string): LucideIcon => JOB_ICONS[job] ?? Shield;

export function seatHue(seats: Seat[], id: string) {
  const index = seats.findIndex((seat) => seat.id === id);
  return SEAT_HUES[(index === -1 ? 0 : index) % SEAT_HUES.length];
}

export const STAT_NAMES = { FUE: "Fuerza", AGI: "Agilidad", PER: "Percepción", VIT: "Vitalidad", INT: "Intelecto" } as const;
