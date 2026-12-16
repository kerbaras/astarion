import { ConnectionQuality, DisconnectReason, Room, RoomEvent, Track } from "livekit-client";
import type { Participant, RemoteTrack } from "livekit-client";
import { INTENT_TOPIC, DM_IDENTITY, TABLE_TOPIC, isTableEvent } from "../protocol/table";
import type { PlayerIntent } from "../protocol/table";
import type { SourceListener, TableSource, VoiceChannel } from "./source";

export type LiveKitGrant = { url: string; token: string; room: string; identity: string };

const ENDED: Partial<Record<DisconnectReason, string>> = {
  [DisconnectReason.DUPLICATE_IDENTITY]: "Alguien se sentó como este personaje en otro dispositivo.",
  [DisconnectReason.PARTICIPANT_REMOVED]: "El DM te sacó de la sala.",
  [DisconnectReason.ROOM_DELETED]: "La sala se cerró.",
  [DisconnectReason.SERVER_SHUTDOWN]: "La sala se cerró.",
};

/**
 * Joins a LiveKit room. Table events arrive on the `astarion.table` data topic
 * from whichever agent runs the game (the mock DM today, the real narrator
 * later); intents go back on `astarion.intent`. DM audio tracks play as they
 * are published, and the microphone is ready for voice play.
 */
export class LiveKitSource implements TableSource, VoiceChannel {
  readonly label = "Sala en vivo";
  readonly voice: VoiceChannel = this;
  readonly #grant: () => Promise<LiveKitGrant>;
  readonly #room = new Room({ adaptiveStream: true, dynacast: true });
  readonly #decoder = new TextDecoder();
  readonly #encoder = new TextEncoder();
  readonly #audio = new Set<HTMLMediaElement>();
  readonly #dmAudio = new Set<HTMLMediaElement>();
  #dmMuted = false;
  #offline: (() => void) | null = null;

  constructor(grant: () => Promise<LiveKitGrant>) {
    this.#grant = grant;
  }

  async connect(listener: SourceListener) {
    listener.status("connecting");
    const room = this.#room;
    const live = () => listener.status("live", room.name);
    const unstable = () => listener.status("reconnecting");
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
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant: Participant) => {
        if (track.kind !== Track.Kind.Audio) return;
        const element = track.attach();
        element.hidden = true;
        if (participant.identity === DM_IDENTITY) {
          element.muted = this.#dmMuted;
          this.#dmAudio.add(element);
        }
        document.body.append(element);
        this.#audio.add(element);
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((element) => {
          this.#audio.delete(element);
          this.#dmAudio.delete(element);
          element.remove();
        });
      })
      .on(RoomEvent.Disconnected, (reason) => {
        if (reason === DisconnectReason.CLIENT_INITIATED) return;
        listener.status("ended", (reason !== undefined && ENDED[reason]) || "Se cortó la conexión con la sala.");
      })
      .on(RoomEvent.Reconnecting, unstable)
      .on(RoomEvent.Reconnected, live)
      .on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
        if (participant !== room.localParticipant) return;
        if (quality === ConnectionQuality.Lost) unstable();
        else if (room.state === "connected") live();
      });
    // LiveKit notices a dead link only after its ping timeout; the browser knows sooner.
    const onOffline = () => unstable();
    const onOnline = () => room.state === "connected" && live();
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    this.#offline = () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
    try {
      const { url, token } = await this.#grant();
      await room.connect(url, token);
      live();
    } catch (error) {
      listener.status("error", error instanceof GrantError ? error.message : "No encontramos la sala. Revisá que el DM esté conectado en esta red.");
      throw error;
    }
  }

  async send(intent: PlayerIntent) {
    if (this.#room.state !== "connected") throw new Error("La sala no está conectada");
    await this.#room.localParticipant.publishData(this.#encoder.encode(JSON.stringify(intent)), {
      reliable: true,
      topic: INTENT_TOPIC,
    });
  }

  async setMicrophone(enabled: boolean) {
    if (enabled) await this.#room.startAudio();
    await this.#room.localParticipant.setMicrophoneEnabled(enabled);
  }

  onSpeakers(listener: (speakers: string[]) => void) {
    const handler = (speakers: Participant[]) => listener(speakers.map(({ identity }) => identity));
    this.#room.on(RoomEvent.ActiveSpeakersChanged, handler);
    return () => void this.#room.off(RoomEvent.ActiveSpeakersChanged, handler);
  }

  onPlayback(listener: (allowed: boolean) => void) {
    const handler = () => listener(this.#room.canPlaybackAudio);
    this.#room.on(RoomEvent.AudioPlaybackStatusChanged, handler);
    handler();
    return () => void this.#room.off(RoomEvent.AudioPlaybackStatusChanged, handler);
  }

  startAudio() {
    return this.#room.startAudio();
  }

  setDmMuted(muted: boolean) {
    this.#dmMuted = muted;
    this.#dmAudio.forEach((element) => (element.muted = muted));
  }

  disconnect() {
    this.#offline?.();
    this.#audio.forEach((element) => element.remove());
    this.#audio.clear();
    this.#dmAudio.clear();
    void this.#room.disconnect();
  }
}

/** A token request the table server refused; its message is safe to show players. */
class GrantError extends Error {}

export async function fetchGrant(identity: string, name: string): Promise<LiveKitGrant> {
  const response = await fetch("/api/livekit/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity, name }),
  }).catch(() => null);
  if (!response?.ok) throw new GrantError("La mesa no responde. Revisá que el servidor de la mesa esté encendido.");
  return (await response.json()) as LiveKitGrant;
}
