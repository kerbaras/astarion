// Player-facing table protocol. Every source (a recorded game, a LiveKit room,
// the hosted game server) speaks this vocabulary, so the UI never learns where
// events come from. Nothing here carries authority: the engine stays canon.

export const STAT_IDS = ["FUE", "AGI", "PER", "VIT", "INT"] as const;
export type StatId = (typeof STAT_IDS)[number];

export type Skill = { id: string; label: string };

export type Ability = {
  id: string;
  name: string;
  cost: number;
  summary: string;
  tier: number;
  learned: boolean;
};

export type Item = { id: string; name: string; detail?: string; equipped?: boolean };

export type Sheet = {
  id: string;
  name: string;
  job: string;
  gender?: string;
  level: number;
  xp: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  defense?: number;
  stats: Record<StatId, number>;
  skills: Skill[];
  abilities: Ability[];
  inventory: { weapons: Item[]; armor: Item[]; consumables: (Item & { count: number })[]; coins: number };
  conditions: string[];
  down: boolean;
};

export type Seat = { id: string; name: string; job: string };

export type Handout = {
  id: string;
  kind: "map" | "image";
  title: string;
  caption: string;
  src: string;
};

export type RollRequest = {
  id: string;
  playerId: string;
  label: string;
  sides: number;
  modifier: number;
  dc?: number;
};

export type TableEvent =
  | { kind: "seats"; seats: Seat[] }
  | { kind: "scene"; name: string; frame?: string }
  | { kind: "turn"; turn: number; phase: "collecting" | "resolving" | "combat"; deadline?: number | null }
  | { kind: "narration"; id: string; turn: number; text: string }
  | { kind: "action"; id: string; turn: number; playerId: string; text: string }
  | {
      kind: "roll";
      id: string;
      turn: number;
      playerId: string;
      label: string;
      sides: number;
      rolls: number[];
      modifier: number;
      total: number;
      dc?: number;
      success?: boolean;
    }
  | { kind: "roll_request"; request: RollRequest }
  | { kind: "sheet"; sheet: Sheet }
  | { kind: "handout"; handout: Handout };

export type PlayerIntent =
  | { kind: "action"; playerId: string; text: string }
  | { kind: "roll"; playerId: string; requestId?: string; sides: number; rolls: number[]; modifier: number }
  | { kind: "ready"; playerId: string };

/** Only this participant may publish table events; players publish intents. */
export const DM_IDENTITY = "dm";
export const TABLE_TOPIC = "astarion.table";
export const INTENT_TOPIC = "astarion.intent";

export function isTableEvent(value: unknown): value is TableEvent {
  return typeof value === "object" && value !== null && typeof (value as { kind?: unknown }).kind === "string";
}
