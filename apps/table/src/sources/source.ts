import type { PlayerIntent, TableEvent } from "../protocol/table";

export type ConnectionStatus = "connecting" | "live" | "replay" | "ended" | "error";

export type SourceListener = {
  event: (event: TableEvent) => void;
  status: (status: ConnectionStatus, detail?: string) => void;
};

/** Optional voice channel. Sources without audio leave it undefined. */
export interface VoiceChannel {
  setMicrophone(enabled: boolean): Promise<void>;
  /** Fires with the identities currently speaking, including the local player. */
  onSpeakers(listener: (speakers: string[]) => void): () => void;
}

/**
 * Where table events come from and where player intents go. The UI depends
 * only on this interface; recorded games, LiveKit rooms and the hosted game
 * server are interchangeable implementations.
 */
export interface TableSource {
  readonly label: string;
  readonly voice?: VoiceChannel;
  connect(listener: SourceListener): Promise<void>;
  send(intent: PlayerIntent): Promise<void>;
  disconnect(): void;
}
