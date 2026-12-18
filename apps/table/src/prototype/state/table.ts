// The prototype's whole table state as one reducer. Timers live in
// useSimulation; this file only says what each simulated event does.
import { CHARACTERS } from "../data/characters";
import { actorName, INITIATIVE, STAT_NAMES } from "../data/party";
import { COMBAT_BEATS, COMBAT_OPENING, REPLIES, ROLL_OUTCOMES, STORY } from "../data/story";
import type { Entry, Paragraph } from "../data/types";

export type Mode = "exploracion" | "combate";
export type Narration = "idle" | "thinking" | "speaking" | "paused";
export type Ptt = "ready" | "recording" | "cancelling" | "transcribing";
export type MicMode = "ptt" | "llamada";
export type Request = { label: string; command: string; why: string; bonus: number; dc: number };
export type PersonajeTab = "ficha" | "grimorio" | "bolso";

/** Ciro's reading speeds, cycled from the narrator strip. */
export const SPEEDS = [1, 1.25, 1.5] as const;
export type Speed = (typeof SPEEDS)[number];

type Cue = { paragraphs: Paragraph[]; then?: "nextTurn" | { request: Request } };

export type TableState = {
  seatId: string;
  mode: Mode;
  round: number;
  turn: number;
  entries: Entry[];
  queue: Cue[];
  narration: Narration;
  /** The narration entry Ciro is reading and how far he got. */
  speaking?: { entryId: string; paragraph: number; then?: Cue["then"] };
  speed: Speed;
  voice: boolean;
  voiceError: boolean;
  /** Prototype state: the browser said no to the microphone. */
  micDenied: boolean;
  mic: MicMode;
  muted: boolean;
  callSpeaking: boolean;
  ptt: Ptt;
  /** The line just sent, while it travels to the table (the dock shows «Enviado»). */
  sending?: string;
  draft?: string;
  request?: Request;
  /** Someone else holding the floor in exploration. */
  other?: string;
  reconnecting: boolean;
  ended: boolean;
  /** Inspiración tokens held: starts from the sheet, a failed roll earns one (hold at most one). */
  inspiration: number;
  /** The Personaje tab you last opened, kept for the session. */
  tab: PersonajeTab;
  empty: boolean;
  lineIndex: number;
  replyIndex: number;
  counter: number;
};

export type Action =
  | { type: "mode"; mode: Mode }
  | { type: "think" }
  | { type: "speak" }
  | { type: "advance" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "skip" }
  | { type: "speed" }
  | { type: "voice"; on: boolean }
  | { type: "voiceError"; on: boolean }
  | { type: "micDenied"; on: boolean }
  | { type: "pttStart" }
  | { type: "pttCancelling"; on: boolean }
  | { type: "pttRelease" }
  | { type: "pttSend" }
  | { type: "send"; text: string }
  | { type: "settle" }
  | { type: "draft"; text?: string }
  | { type: "request"; request: Request }
  | { type: "roll"; die: number; physical: boolean }
  | { type: "passTurn" }
  | { type: "actorBeat" }
  | { type: "mic"; mode: MicMode }
  | { type: "mute" }
  | { type: "callSpeak"; on: boolean }
  | { type: "other"; name?: string }
  | { type: "reconnecting"; on: boolean }
  | { type: "ended"; on: boolean }
  | { type: "tab"; tab: PersonajeTab }
  | { type: "empty"; on: boolean };

export function initialState(seatId: string): TableState {
  return {
    seatId, mode: "exploracion", round: 1, turn: 0, entries: STORY, queue: [], narration: "idle", speed: 1,
    voice: true, voiceError: false, micDenied: false, mic: "ptt", muted: false, callSpeaking: false, ptt: "ready",
    reconnecting: false, ended: false, empty: false, inspiration: CHARACTERS[seatId].inspiration, tab: "ficha", lineIndex: 0, replyIndex: 0, counter: 0,
  };
}

export const currentActor = (state: TableState) => INITIATIVE[state.turn];
export const isMyTurn = (state: TableState) => state.mode === "combate" && currentActor(state) === state.seatId;
export const nextActor = (state: TableState) => INITIATIVE[(state.turn + 1) % INITIATIVE.length];
export const voiceLive = (state: TableState) => state.voice && !state.voiceError;

export type NarrationControl = "pause" | "resume" | "skip";

/** Controls over Ciro's voice while he narrates or waits paused, the same in push-to-talk and call mode. */
export function narrationControls(state: TableState): NarrationControl[] {
  if (state.narration !== "speaking" && state.narration !== "paused") return [];
  const toggle = state.narration === "paused" ? "resume" : "pause";
  return voiceLive(state) ? [toggle, "skip"] : [toggle];
}

/** Paragraphs of an entry the reader should show right now. */
export function visibleParagraphs(state: TableState, entry: Entry & { kind: "narration" }) {
  return state.speaking?.entryId === entry.id ? entry.paragraphs.slice(0, state.speaking.paragraph + 1) : entry.paragraphs;
}

const id = (state: TableState, prefix: string) => `${prefix}-${state.counter}`;

