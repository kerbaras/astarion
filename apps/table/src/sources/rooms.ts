import { HostedError } from "./hosted";
import type { HostedState } from "./hosted";

export type RoomKit = { id: string; title: string };
export type RoomModels = { director: string; narrator: string };
/** A table a signed-in account opened or sits at, as the host lists it. */
export type Room = {
  gameId: string; link: string; kit: RoomKit; models: RoomModels; phase: HostedState["phase"];
  taken: number; size: number; owner: boolean; seated: boolean; password: boolean; createdAt: string;
};
export type RoomOptions = { kits: RoomKit[]; models: RoomModels };
export type OpenRoom = { size: number; kit: string; password?: string };

/** The signed-in account's side of the host: the story kits and models it offers, the account's tables, and opening one. */
export class RoomsApi {
  constructor(private readonly token: () => Promise<string | null>,
    private readonly fetcher: typeof fetch = (...args) => globalThis.fetch(...args)) {}

  private async request<T>(path: string, body?: object): Promise<T> {
    const token = await this.token();
    const response = await this.fetcher(path, {
      method: body ? "POST" : "GET",
      headers: {
        "ngrok-skip-browser-warning": "1",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    if (!response.ok) throw new HostedError(response.status, data.error ?? "No se pudo conectar con el servidor.", data.code);
    return data as T;
  }

  options() { return this.request<RoomOptions>("/kits"); }
  async list() { return (await this.request<{ rooms: Room[] }>("/games")).rooms; }
  open({ size, kit, password }: OpenRoom) {
    return this.request<Room>("/games", { size, kit, ...(password && { password }) });
  }
  /** Closes a lobby this account opened, which frees one of its open tables. */
  async close(gameId: string) { await this.request(`/games/${gameId}/close`, {}); }
}

/** How a table's state reads in a list: who is seated and whether it started. */
export function roomStatus({ phase, taken, size, password }: Pick<Room, "phase" | "taken" | "size" | "password">) {
  const state = phase === "lobby" ? `${taken} de ${size} sentados` : phase === "finished" ? "Cerrada" : "En juego";
  return password ? `${state} · Con contraseña` : state;
}
