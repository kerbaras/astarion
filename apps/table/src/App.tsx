import { useState } from "react";
import type { Seat } from "./protocol/table";
import type { Recording } from "./sources/recording";
import type { TableSource } from "./sources/source";
import { hostedGameId } from "./sources/hosted";
import type { LiveKitGrant } from "./sources/livekit";
import { ReplaySource } from "./sources/replay";
import { Gate } from "./ui/Gate";
import type { SourceKind } from "./ui/Gate";
import { Table } from "./ui/Table";
import type { TableView } from "./ui/Table";
import { HostedTable } from "./ui/HostedTable";
import { Home, RequireAccount } from "./ui/Home";
import { clerkKey } from "./account";

type Session = { seat: Seat; kind: SourceKind; recording: Recording; source: TableSource; attempt: number; grant?: LiveKitGrant; view?: TableView };
export type SavedSeat = { seatId: string; kind: SourceKind };

// A reload or a trip to another app should land back at the same seat.
const SEAT_KEY = "astarion.seat";

function savedSeat(): SavedSeat | null {
  try {
    const seat = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? "null") as SavedSeat | null;
    return seat?.kind === "replay" ? seat : null;
  } catch {
    return null;
  }
}

async function createSource(recording: Recording, grant?: LiveKitGrant): Promise<TableSource> {
  if (!grant) return new ReplaySource(recording);
  // LiveKit's client is most of the bundle; load it only for live rooms.
  const { LiveKitSource } = await import("./sources/livekit");
  return new LiveKitSource(async () => grant);
}

export function App() {
  return <RequireAccount><Page /></RequireAccount>;
}

function Page() {
  const gameId = hostedGameId(location.pathname);
  if (gameId) return <HostedTable gameId={gameId} />;
  return clerkKey() && location.pathname === "/" ? <Home /> : <PracticeTable />;
}

function PracticeTable() {
  const [session, setSession] = useState<Session | null>(null);

  const sit = async (seat: Seat, kind: SourceKind, recording: Recording, grant?: LiveKitGrant, view?: TableView, attempt = 0) => {
    const source = await createSource(recording, grant);
    if (kind === "replay") sessionStorage.setItem(SEAT_KEY, JSON.stringify({ seatId: seat.id, kind } satisfies SavedSeat));
    setSession({ seat, kind, recording, source, attempt, grant, view });
  };

  if (!session) return <Gate saved={savedSeat()} onSit={sit} />;

  const { seat, kind, recording, source, attempt, grant, view } = session;
  return (
    <Table
      key={`${seat.id}-${attempt}`}
      seat={seat}
      source={source}
      recorded={kind === "replay"}
      draftScope={kind === "replay" ? `replay:${recording.source.file}` : undefined}
      initialView={view}
      onRestart={() => {
        source.disconnect();
        void sit(seat, kind, recording, grant, view, attempt + 1);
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
