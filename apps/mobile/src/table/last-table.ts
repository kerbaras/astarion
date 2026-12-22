import * as SecureStore from "expo-secure-store";
import { parseTableLink } from "./link";
import type { TableLink } from "./link";

const KEY = "astarion.lastTable";

/** A launch reopens the last table once, and not at all once it has opened a table some other way. */
let resumable = true;

/** The table this phone last sat at, so reopening the app goes straight back to it. */
export const lastTable = {
  async resume(): Promise<string | null> {
    if (!resumable) return null;
    resumable = false;
    return lastTable.read();
  },
  entered() {
    resumable = false;
  },
  async read(): Promise<string | null> {
    const link = await SecureStore.getItemAsync(KEY).catch(() => null);
    return link && parseTableLink(link) ? link : null;
  },
  async save({ origin, gameId }: TableLink) {
    await SecureStore.setItemAsync(KEY, `${origin}/play/${gameId}/`).catch(() => undefined);
  },
  async forget(gameId?: string) {
    if (gameId !== undefined) {
      const link = await lastTable.read();
      if (link && parseTableLink(link)?.gameId !== gameId) return;
    }
    await SecureStore.deleteItemAsync(KEY).catch(() => undefined);
  },
};
