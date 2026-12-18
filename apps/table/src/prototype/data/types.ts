// Shapes for the «La Cinta» design prototype. Demo content only: nothing here
// comes from or goes to the engine.

export type StatId = "FUE" | "AGI" | "PER" | "VIT" | "INT";

export type Seat = { id: string; name: string; job: string; level: number; hue: string; taken?: boolean };

export type Enemy = { id: string; name: string };

export type Gift = {
  id: string;
  name: string;
  cost: number;
  summary: string;
  range: string;
  duration: string;
  effect: string;
  tip: string;
  /** Learned gifts are usable now; the rest unlock at `level`. */
  level?: number;
};

export type Item = {
  id: string;
  name: string;
  kind: "arma" | "armadura" | "consumible" | "herramienta" | "historia";
  detail: string;
  count?: number;
  use?: string;
  lore?: string;
  plate?: PlateId;
};

export type Condition = { name: string; effect: string };

export type Character = {
  seatId: string;
  pronoun: "ella" | "él";
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  defense: number;
  rank: number;
  xp: number;
  nextXp: number;
  inspiration: number;
  stats: Record<StatId, number>;
  skills: string[];
  conditions: Condition[];
  gifts: Gift[];
  items: Item[];
  coins: number;
  /** What the simulated push-to-talk "transcribes", in order. */
  lines: string[];
  combatLine: string;
  callout: string;
  attack: { stat: StatId; bonus: number };
};

export type PlateId = "faro" | "muelle" | "sello" | "pilotes" | "campana" | "mercado";

export type Paragraph = { text: string; speaker?: string };

export type Entry =
  | { id: string; kind: "scene"; scene: number; title: string; ago: string; plate?: PlateId }
  | { id: string; kind: "narration"; paragraphs: Paragraph[] }
  | { id: string; kind: "player"; seatId: string; text: string; callout?: boolean }
  | { id: string; kind: "roll"; seatId: string; label: string; die: number; bonus: number; dc?: number; physical?: boolean }
  | { id: string; kind: "ooc"; text: string }
  | { id: string; kind: "request"; seatId: string; label: string; bonus: number; dc: number; resolved?: boolean };

export type Scene = { number: number; title: string; outcome: string; entryId?: string };

export type Handout = { id: string; title: string; caption: string; plate: PlateId };
