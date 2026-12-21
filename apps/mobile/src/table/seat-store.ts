import * as SecureStore from "expo-secure-store";
import type { HostedSeat } from "@astarion/table/sources/hosted";

/** A seat with the host it belongs to: credentials only go back to the origin that issued them. */
export type StoredSeat = HostedSeat & { password: string; origin: string };

const key = (gameId: string) => `astarion.seat.${gameId}`;

/** The seat this phone holds at one table, kept in the OS keychain so reopening the app sits back down. */
export const seatStore = {
  async read(gameId: string, origin: string): Promise<StoredSeat | null> {
    try {
      const value = JSON.parse((await SecureStore.getItemAsync(key(gameId))) ?? "null");
      return value?.origin === origin && typeof value.playerId === "string" && typeof value.token === "string" && typeof value.name === "string"
        ? { playerId: value.playerId, token: value.token, name: value.name, password: String(value.password ?? ""), origin }
        : null;
    } catch {
      return null;
    }
  },
  async save(gameId: string, seat: StoredSeat) {
    await SecureStore.setItemAsync(key(gameId), JSON.stringify(seat)).catch(() => undefined);
  },
  async forget(gameId: string) {
    await SecureStore.deleteItemAsync(key(gameId)).catch(() => undefined);
  },
};
