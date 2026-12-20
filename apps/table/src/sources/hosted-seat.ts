import { HostedError } from "./hosted";
import type { HostedApi, HostedSeat } from "./hosted";

type Credential = HostedSeat | { invite: string };

export function rejectedHostedInvite(cause: unknown, checking: boolean) {
  return cause instanceof HostedError && (cause.code === "seat_taken"
    || (cause.status === 401 && cause.code !== "invalid_password") || (checking && cause.status === 400));
}

export async function resolveHostedInvite(
  client: Pick<HostedApi, "invitedSeat">,
  code: string,
  saved: Credential | null,
  character?: Parameters<HostedApi["invitedSeat"]>[1],
) {
  try {
    return await client.invitedSeat(code, character);
  } catch (cause) {
    if (saved && "token" in saved && rejectedHostedInvite(cause, !character)) return saved;
    throw cause;
  }
}

/**
 * What this browser keeps for one game besides its cookies: an unclaimed seat invite, and the seat an older Mesa
 * stored here before the host remembered devices by cookie, which the next visit hands to the host once and forgets.
 */
export function hostedSeatStore(gameId: string) {
  const key = `/games/${gameId}`;
  const read = (): Credential | null => {
    let local: string | null = null;
    try { local = localStorage.getItem(key); } catch { /* Browser storage is optional. */ }
    try {
      const value = JSON.parse(local ?? sessionStorage.getItem(key) ?? "null");
      if (typeof value?.invite === "string") return { invite: value.invite };
      if (typeof value?.playerId === "string" && typeof value?.token === "string" && typeof value?.name === "string") {
        return { playerId: value.playerId, token: value.token, name: value.name };
      }
    } catch { /* Browser storage is optional. */ }
    return null;
  };
  const forget = () => {
    try { sessionStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
    try { localStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
  };
  return {
    read,
    remember(invite: string) {
      try {
        localStorage.setItem(key, JSON.stringify({ invite }));
        sessionStorage.removeItem(key);
      } catch {
        try { sessionStorage.setItem(key, JSON.stringify({ invite })); } catch { /* Keep playing without storage. */ }
      }
    },
    clear(rejected: Credential) {
      const current = read();
      if (!current || ("invite" in rejected
        ? !("invite" in current) || current.invite !== rejected.invite
        : !("token" in current) || current.token !== rejected.token)) return;
      forget();
    },
  };
}