function enqueue(state: TableState, cue: Cue): TableState {
  return { ...state, queue: [...state.queue, cue] };
}

function finishCue(state: TableState, then: Cue["then"]): TableState {
  if (!then) return state;
  if (then === "nextTurn") return nextTurn(state);
  const request = then.request;
  const entry: Entry = { id: id(state, "q"), kind: "request", seatId: state.seatId, ...request };
  return { ...state, counter: state.counter + 1, request, entries: [...state.entries, entry] };
}

function nextTurn(state: TableState): TableState {
  const turn = (state.turn + 1) % INITIATIVE.length;
  return { ...state, turn, round: turn === 0 ? state.round + 1 : state.round };
}

function sendLine(state: TableState, text: string): TableState {
  const callout = state.mode === "combate" && !isMyTurn(state);
  const entry: Entry = { id: id(state, "p"), kind: "player", seatId: state.seatId, text, callout };
  return { ...state, counter: state.counter + 1, entries: [...state.entries, entry], sending: entry.id, ptt: "ready" as const, callSpeaking: false };
}

/** Ciro's answer to whatever the player just said, once it reaches the table. A quick callout gets none. */
function replyTo(state: TableState, sent?: Entry): TableState {
  if (sent?.kind === "player" && sent.callout) return state;
  const sheet = CHARACTERS[state.seatId];
  if (isMyTurn(state)) {
    const request: Request = { label: "Ataque", command: "Tirá para atacar", why: "El ahogado está a tu alcance", bonus: sheet.attack.bonus, dc: 12 };
    return enqueue(state, { paragraphs: [{ text: "Ciro mira la mesa. «A ver si te sale: tirá para atacar.»" }], then: { request } });
  }
  const reply = REPLIES[Math.min(state.replyIndex, REPLIES.length - 1)];
  return enqueue({ ...state, replyIndex: state.replyIndex + 1 }, { paragraphs: reply });
}

/** A roll request stops being rollable once it is rolled or the scene moves on. */
function resolveRequests(entries: Entry[]): Entry[] {
  return entries.map((entry) => (entry.kind === "request" && !entry.resolved ? { ...entry, resolved: true } : entry));
}

/** Whether the open call can take your voice now: unmuted, not blocked, and Ciro not thinking or speaking. */
export function canSpeakInCall(state: TableState) {
  const ciroHasFloor = state.narration === "thinking" || state.narration === "speaking";
  return state.mic === "llamada" && !state.muted && !state.micDenied && !state.reconnecting && !state.ended && !ciroHasFloor;
}

/** Your combat turn is waiting on you (not on Ciro, a roll, or your own speech): its clock runs and you may pass. */
export function turnAwaitsYou(state: TableState) {
  const { narration, queue, sending, request, ptt, ended, callSpeaking } = state;
  return isMyTurn(state) && narration === "idle" && queue.length === 0 && !sending && !request && ptt === "ready" && !ended && !callSpeaking;
}

/** The simulated transcript of what you just said, by voice or in the call. */
function sendTranscript(state: TableState): TableState {
  const sheet = CHARACTERS[state.seatId];
  if (state.mode === "combate") return sendLine(state, isMyTurn(state) ? sheet.combatLine : sheet.callout);
  return sendLine({ ...state, lineIndex: state.lineIndex + 1 }, sheet.lines[state.lineIndex % sheet.lines.length]);
}

