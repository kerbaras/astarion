// Serves the built replay app. Hosted games serve Mesa on the DM's origin.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "../dist");
const port = Number(process.env.PORT ?? 4173);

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
  if (request.method === "GET" || request.method === "HEAD") {
    serveStatic(pathname, response);
  } else {
    response.writeHead(405).end();
  }
}).listen(port, () => console.log(`Astarion table on http://localhost:${port}`));
