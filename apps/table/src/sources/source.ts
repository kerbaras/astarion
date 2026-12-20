import type { HostedIntent, PlayerIntent, Receipt, TableEvent } from "../protocol/table";

/** `reconnecting` means the room was live and is trying to come back. */
export type ConnectionStatus = "connecting" | "live" | "reconnecting" | "replay" | "ended" | "error";

export type SourceListener = {
  event: (event: TableEvent) => void;
  status: (status: ConnectionStatus, detail?: string) => void;
};

/** Optional voice channel. Sources without audio leave it undefined. */
export interface VoiceChannel {
  setMicrophone(enabled: boolean): Promise<void>;
  /** Fires with the identities currently speaking, including the local player. */
  onSpeakers(listener: (speakers: string[]) => void): () => void;
  /** Fires with whether the browser lets the DM's voice play; iOS needs a tap first. */
  onPlayback(listener: (allowed: boolean) => void): () => void;
  startAudio(): Promise<void>;
  setDmMuted(muted: boolean): void;
}

/**
 * Where table events come from and where player intents go. The UI depends
 * only on this interface; recorded games, LiveKit rooms and the hosted game
 * server are interchangeable implementations.
 */
/** What this seat is doing in the composer; the hosted table holds a burst of talk while someone composes. */
export type SeatActivity = "typing" | "talking" | "idle";
/** Whether this seat's voiced narration is playing, has caught up, or is off; the hosted table waits while it plays. */
export type NarrationListening = "playing" | "heard" | "off";
/** How often a playing narration repeats "playing", well inside the table's 8 s hold. */
export const LISTENING_HEARTBEAT_MS = 3_000;

/** One spoken segment and the delivery cue it was performed with, such as `whispers`. */
export type NarrationClip = { audio: ArrayBuffer; delivery?: string };

export interface TableSource {
  readonly label: string;
  readonly voice?: VoiceChannel;
  narrationAudio?(cursor: number, segment: number, signal: AbortSignal): Promise<NarrationClip | null>;
  connect(listener: SourceListener): Promise<void>;
  send(intent: PlayerIntent): Promise<void>;
  submit?(intent: PlayerIntent | HostedIntent): Promise<Receipt>;
  retry?(turn: number): Promise<void>;
  /** Starts a hosted table that waits in its lobby for whoever has joined. */
  start?(): Promise<void>;
  /** Turns one held voice clip into text the player sends like a typed message. */
  transcribe?(audio: Blob): Promise<string>;
  activity?(activity: SeatActivity): void;
  listening?(listening: NarrationListening): void;
  disconnect(): void;
}
