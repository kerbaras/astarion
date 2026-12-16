// Serves the built table app and mints LiveKit tokens for a local dev server.
// Defaults match `livekit-server --dev` (key "devkey", secret "secret").
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { AccessToken } from "livekit-server-sdk";
import { DM_IDENTITY } from "../src/protocol/table.ts";

const root = resolve(import.meta.dirname, "../dist");
const port = Number(process.env.PORT ?? 4173);
const livekit = {
  url: process.env.LIVEKIT_URL ?? "ws://localhost:7880",
  key: process.env.LIVEKIT_API_KEY ?? "devkey",
  secret: process.env.LIVEKIT_API_SECRET ?? "secret",
  room: process.env.LIVEKIT_ROOM ?? "astarion-mesa",
};

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

async function readJson(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 4096) throw new Error("Body too large");
  }
  return JSON.parse(body);
}

/** Points phones on the LAN at the LiveKit server on the same host they loaded the app from. */
function publicLiveKitUrl(request: IncomingMessage) {
  const configured = new URL(livekit.url);
  const host = request.headers.host?.replace(/:\d+$/u, "");
  if (!host || !["localhost", "127.0.0.1"].includes(configured.hostname)) return livekit.url;
  configured.hostname = host;
  return configured.toString().replace(/\/$/u, "");
}

const identityPattern = /^[\w-]{1,64}$/u;

async function token(request: IncomingMessage, response: ServerResponse) {
  const body = (await readJson(request)) as { identity?: unknown; name?: unknown };
  if (typeof body.identity !== "string" || !identityPattern.test(body.identity)) {
    response.writeHead(400).end("Invalid identity");
    return;
  }
  if (body.identity === DM_IDENTITY) {
    response.writeHead(403).end("Reserved identity");
    return;
  }
  const name = typeof body.name === "string" ? body.name.slice(0, 64) : body.identity;
  const grant = new AccessToken(livekit.key, livekit.secret, { identity: body.identity, name, ttl: "4h" });
  grant.addGrant({ room: livekit.room, roomJoin: true, canPublish: true, canPublishData: true, canSubscribe: true });
  const url = process.env.LIVEKIT_PUBLIC_URL ?? publicLiveKitUrl(request);
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ url, token: await grant.toJwt(), room: livekit.room, identity: body.identity }));
}

function serveStatic(pathname: string, response: ServerResponse) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400).end("Bad path");
    return;
  }
  const candidate = normalize(join(root, decoded));
  const file = candidate.startsWith(root + sep) && existsSync(candidate) && statSync(candidate).isFile()
    ? candidate
    : join(root, "index.html");
  const immutable = file.includes(`${join(root, "assets")}`);
  response.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  createReadStream(file).pipe(response);
}

createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (pathname === "/api/livekit/token" && request.method === "POST") {
    token(request, response).catch(() => response.writeHead(400).end("Bad request"));
  } else if (request.method === "GET" || request.method === "HEAD") {
    serveStatic(pathname, response);
  } else {
    response.writeHead(405).end();
  }
}).listen(port, () => console.log(`Astarion table on http://localhost:${port} (LiveKit ${livekit.url}, room ${livekit.room})`));
