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

export function hostedSeatStore(gameId: string) {
  const key = `/games/${gameId}`;
  const read = (): Credential | null => {
    let stored: string | null = null;
    try { stored = localStorage.getItem(key); } catch { /* Browser storage is optional. */ }
    try {
      const value = JSON.parse(stored ?? sessionStorage.getItem(key) ?? "null");
      if (typeof value?.invite === "string") return { invite: value.invite };
      if (typeof value?.playerId === "string" && typeof value?.token === "string" && typeof value?.name === "string") return value;
    } catch { /* Browser storage is optional. */ }
    return null;
  };
  const discardTabSeat = () => {
    try { sessionStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
  };
  return {
    read,
    write(credential: Credential) {
      const value = JSON.stringify(credential);
      try {
        localStorage.setItem(key, value);
        discardTabSeat();
      } catch {
        try { sessionStorage.setItem(key, value); } catch { /* Keep playing without storage. */ }
      }
    },
    clear(rejected: Credential) {
      const current = read();
      if (!current || ("invite" in rejected
        ? !("invite" in current) || current.invite !== rejected.invite
        : !("token" in current) || current.token !== rejected.token)) return;
      discardTabSeat();
      try { localStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
    },
  };
}
