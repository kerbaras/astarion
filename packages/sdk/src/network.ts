import { isIP } from "node:net";

/** A bare origin (no credentials, path, query or fragment) on one of the allowed protocols. */
export function bareOrigin(value: string | undefined, protocols: readonly string[] = ["http:", "https:"]): URL | undefined {
  const url = value ? URL.parse(value) : null;
  if (!url || !protocols.includes(url.protocol) || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash) return;
  return url;
}

/**
 * An origin that never leaves the machine or a private network: loopback, the Tailscale IPv4 range, a single-label
 * Docker Compose service name, or a Railway private service (`<service>.railway.internal`).
 */
export function privateOrigin(value: string | undefined): string | undefined {
  const url = bareOrigin(value);
  if (!url) return;
  const ip = isIP(url.hostname) === 4 ? url.hostname.split(".").map(Number) : [];
  const tailnet = ip.length === 4 && ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127;
  const serviceName = /^[a-z0-9_-]+$/.test(url.hostname);
  const railway = /^[a-z0-9][a-z0-9-]*\.railway\.internal$/.test(url.hostname);
  if (serviceName || railway || url.hostname === "[::1]" || ip[0] === 127 || tailnet) return url.origin;
}
