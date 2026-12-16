import { useState } from "react";
import type { Seat } from "./protocol/table";
import type { Recording } from "./sources/recording";
import type { TableSource } from "./sources/source";
import { ReplaySource } from "./sources/replay";
import { Gate } from "./ui/Gate";
import type { SourceKind } from "./ui/Gate";
import { Table } from "./ui/Table";

type Session = { seat: Seat; kind: SourceKind; recording: Recording; source: TableSource; attempt: number };
export type SavedSeat = { seatId: string; kind: SourceKind };

// A reload or a trip to another app should land back at the same seat.
const SEAT_KEY = "astarion.seat";

function savedSeat(): SavedSeat | null {
  try {
    return JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? "null") as SavedSeat | null;
  } catch {
    return null;
  }
}

async function createSource(kind: SourceKind, seat: Seat, recording: Recording): Promise<TableSource> {
  if (kind === "replay") return new ReplaySource(recording);
  // LiveKit's client is most of the bundle; load it only for live rooms.
  const { LiveKitSource, fetchGrant } = await import("./sources/livekit");
  return new LiveKitSource(() => fetchGrant(seat.id, seat.name));
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);

  const sit = async (seat: Seat, kind: SourceKind, recording: Recording, attempt = 0) => {
    const source = await createSource(kind, seat, recording);
    sessionStorage.setItem(SEAT_KEY, JSON.stringify({ seatId: seat.id, kind } satisfies SavedSeat));
    setSession({ seat, kind, recording, source, attempt });
  };

  if (!session) return <Gate saved={savedSeat()} onSit={sit} />;

  const { seat, kind, recording, source, attempt } = session;
  return (
    <Table
      key={`${seat.id}-${attempt}`}
      seat={seat}
      source={source}
      recorded={kind === "replay"}
      onRestart={() => {
        source.disconnect();
        void sit(seat, kind, recording, attempt + 1);
      }}
      onLeave={() => {
        source.disconnect();
        sessionStorage.removeItem(SEAT_KEY);
        if (history.state?.table) history.back();
        setSession(null);
      }}
    />
  );
}
