import { Room, RoomEvent, Track } from "livekit-client";
import type { Participant, RemoteTrack } from "livekit-client";
import { INTENT_TOPIC, DM_IDENTITY, TABLE_TOPIC, isTableEvent } from "../protocol/table";
import type { PlayerIntent } from "../protocol/table";
import type { SourceListener, TableSource, VoiceChannel } from "./source";

export type LiveKitGrant = { url: string; token: string; room: string; identity: string };

/**
 * Joins a LiveKit room. Table events arrive on the `astarion.table` data topic
 * from whichever agent runs the game (the mock DM today, the real narrator
 * later); intents go back on `astarion.intent`. DM audio tracks play as they
 * are published, and the microphone is ready for voice play.
 */
export class LiveKitSource implements TableSource, VoiceChannel {
  readonly label = "Sala LiveKit";
  readonly voice: VoiceChannel = this;
  readonly #grant: () => Promise<LiveKitGrant>;
  readonly #room = new Room({ adaptiveStream: true, dynacast: true });
  readonly #decoder = new TextDecoder();
  readonly #encoder = new TextEncoder();
  readonly #audio = new Map<string, HTMLMediaElement>();

  constructor(grant: () => Promise<LiveKitGrant>) {
    this.#grant = grant;
  }

  async connect(listener: SourceListener) {
    listener.status("connecting");
    const room = this.#room;
    room
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (topic !== TABLE_TOPIC || participant?.identity !== DM_IDENTITY) return;
        try {
          const event: unknown = JSON.parse(this.#decoder.decode(payload));
          if (isTableEvent(event)) listener.event(event);
        } catch {
          // Ignore malformed packets; the agent stays the source of truth.
        }
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind !== Track.Kind.Audio) return;
        const element = track.attach();
        element.hidden = true;
        document.body.append(element);
        this.#audio.set(track.sid ?? crypto.randomUUID(), element);
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((element) => element.remove());
      })
      .on(RoomEvent.Disconnected, () => listener.status("ended"))
      .on(RoomEvent.Reconnecting, () => listener.status("connecting"))
      .on(RoomEvent.Reconnected, () => listener.status("live"));
    try {
      const { url, token } = await this.#grant();
      await room.connect(url, token);
      listener.status("live", room.name);
    } catch (error) {
      listener.status("error", error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  async send(intent: PlayerIntent) {
    await this.#room.localParticipant.publishData(this.#encoder.encode(JSON.stringify(intent)), {
      reliable: true,
      topic: INTENT_TOPIC,
    });
  }

  async setMicrophone(enabled: boolean) {
    await this.#room.startAudio();
    await this.#room.localParticipant.setMicrophoneEnabled(enabled);
  }

  onSpeakers(listener: (speakers: string[]) => void) {
    const handler = (speakers: Participant[]) => listener(speakers.map(({ identity }) => identity));
    this.#room.on(RoomEvent.ActiveSpeakersChanged, handler);
    return () => void this.#room.off(RoomEvent.ActiveSpeakersChanged, handler);
  }

  disconnect() {
    this.#audio.forEach((element) => element.remove());
    this.#audio.clear();
    void this.#room.disconnect();
  }
}

export async function fetchGrant(identity: string, name: string): Promise<LiveKitGrant> {
  const response = await fetch("/api/livekit/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity, name }),
  });
  if (!response.ok) throw new Error(`No se pudo obtener acceso a la sala (${response.status})`);
  return (await response.json()) as LiveKitGrant;
}
