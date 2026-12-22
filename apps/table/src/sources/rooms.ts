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
  async open({ size, kit, password }: OpenRoom) {
    const problem = password ? roomPasswordProblem(password) : null;
    if (problem) throw new Error(problem);
    return this.request<Room>("/games", { size, kit, ...(password && { password }) });
  }
  /** Closes a table this account opened, in the lobby or mid-game, which frees one of its open tables. */
  async close({ gameId, phase }: Pick<Room, "gameId" | "phase">) {
    await this.request(`/games/${gameId}/close`, phase === "lobby" ? { phase } : {});
  }
}

/** Why the host would refuse this password, in the player's words: players send it in a header, which carries Latin-1 without surrounding spaces. */
export function roomPasswordProblem(password: string) {
  const typed = password.normalize("NFC");
  if (typed.length < 8 || typed.length > 128) return "La contraseña necesita entre 8 y 128 caracteres.";
  if (!/^[\x21-\x7E\xA1-\xFF](?:[\x20-\x7E\xA0-\xFF]*[\x21-\x7E\xA1-\xFF])?$/.test(typed)) {
    return "La contraseña no puede tener emojis ni espacios al principio o al final.";
  }
  return null;
}

/** How a table's state reads in a list: who is seated and whether it started. */
/** How the owner closes a table: a lobby just closes, a started game asks first since it ends for everyone seated. */
export function roomClosing({ phase, kit }: Pick<Room, "phase" | "kit">) {
  return phase === "lobby"
    ? { action: "Cerrar", confirm: null, failure: "No se pudo cerrar la mesa." }
    : {
      action: "Terminar",
      confirm: { title: `¿Terminar «${kit.title}»?`, message: "La partida queda guardada, pero nadie va a poder seguir jugando." },
      failure: "No se pudo terminar la partida.",
    };
}

export function roomStatus({ phase, taken, size, password }: Pick<Room, "phase" | "taken" | "size" | "password">) {
  const state = phase === "lobby" ? `${taken} de ${size} sentados` : phase === "finished" ? "Cerrada" : "En juego";
  return password ? `${state} · Con contraseña` : state;
}
