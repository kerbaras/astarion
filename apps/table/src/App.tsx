import { useState } from "react";
import type { Seat } from "./protocol/table";
import type { Recording } from "./sources/recording";
import type { TableSource } from "./sources/source";
import { ReplaySource } from "./sources/replay";
import { Gate } from "./ui/Gate";
import type { SourceKind } from "./ui/Gate";
import { Table } from "./ui/Table";

type Session = { seat: Seat; source: TableSource };

async function createSource(kind: SourceKind, seat: Seat, recording: Recording): Promise<TableSource> {
  if (kind === "replay") return new ReplaySource(recording);
  // LiveKit's client is most of the bundle; load it only for live rooms.
  const { LiveKitSource, fetchGrant } = await import("./sources/livekit");
  return new LiveKitSource(() => fetchGrant(seat.id, seat.name));
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);

  if (!session) {
    return (
      <Gate
        onSit={async (seat, kind, recording) => setSession({ seat, source: await createSource(kind, seat, recording) })}
      />
    );
  }
  return (
    <Table
      key={session.seat.id}
      seat={session.seat}
      source={session.source}
      onLeave={() => {
        session.source.disconnect();
        setSession(null);
      }}
    />
  );
}
