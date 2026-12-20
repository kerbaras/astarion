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
/** A table invite: the short `/p/<code>` link, or the older `/play/game_<hex>` one. */
export const playerPage = /^\/(?:p\/[A-Za-z0-9_-]{22}|play\/game_[a-f0-9]{32})\/?$/;
const manifestPath = "/manifest.webmanifest";

export function mesaAssets(directory: string) {
  const root = resolve(directory);
  const index = readFileSync(join(root, "index.html"), "utf8");
  return (pathname: string, response: ServerResponse) => {
    const play = playerPage.test(pathname);
    const launchPath = pathname.endsWith(manifestPath) ? pathname.slice(0, -manifestPath.length) : "";
    const hostedManifest = playerPage.test(launchPath);
    if (!play && !hostedManifest && !publicFile.test(pathname)) return false;
    const file = play ? "index.html" : hostedManifest ? manifestPath : pathname;
    const type = types[extname(file)];
    const path = join(root, file);
    if (!type || (!play && !statSync(path, { throwIfNoEntry: false })?.isFile())) return false;
    const content = play ? index.replace(`href="${manifestPath}"`, `href="${pathname.replace(/\/$/, "")}${manifestPath}"`)
      : hostedManifest ? JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), start_url: launchPath, scope: launchPath })
        : readFileSync(path);
    response.writeHead(200, {
      "content-type": type,
      "cache-control": pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    response.end(content);
    return true;
  };
}