export function reducer(state: TableState, action: Action): TableState {
  switch (action.type) {
    case "mode": {
      if (action.mode === state.mode) return state;
      if (action.mode === "exploracion") return { ...state, mode: "exploracion", request: undefined, queue: [], entries: resolveRequests(state.entries) };
      const fight = COMBAT_OPENING.map((entry) => ({ ...entry, id: `${entry.id}-${state.counter}` }));
      const [scene, opening] = fight;
      return {
        ...state, mode: "combate", round: 1, turn: 0, other: undefined, request: undefined, counter: state.counter + 1,
        entries: [...resolveRequests(state.entries), scene],
        queue: [{ paragraphs: opening.kind === "narration" ? opening.paragraphs : [] }],
      };
    }
    case "think":
      return { ...state, narration: "thinking" };
    case "speak": {
      const [cue, ...rest] = state.queue;
      if (!cue) return { ...state, narration: "idle" };
      const entry: Entry = { id: id(state, "n"), kind: "narration", paragraphs: cue.paragraphs };
      const base = { ...state, queue: rest, counter: state.counter + 1, entries: [...state.entries, entry] };
      if (!voiceLive(state)) return finishCue({ ...base, narration: "idle", speaking: undefined }, cue.then);
      return { ...base, narration: "speaking", speaking: { entryId: entry.id, paragraph: 0, then: cue.then } };
    }
    case "advance": {
      const speaking = state.speaking;
      if (!speaking) return state;
      const entry = state.entries.find((candidate) => candidate.id === speaking.entryId);
      const total = entry?.kind === "narration" ? entry.paragraphs.length : 0;
      if (speaking.paragraph + 1 < total) return { ...state, speaking: { ...speaking, paragraph: speaking.paragraph + 1 } };
      return finishCue({ ...state, narration: "idle", speaking: undefined }, speaking.then);
    }
    case "pause":
      return state.narration === "speaking" ? { ...state, narration: "paused" } : state;
    case "resume":
      return state.narration === "paused" ? { ...state, narration: "speaking" } : state;
    case "skip":
      return state.speaking ? finishCue({ ...state, narration: "idle", speaking: undefined }, state.speaking.then) : state;
    case "speed":
      return { ...state, speed: SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length] };
    case "voice": {
      const next = { ...state, voice: action.on };
      return action.on || !state.speaking ? next : finishCue({ ...next, narration: "idle", speaking: undefined }, state.speaking.then);
    }
    case "voiceError": {
      const next = { ...state, voiceError: action.on };
      return !action.on || !state.speaking ? next : finishCue({ ...next, narration: "idle", speaking: undefined }, state.speaking.then);
    }
    case "micDenied":
      return { ...state, micDenied: action.on, ptt: "ready", callSpeaking: false };
    case "pttStart":
      return state.ptt === "ready" ? { ...state, ptt: "recording" } : state;
    case "pttCancelling":
      return state.ptt === "recording" || state.ptt === "cancelling" ? { ...state, ptt: action.on ? "cancelling" : "recording" } : state;
    case "pttRelease":
      if (state.ptt === "cancelling") return { ...state, ptt: "ready" };
      return state.ptt === "recording" ? { ...state, ptt: "transcribing" } : state;
    case "pttSend":
      return state.ptt === "transcribing" ? sendTranscript(state) : state;
    case "send":
      return sendLine({ ...state, draft: undefined }, action.text);
    case "settle":
      return state.sending ? replyTo({ ...state, sending: undefined }, state.entries.find((entry) => entry.id === state.sending)) : state;
    case "draft":
      return { ...state, draft: action.text };
    case "request":
      return finishCue({ ...state, other: undefined }, { request: action.request });
    case "roll": {
      const request = state.request;
      if (!request) return state;
      const success = rollSucceeds(action.die, request.bonus, request.dc);
      const roll: Entry = { id: id(state, "r"), kind: "roll", seatId: state.seatId, label: request.label, die: action.die, bonus: request.bonus, dc: request.dc, physical: action.physical };
      const outcome = ROLL_OUTCOMES[request.label] ?? ROLL_OUTCOMES.default;
      const entries = resolveRequests(state.entries);
      return enqueue(
        { ...state, request: undefined, counter: state.counter + 1, entries: [...entries, roll], inspiration: success ? state.inspiration : Math.max(state.inspiration, 1) },
        { paragraphs: success ? outcome.success : outcome.failure, then: state.mode === "combate" ? "nextTurn" : undefined },
      );
    }
    case "passTurn":
      return isMyTurn(state) ? enqueue({ ...state, request: undefined }, { paragraphs: [{ text: `${actorName(state.seatId)} se guarda el movimiento y espera.` }], then: "nextTurn" }) : state;
    case "actorBeat": {
      const actor = currentActor(state);
      const beat = COMBAT_BEATS[actor] ?? { text: `${actorName(actor)} se mueve entre los pilotes.` };
      const roll: Entry[] = beat.roll ? [{ id: id(state, "r"), kind: "roll", seatId: actor, ...beat.roll }] : [];
      return enqueue({ ...state, counter: state.counter + 1, entries: [...state.entries, ...roll] }, { paragraphs: [{ text: beat.text }], then: "nextTurn" });
    }
    case "mic":
      return { ...state, mic: action.mode, muted: false, callSpeaking: false, ptt: "ready" };
    case "mute":
      return { ...state, muted: !state.muted, callSpeaking: false };
    case "callSpeak":
      if (action.on) return canSpeakInCall(state) ? { ...state, callSpeaking: true } : state;
      return state.callSpeaking ? sendTranscript(state) : state;
    case "other":
      return { ...state, other: action.name };
    case "reconnecting":
      return { ...state, reconnecting: action.on, ptt: "ready", callSpeaking: false };
    case "ended":
      return { ...state, ended: action.on, callSpeaking: false };
    case "empty":
      return { ...state, empty: action.on };
    case "tab":
      return { ...state, tab: action.tab };
  }
}

/** A natural 20 always succeeds, whatever the total (house rule). */
export const rollSucceeds = (die: number, bonus: number, dc: number) => die === 20 || die + bonus >= dc;

export const statRequest = (seatId: string, stat: keyof typeof STAT_NAMES, why: string, dc = 13): Request => ({
  label: STAT_NAMES[stat],
  command: `Tirá ${STAT_NAMES[stat]}`,
  why,
  bonus: CHARACTERS[seatId].stats[stat],
  dc,
});

/** How a roll reads in the ledger: a word, never a colour. */
export function rollOutcome(die: number, bonus: number, dc: number | undefined, label: string) {
  if (dc === undefined) return undefined;
  if (die === 20) return "Crítico";
  const success = rollSucceeds(die, bonus, dc);
  if (label === "Ataque") return success ? "Acierta" : "Falla";
  return success ? "Logra" : "Falla";
}
