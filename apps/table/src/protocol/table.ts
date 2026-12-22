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

export type Item = {
  id: string;
  name: string;
  detail?: string;
  equipped?: boolean;
  /** Weapon damage dice, e.g. "1d10"; attacks add the best of `stats` and Rango. */
  damage?: string;
  stats?: StatId[];
};

export type Sheet = {
  id: string;
  name: string;
  job: string;
  gender?: string;
  level: number;
  xp: number;
  inspiration?: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  defense?: number;
  /** Rango: added to trained checks and attacks. */
  rank?: number;
  stats: Record<StatId, number>;
  skills: Skill[];
  abilities: Ability[];
  inventory: { weapons: Item[]; armor: Item[]; consumables: (Item & { count: number })[]; items?: (Item & { count: number })[]; coins: number };
  conditions: string[];
  down: boolean;
  system?: {
    label: string;
    defenseLabel: string;
    showVitals?: false;
    attributes: { id?: string; label: string; value: number; detail?: string }[];
    facts: { label: string; value: string }[];
    resources: { label: string; remaining: number; max: number }[];
  };
};

export type Seat = { id: string; name: string; job: string };

export type Handout = {
  id: string;
  kind: "map" | "image" | "handout";
  title: string;
  caption: string;
  src: string;
};

/** One named part of a roll's modifier, e.g. { label: "PER", value: 0 }. */
export type RollTerm = { label: string; value: number };

/** Ventaja rolls 2d20 and keeps the higher; Desventaja keeps the lower. */
export type RollMode = "normal" | "ventaja" | "desventaja";

export type RollDiceGroup = {
  count: number;
  sides: number;
  faces: number[] | null;
  total: number;
  mode?: RollMode;
  natural?: 1 | 20;
};

export type RollRequest = {
  id: string;
  playerId: string;
  label: string;
  sides: number;
  modifier: number;
  /** How `modifier` adds up, so the player can check it. */
  terms?: RollTerm[];
  mode?: RollMode;
  dc?: number;
};

export type HostedRoll = {
  rollId: string;
  label: string;
  roll: string;
  instructions: string;
  dice: { count: number; sides: number; keep?: "highest" | "lowest"; terms: RollTerm[] };
};

export type HostedPause = {
  cause: "host" | "narration";
  retryable: boolean;
  narrationOnly: boolean;
  seatSafe: boolean;
  actionsSaved: boolean;
};

export type HostedTurn = {
  phase: "lobby" | "waiting" | "resolving" | "retryable" | "finished";
  canAct: boolean;
  canAside?: boolean;
  /** The host transcribes held voice clips into typed messages. */
  speech?: boolean;
  pauseReason?: string;
  pause?: HostedPause;
  freeFlow?: boolean;
  /** Other seats typing or holding push-to-talk right now. */
  composing?: { name: string; kind: "typing" | "talking" }[];
  paused?: boolean;
  ready: boolean;
  combat: { actorId: string | null; actorName: string | null; initiative?: string } | null;
  manualRolls: boolean;
  roll: HostedRoll | null;
};

export type Receipt =
  | { kind: "accepted" }
  | { kind: "rejected"; error: string; pendingRoll?: true }
  | { kind: "query"; answer: string };

/** How a hosted game finished and what the party achieved, told on every seat's closing screen. */
export type TableEnding = { outcome: "completed" | "defeated" | "stalled" | "closed"; recap: string[] };

export type TableEvent =
  | { kind: "seats"; seats: Seat[] }
  | { kind: "scene"; name: string; frame?: string; clues?: string[]; snapshot?: true }
  | { kind: "turn"; turn: number; phase: "collecting" | "resolving" | "combat"; deadline?: number | null; hosted?: HostedTurn }
  | { kind: "table_note"; id: string; text: string; turn?: number }
  | { kind: "narration"; id: string; turn: number; text: string; audio?: { cursor: number; segments: number; chars?: number[] } }
  | { kind: "action"; id: string; turn: number; playerId: string; text: string; inputId?: string }
  | {
      kind: "roll";
      id: string;
      turn: number;
      playerId: string;
      label: string;
      sides: number;
      rolls: number[];
      modifier: number;
      terms?: RollTerm[];
      mode?: RollMode;
      total: number;
      dc?: number;
      success?: boolean;
      snapshot?: true;
      /** Echoes the intent that produced this event, so its sender can recognise it. */
      inputId?: string;
    }
  | { kind: "roll_result"; id: string; text: string; dice: RollDiceGroup[]; snapshot?: true }
  | { kind: "roll_request"; request: RollRequest }
  | { kind: "sheet"; sheet: Sheet }
  | { kind: "handout"; handout: Handout; present?: boolean }
  | { kind: "ending"; ending: TableEnding };

/** What the player submits. `inputId` is unique per submission; the DM echoes it back. */
export type PlayerIntent =
  | { kind: "action"; playerId: string; inputId: string; turn: number; text: string }
  | {
      kind: "roll";
      playerId: string;
      inputId: string;
      turn: number;
      requestId?: string;
      sides: number;
      rolls: number[];
      modifier: number;
      mode?: RollMode;
    }
  | { kind: "ready"; playerId: string; inputId: string; turn: number };

export type HostedIntent =
  | { kind: "query"; playerId: string; inputId: string; turn: number; text: string }
  | { kind: "roll_answer"; playerId: string; inputId: string; turn: number; rollId: string; answer?: string };

/** The die a roll keeps: both Ventaja and Desventaja roll two d20. */
export function keptDie(rolls: number[], mode: RollMode = "normal") {
  if (mode === "ventaja") return Math.max(...rolls);
  if (mode === "desventaja") return Math.min(...rolls);
  return rolls.reduce((sum, value) => sum + value, 0);
}

export function asHistory(event: TableEvent): TableEvent {
  return event.kind === "roll" || event.kind === "roll_result" ? { ...event, snapshot: true } : event;
}

/** Only this participant may publish table events; players publish intents. */
export const DM_IDENTITY = "dm";
export const TABLE_TOPIC = "astarion.table";
export const INTENT_TOPIC = "astarion.intent";

export function isTableEvent(value: unknown): value is TableEvent {
  return typeof value === "object" && value !== null && typeof (value as { kind?: unknown }).kind === "string";
}
