import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { DmModel } from "@astarion/brain";
import { clerkAccounts, clerkFrontendApi } from "../src/accounts.js";
import { createGameServer, kitCatalog } from "../src/serve.js";
import { gameLink } from "../src/game-link.js";

const hostToken = "test-host-token";
const frontendApi = "clerk.astarion.test";
const publishableKey = `pk_test_${Buffer.from(`${frontendApi}$`).toString("base64")}`;
const origin = "https://mesa.astarion.test";
const clerk = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const model: DmModel = { async generate() { throw new Error("Opening a table must not call the model."); } };

/** A Clerk session token as the Frontend API issues it: RS256 with Clerk's session category, `sub` the user, `azp` the page's origin. */
function sessionToken(sub: string, { key = clerk.privateKey, azp = origin as string | null, expiresIn = 60 } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT", kid: "ins_test", cat: "cl_B7d4PD111AAA" })}.${part({
    sub, sid: `sess_${sub}`, iss: `https://${frontendApi}`, iat: now - 5, nbf: now - 5, exp: now + expiresIn, ...(azp && { azp }),
  })}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(key, "base64url")}`;
}

function mesaDir() {
  const dir = mkdtempSync(join(tmpdir(), "astarion-mesa-"));
  writeFileSync(join(dir, "index.html"), '<html><head><link rel="manifest" href="/manifest.webmanifest" /></head><body></body></html>');
  return dir;
}

async function setup(t: TestContext, dataDir = mkdtempSync(join(tmpdir(), "astarion-accounts-"))) {
  const mesa = mesaDir();
  const audit: Record<string, unknown>[] = [];
  const { server, close } = createGameServer(model, {
    dataDir, seed: 42, timeoutMs: 2_000, hostToken, web: true, mesaDir: mesa, audit: (event) => audit.push(event),
    accounts: clerkAccounts({ publishableKey, jwtKey: clerk.publicKey.export({ type: "spki", format: "pem" }).toString(),
      authorizedParties: [origin] }),
    kits: kitCatalog(), models: { director: "openai/director-test", narrator: "openai/narrator-test" },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let closing: Promise<void> | undefined;
  const stop = () => closing ??= close();
  t.after(stop);
  t.after(() => rmSync(mesa, { recursive: true, force: true }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, { as, password, cookie, body }: { as?: string; password?: string; cookie?: string; body?: object } = {}) =>
    fetch(base + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: {
        ...(as && { authorization: `Bearer ${as}` }), ...(password && { "x-astarion-password": password }),
        ...(cookie && { cookie }), ...(body && { "content-type": "application/json" }),
      },
    });
  return { base, call, audit, dataDir, stop };
}

const read = async (response: Response, status: number) => {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
};

test("the publishable key names the Clerk Frontend API the table loads from", () => {
  assert.equal(clerkFrontendApi(publishableKey), frontendApi);
  assert.throws(() => clerkFrontendApi("sk_test_abc"), /clave publicable/);
});

test("a signed-in account opens a table with a password and a story kit; another joins it through the room link", async (t) => {
  const { base, call, audit } = await setup(t);
  const ana = sessionToken("user_ana");
  const leo = sessionToken("user_leo");

  assert.equal((await read(await call("/games", { body: { size: 3 } }), 401)).code, "sign_in");
  assert.equal((await read(await call("/kits"), 401)).code, "sign_in");
  const { kits, models } = await read(await call("/kits", { as: ana }), 200);
  assert.deepEqual(kits.map(({ id }: { id: string }) => id), ["canon_demo", "ink_and_iron", "lantern_watch"]);
  assert.deepEqual(models, { director: "openai/director-test", narrator: "openai/narrator-test" });
  assert.equal((await read(await call("/games", { as: ana, body: { kit: "missing" } }), 400)).code, "unknown_kit");
  assert.equal((await call("/games", { as: ana, body: { password: "short" } })).status, 400);
  for (const password of ["clave-con-🐉-dragón", " espacio-delante", "espacio-detrás "]) {
    assert.equal((await call("/games", { as: ana, body: { password } })).status, 400, "a header cannot carry it as typed");
  }

  const room = await read(await call("/games", { as: ana, body: { size: 3, password: "contraseña-mesa", kit: "lantern_watch" } }), 201);
  assert.equal(room.link, gameLink(room.gameId));
  assert.deepEqual({ ...room, gameId: undefined, link: undefined, createdAt: undefined }, {
    gameId: undefined, link: undefined, createdAt: undefined, kit: { id: "lantern_watch", title: kits[2].title }, models,
    phase: "lobby", taken: 0, size: 3, owner: true, seated: false, password: true,
  });
  assert.doesNotMatch(JSON.stringify(audit), /contraseña-mesa/);
  const page = await fetch(base + room.link);
  assert.equal(page.status, 200);
  assert.match(await page.text(), new RegExp(`<meta name="astarion-clerk-key" content="${publishableKey}" />`));
  const policy = page.headers.get("content-security-policy")!;
  assert.ok(policy.includes(`script-src 'self' https://${frontendApi} https://challenges.cloudflare.com https://*.protect.clerk.com;`));
  assert.ok(policy.includes(`connect-src 'self' https://${frontendApi} https://*.protect.clerk.com:*;`));

  const table = `/games/${room.gameId}`;
  assert.equal((await read(await call(`${table}/lobby`), 401)).code, "sign_in", "the link alone does not open an account's table");
  assert.equal((await read(await call(`${table}/lobby`, { as: leo }), 401)).code, "invalid_password");
  assert.equal((await read(await call(`${table}/lobby`, { as: leo, password: "otra-contraseña" }), 401)).code, "invalid_password");
  assert.equal((await read(await call(`${table}/me`, { as: leo, password: "contraseña-mesa" }), 401)).code, "invalid_seat");
  const joined = await call(`${table}/join`, { as: leo, password: "contraseña-mesa", body: { name: "Luz", job: "sanador" } });
  const luz = await read(joined, 201);
  assert.equal(joined.headers.getSetCookie().some((cookie) => cookie.startsWith("astarion_seat=")), false);
  const proof = joined.headers.getSetCookie().find((cookie) => cookie.startsWith("astarion_password="))!.split(";")[0];
  assert.equal((await read(await call(`${table}/join`, { as: leo, cookie: proof, body: { name: "Sol", job: "mago" } }), 409)).code,
    "already_seated");

  // Another device: the same account, a fresh token and no cookies, sits back down as the same character.
  assert.deepEqual(await read(await call(`${table}/me`, { as: sessionToken("user_leo"), password: "contraseña-mesa" }), 200),
    { playerId: luz.playerId, name: "Luz", token: luz.token });
  assert.equal((await read(await call(`${table}/recovery`, { as: leo, cookie: proof, body: {} }), 409)).code, "sign_in_table");

  // The owner never types the password of the table they opened.
  await read(await call(`${table}/join`, { as: ana, body: { name: "Mira", job: "mago" } }), 201);
  assert.deepEqual(await read(await call(`${table}/start`, { as: ana, body: {} }), 200), { phase: "waiting" });
  const state = await read(await call(`${table}?after=0`, { as: leo, cookie: proof }), 200);
  assert.deepEqual(state.party.map(({ name }: { name: string }) => name), ["Luz", "Mira"]);
  assert.equal((await read(await call(`${table}?after=0`, { as: sessionToken("user_eve"), password: "contraseña-mesa" }), 401)).code,
    "invalid_seat", "a stranger with the link and the password still has no seat");

  const { rooms } = await read(await call("/games", { as: leo }), 200);
  assert.deepEqual(rooms.map(({ gameId, owner, seated, phase }: Record<string, unknown>) => ({ gameId, owner, seated, phase })),
    [{ gameId: room.gameId, owner: false, seated: true, phase: "waiting" }]);
  assert.deepEqual((await read(await call("/games", { as: sessionToken("user_eve") }), 200)).rooms, []);
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(`contraseña-mesa|${leo}|${luz.token}`));
});

