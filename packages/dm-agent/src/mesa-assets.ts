import { readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";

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

const publicFile = /^\/(?:assets\/[\w.-]+|(?:recordings|handouts)\/[\w.-]+|icon(?:-\d+)?\.(?:png|svg)|manifest\.webmanifest)$/;

export function mesaAssets(directory: string) {
  const root = resolve(directory);
  const index = readFileSync(join(root, "index.html"));
  return (pathname: string, playerPage: boolean, response: ServerResponse) => {
    if (!playerPage && !publicFile.test(pathname)) return false;
    const file = playerPage ? "index.html" : pathname;
    const type = types[extname(file)];
    const path = join(root, file);
    if (!type || (!playerPage && !statSync(path, { throwIfNoEntry: false })?.isFile())) return false;
    response.writeHead(200, {
      "content-type": type,
      "cache-control": pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    response.end(playerPage ? index : readFileSync(path));
    return true;
  };
}
