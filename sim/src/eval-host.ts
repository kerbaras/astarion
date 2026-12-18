import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { dirname, join } from "node:path";
import type { DmModel } from "@astarion/dm-agent";
import type { DmContextSystemOption } from "@astarion/dm-agent/context";
import type { Audit, MultiplayerGame } from "@astarion/dm-agent/multiplayer";
import { createGameServer } from "@astarion/dm-agent/serve";
import type { CampaignPackageV2 } from "@astarion/package-schema";

type State = ReturnType<MultiplayerGame["state"]>;
type SeatState = ReturnType<MultiplayerGame["playerState"]>;
type EvalHost = {
  id: string;
  path: string;
  join(...args: Parameters<MultiplayerGame["join"]>): Promise<ReturnType<MultiplayerGame["join"]>>;
  state(after: number, afterRoll: number, afterAction: number, host: null): Promise<State>;
  playerState(after: number, afterRoll: number, afterAction: number, token: string): Promise<SeatState>;
  submit(token: string, turn: number, text: string): Promise<unknown>;
  /** Stops the server and restores the game from SQLite in a fresh one, as a host restart between sessions does. */
  restart(): Promise<void>;
  close(): Promise<void>;
};

export async function startEvalHost(model: DmModel, audit: Audit, options: {
  path: string; seed: number; timeoutMs: number; size: number; kitCampaign?: CampaignPackageV2; topologyId?: string;
  contextSystem?: DmContextSystemOption;
}): Promise<EvalHost> {
  const dataDir = dirname(options.path);
  const hostToken = randomBytes(32).toString("hex");
  const listen = async () => {
    const host = createGameServer(model, { ...options, dataDir, hostToken, audit, manualRolls: false, defaultRuntime: 2 });
    try {
      const listening = once(host.server, "listening");
      host.server.listen(0, "127.0.0.1");
      await listening;
      const address = host.server.address();
      if (!address || typeof address === "string") throw new Error("Missing local eval server address");
      return { host, base: `http://127.0.0.1:${address.port}` };
    } catch (error) {
      await host.close();
      throw error;
    }
  };
  let { host, base } = await listen();
  try {
    async function request<T>(route: string, token?: string, body?: unknown): Promise<T> {
      const response = await fetch(base + route, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Local table ${route} returned HTTP ${response.status}`);
      return response.json() as Promise<T>;
    }
    const { gameId } = await request<{ gameId: string }>("/games", hostToken, {
      size: options.size, runtime: 2, topologyId: options.topologyId,
    });
    const game = `/games/${gameId}`;
    const poll = (after: number, afterRoll: number, afterAction: number) =>
      `${game}?after=${after}&afterRoll=${afterRoll}&afterAction=${afterAction}`;
    return {
      id: gameId, path: join(dataDir, `${gameId}.sqlite`),
      join: (...[name, job, gender]: Parameters<MultiplayerGame["join"]>) =>
        request<ReturnType<MultiplayerGame["join"]>>(`${game}/join`, undefined, { name, job, gender }),
      state: (after: number, afterRoll: number, afterAction: number) =>
        request<State>(poll(after, afterRoll, afterAction), hostToken),
      playerState: (after: number, afterRoll: number, afterAction: number, token: string) =>
        request<SeatState>(poll(after, afterRoll, afterAction), token),
      submit: (token: string, turn: number, text: string) =>
        request<unknown>(`${game}/actions`, token, { turn, text }),
      async restart() {
        await host.close();
        ({ host, base } = await listen());
      },
      close: () => host.close(),
    };
  } catch (error) {
    await host.close();
    throw error;
  }
}
