import type { Persona } from "./eval-table.js";

export type QualityScene = {
  id: string;
  provenance: string;
  personas: Persona[];
  seed: number;
  turns: number;
  topologyId: string;
  scripted: readonly (readonly string[])[];
};

export const qualityScenes: readonly QualityScene[] = [
  {
    id: "two-seat-follow-through",
    provenance: "Original two-player proxy for Kerb's reported disconnected Icespire session; not a transcript replay.",
    personas: ["cautious", "social"],
    seed: 5101,
    turns: 3,
    topologyId: "primeros_encargos",
    scripted: [
      ["Me agacho al borde del barro: ¿el surco que veo es de una rueda o de algo arrastrado?",
        "Me acerco a la vecina. ¿Viste quién pasó por la plaza antes de que empezara a llover?"],
    ],
  },
  {
    id: "opening-public-notice",
    provenance: "Original Icespire-style opening: two different goals at a village job board.",
    personas: ["beginner", "social"],
    seed: 5102,
    turns: 3,
    topologyId: "primeros_encargos",
    scripted: [
      ["Leo el tablón. ¿Cuál de estos encargos parece más urgente y qué dice el aviso de ese encargo?",
        "Saludo a la vecina. ¿Hay un lugar seco donde podamos hablar antes de salir?"],
    ],
  },
];