test("only current Clerk session tokens from the table's origin sign in", async (t) => {
  const { call } = await setup(t);
  const open = (as: string) => call("/kits", { as });
  assert.equal((await open(sessionToken("user_ana", { expiresIn: -60 }))).status, 401, "expired");
  assert.equal((await open(sessionToken("user_ana", { key: stranger.privateKey }))).status, 401, "another instance's key");
  assert.equal((await open(sessionToken("user_ana", { azp: "https://evil.example" }))).status, 401, "another site");
  assert.equal((await open(sessionToken("user_ana", { azp: null }))).status, 200, "the mobile app sends no origin");
  assert.equal((await open(hostToken)).status, 401);
  assert.equal((await open("a.b.c")).status, 401);
});

test("an account's tables, seats and password survive a host restart, and each account keeps a few open", async (t) => {
  const first = await setup(t);
  const ana = sessionToken("user_ana");
  const leo = sessionToken("user_leo");
  const room = await read(await first.call("/games", { as: ana, body: { password: "contraseña-mesa" } }), 201);
  const seat = await read(await first.call(`/games/${room.gameId}/join`, { as: leo, password: "contraseña-mesa",
    body: { name: "Luz", job: "sanador" } }), 201);
  await first.stop();

  const { call } = await setup(t, first.dataDir);
  t.after(() => rmSync(first.dataDir, { recursive: true, force: true }));
  assert.equal((await read(await call(`/games/${room.gameId}/me`, { as: leo }), 401)).code, "invalid_password");
  assert.deepEqual(await read(await call(`/games/${room.gameId}/me`, { as: leo, password: "contraseña-mesa" }), 200),
    { playerId: seat.playerId, name: "Luz", token: seat.token });
  const [listed] = (await read(await call("/games", { as: ana }), 200)).rooms;
  assert.equal(listed.kit.id, "canon_demo", "the default story kit");
  assert.equal(listed.taken, 1);

  const { gameId: spare } = await read(await call("/games", { as: ana, body: {} }), 201);
  await read(await call("/games", { as: ana, body: {} }), 201);
  assert.equal((await read(await call("/games", { as: ana, body: {} }), 429)).code, "room_limit");
  await read(await call("/games", { as: leo, body: {} }), 201);

  // Only the account that opened a lobby closes it, and closing frees one of its tables.
  assert.equal((await call(`/games/${spare}/close`, { as: leo, body: {} })).status, 401);
  assert.deepEqual(await read(await call(`/games/${spare}/close`, { as: ana, body: {} }), 200), { phase: "finished" });
  await read(await call("/games", { as: ana, body: {} }), 201);
});

test("the host token still opens link-only tables next to accounts' tables", async (t) => {
  const { base, call } = await setup(t);
  const { gameId } = await read(await call("/games", { as: hostToken, body: { size: 2, open: true } }), 201);
  const joined = await call(`/games/${gameId}/join`, { body: { name: "Mira", job: "mago" } });
  await read(joined, 201);
  assert.ok(joined.headers.getSetCookie().some((cookie) => cookie.startsWith("astarion_seat=")));
  const home = await fetch(base + "/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /astarion-clerk-key/);
});
