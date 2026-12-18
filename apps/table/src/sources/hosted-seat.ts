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
  const stored = (): (Credential & { password?: string }) | null => {
    let local: string | null = null;
    try { local = localStorage.getItem(key); } catch { /* Browser storage is optional. */ }
    try {
      const value = JSON.parse(local ?? sessionStorage.getItem(key) ?? "null");
      const password = typeof value?.password === "string" ? { password: value.password as string } : {};
      if (typeof value?.invite === "string") return { invite: value.invite, ...password };
      if (typeof value?.playerId === "string" && typeof value?.token === "string" && typeof value?.name === "string") {
        return { playerId: value.playerId, token: value.token, name: value.name, ...password };
      }
    } catch { /* Browser storage is optional. */ }
    return null;
  };
  const read = (): Credential | null => {
    const value = stored();
    if (!value) return null;
    const { password: _, ...credential } = value;
    return credential;
  };
  const discardTabSeat = () => {
    try { sessionStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
  };
  // The table password is kept beside the seat it unlocked so a reload can rejoin without asking for it again.
  const write = (credential: Credential, password?: string) => {
    const value = JSON.stringify(password === undefined ? credential : { ...credential, password });
    try {
      localStorage.setItem(key, value);
      discardTabSeat();
    } catch {
      try { sessionStorage.setItem(key, value); } catch { /* Keep playing without storage. */ }
    }
  };
  return {
    read,
    write,
    password: () => stored()?.password ?? null,
    forgetPassword() {
      const credential = read();
      if (credential) write(credential);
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
