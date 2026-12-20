/** A per-device setting in a first-party cookie, so every tab and every later visit on this browser opens the same way. */
const lifetimeSeconds = 30 * 24 * 60 * 60;
const cookieName = (key: string) => `astarion_${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

export function readDeviceSetting(key: string) {
  if (typeof document === "undefined") return null;
  const name = cookieName(key);
  for (const pair of document.cookie.split(";")) {
    const split = pair.indexOf("=");
    if (split > 0 && pair.slice(0, split).trim() === name) {
      try { return decodeURIComponent(pair.slice(split + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

export function writeDeviceSetting(key: string, value: string) {
  if (typeof document === "undefined") return;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${cookieName(key)}=${encodeURIComponent(value)}; Path=/; Max-Age=${lifetimeSeconds}; SameSite=Strict${secure}`;
}
