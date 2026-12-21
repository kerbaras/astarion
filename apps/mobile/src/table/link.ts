import { hostedGameId } from "@astarion/table/sources/hosted";

export type TableLink = { origin: string; gameId: string; invite: string | null; recovery: string | null };

/**
 * The table a pasted link names: the host's origin, the game, and the `#seat=` invite or `#recovery=` code it carries.
 * A link without a scheme is read as https, the way phones share it.
 */
export function parseTableLink(text: string): TableLink | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const gameId = hostedGameId(url.pathname);
  if (!gameId) return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const recovery = fragment.get("recovery");
  return { origin: url.origin, gameId, recovery, invite: recovery ? null : fragment.get("seat") };
}

/** "Mesa 3F2A": the short name the web table shows for a game. */
export const tableCode = (gameId: string) => `Mesa ${gameId.replace(/^game_/, "").slice(0, 4).toUpperCase()}`;
