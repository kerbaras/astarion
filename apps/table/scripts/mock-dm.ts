// A stand-in DM agent for the local LiveKit room. It joins as "dm", streams a
// recorded game to every player on the `astarion.table` topic and answers
// player intents the way the real game server will: actions are echoed to the
// table, a declared action earns a roll request, and rolls come back resolved.
// Replace it with the real narrator agent; the player app does not change.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Room, RoomEvent } from "@livekit/rtc-node";
import type { RemoteParticipant } from "@livekit/rtc-node";
import { AccessToken } from "livekit-server-sdk";
import { INTENT_TOPIC, TABLE_TOPIC } from "../src/protocol/table.ts";
import type { PlayerIntent, TableEvent } from "../src/protocol/table.ts";
import type { Recording } from "../src/sources/recording.ts";

const url = process.env.LIVEKIT_URL ?? "ws://localhost:7880";
const roomName = process.env.LIVEKIT_ROOM ?? "astarion-mesa";
const speed = Number(process.env.REPLAY_SPEED ?? 1);
const recordingPath = resolve(import.meta.dirname, "../public/recordings/puerta-del-musgo.json");
const recording = JSON.parse(readFileSync(recordingPath, "utf8")) as Recording;

const token = new AccessToken(process.env.LIVEKIT_API_KEY ?? "devkey", process.env.LIVEKIT_API_SECRET ?? "secret", {
  identity: "dm",
  name: "Narrador",
});
token.addGrant({ room: roomName, roomJoin: true, canPublish: true, canPublishData: true, canSubscribe: true });

const room = new Room();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sent: TableEvent[] = [];
let turn = 0;
let counter = 0;
// One outbox keeps packets in order, so a late joiner's history never interleaves with live events.
let outbox = Promise.resolve();

function publish(event: TableEvent, to?: string[]) {
  if (!to) {
    sent.push(event);
    if (event.kind === "turn") turn = event.turn;
  }
  const delivery = outbox.then(() =>
    room.localParticipant!.publishData(encoder.encode(JSON.stringify(event)), {
      reliable: true,
      topic: TABLE_TOPIC,
      ...(to ? { destination_identities: to } : {}),
    }),
  );
  outbox = delivery.catch((error: unknown) => console.error("No se pudo publicar", error));
  return delivery;
}

function catchUp(participant: RemoteParticipant) {
  return Promise.all(sent.map((event) => publish(event, [participant.identity])));
}

async function answer(intent: PlayerIntent) {
  const id = `mock-${++counter}`;
  if (intent.kind === "action") {
    await publish({ kind: "action", id, turn, playerId: intent.playerId, text: intent.text });
    await wait(900);
    await publish({
      kind: "roll_request",
      request: { id: `${id}-roll`, playerId: intent.playerId, label: "Percibir · PER", sides: 20, modifier: 1, dc: 12 },
    });
  } else if (intent.kind === "roll") {
    const total = intent.rolls.reduce((sum, value) => sum + value, intent.modifier);
    const dc = intent.requestId ? 12 : undefined;
    await publish({
      kind: "roll", id: intent.requestId ?? id, turn, playerId: intent.playerId,
      label: intent.requestId ? "Percibir · PER" : `d${intent.sides}`, sides: intent.sides,
      rolls: intent.rolls, modifier: intent.modifier, total,
      ...(dc === undefined ? {} : { dc, success: total >= dc }),
    });
  }
}

room
  .on(RoomEvent.ParticipantConnected, (participant) => {
    console.log(`${participant.identity} se sentó a la mesa`);
    catchUp(participant).catch(() => {});
  })
  .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (topic !== INTENT_TOPIC || !participant) return;
    const reject = (error: unknown) => console.error(`Intent inválido de ${participant.identity}`, error);
    try {
      const intent = JSON.parse(decoder.decode(payload)) as PlayerIntent;
      // The LiveKit sender is the player; the identity a packet claims is not trusted.
      answer({ ...intent, playerId: participant.identity }).catch(reject);
    } catch (error) {
      reject(error);
    }
  });

await room.connect(url, await token.toJwt(), { autoSubscribe: true, dynacast: false });
console.log(`DM simulado en ${roomName} (${url}), reproduciendo «${recording.title}»`);

let previous = recording.events[0]?.at ?? 0;
for (const [index, { at, event }] of recording.events.entries()) {
  if (index >= recording.liveFrom) await wait(Math.min(6000, Math.max(0, at - previous) / speed));
  previous = at;
  await publish(event);
}
console.log("Grabación terminada; el DM sigue atendiendo tiradas y acciones.");
