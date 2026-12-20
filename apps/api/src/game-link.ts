const gameId = /^game_([a-f0-9]{32})$/;
const linkCode = /^[A-Za-z0-9_-]{22}$/;

/** The invite path: the game's 128 random bits in base64url, 22 characters instead of `game_` and 32 hex digits. */
export function gameLink(id: string) {
  const hex = gameId.exec(id)?.[1];
  if (!hex) throw new Error(`Invalid game ID: ${id}`);
  return `/p/${Buffer.from(hex, "hex").toString("base64url")}/`;
}

/** The game an invite code names; codes that are not the canonical encoding of 16 bytes name none. */
export function linkGameId(code: string) {
  if (!linkCode.test(code)) return undefined;
  const bytes = Buffer.from(code, "base64url");
  return bytes.length === 16 && bytes.toString("base64url") === code ? `game_${bytes.toString("hex")}` : undefined;
}
