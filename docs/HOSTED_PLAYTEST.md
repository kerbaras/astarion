# Hosted playtests

Build the server and Mesa with `pnpm build` and `pnpm --filter @astarion/table build`, then set `ASTARION_MESA_DIR` to the absolute path to `apps/table/dist`. Supply the provider key in the environment, and `ASTARION_GAME_PASSWORD` only if the table should have a password. Keep game data, logs and checkpoints in a private directory outside the checkout.

To retain rejected narration for calibration, set `ASTARION_PRIVATE_TERRA_TRACE` to an absolute JSONL path in that private directory. The host writes rejected drafts there, not to canon or the public audit. Drafts may contain information withheld from players; do not share them with the table.

```sh
pnpm dm host --runtime 2 --seats 4 --dados auto --cap-usd 100 \
  --log "$RUN/audit.jsonl" --data-dir "$RUN/games" \
  --checkpoints-dir "$RUN/checkpoints"
```

The room is open: share the one printed short link (`/p/<code>`, the same 128 random bits as the old `/play/game_<hex>` link, which still works) and anyone can sit down. Once everyone has a character, any seated player presses «Empezar la partida»; the table never waits for empty seats. `--seats 2|3|4` caps the party (default: four). Without `ASTARION_GAME_PASSWORD` there is no password; with one, send it separately and each device types it once. The host remembers each device's seat and typed password in HttpOnly cookies scoped to that game, so a reload or a new tab on the same browser goes straight back to the same character. Old dedicated links still work for their original seats unless the seat was claimed through the shared link. Treat those old links and the password together as private seat access. A loopback bind stays private; use a private proxy when hosting across machines.

The spend cap uses estimated OpenAI token prices for the requested service tier (Fast mode for `host` unless `--service-tier default`) and reserves for each request before sending it, including concurrent requests. It accounts for both the director and narrator and keeps reservations for calls with unknown usage. Only official OpenAI models with known prices are supported with the cap. `.model-spend.sqlite` in `--data-dir` stores the cap and spend, so a process restart or restoring an earlier game does not reset the tally. Keep this file in place; an existing ledger does not accept a different cap. Review the table notice and audit if the cap is reached.

## Sign in with Clerk

Set `CLERK_PUBLISHABLE_KEY` and either `CLERK_JWT_KEY` (the instance's PEM public key: verification needs no network call) or `CLERK_SECRET_KEY` (the host fetches the instance's keys once), and the host's home page (`/`) becomes where people sign in and open their own tables. The host no longer opens a table of its own at start. A signed-in account chooses the story kit, the seats (2–4) and an optional password of 8 or more characters; the director and narrator are the host's models. Each account keeps up to three open tables.

A signed-in table only answers signed-in accounts: anyone with the link signs in, types the password once if there is one (the owner never does) and creates a character. The account is the seat, so the same person sits back down from any browser or phone, and recovery links are off at these tables. Clerk session tokens from a browser must come from `--public-url`'s origin; the phone app sends none. The host lists the story kits under `ASTARION_KITS_DIR` (each `<name>/kit.json`; the repository's `campaigns/` by default) with `--kit`'s first. The host token still opens link-only tables through `POST /games`.

With `ASTARION_MANUALS_DIR` (an absolute, private directory on a volume, outside the data directory's `postgres-working-copy`) a signed-in host also keeps manuals its accounts bring. `PUT /manuals/<id>?title=<title>&system=dnd5e` with the manual as UTF-8 `text/markdown` (split by heading) or `text/plain` (`pdftotext` output, split by page and paragraph) imports it for the signed-in account; with the host token, add `&owner=<Clerk user id>` to import it for that account. Each manual is at most 8 MB and an account keeps up to 20. `GET /manuals` lists an account's manuals and `DELETE /manuals/<id>` removes one. Only tables that account opens search and cite them, beside the system's public rules text; with `ASTARION_QDRANT_URL` they get a Qdrant collection named after that account. Manual text never enters canon or the audit log, but the Rulekeeper's model provider and traces see the sections it reads, like any rules text.

```sh
CLERK_PUBLISHABLE_KEY=pk_live_… CLERK_JWT_KEY="$(cat clerk-jwt.pem)" \
  pnpm dm host --public-url https://mesa.example --data-dir "$RUN/games" --cap-usd 100
```

In the Clerk Dashboard, add the host's origin to the instance's allowed origins and turn on sign-in by email code for the phone app.

## Store games in Postgres

Set `ASTARION_DATABASE_URL` and the host keeps every game in Postgres instead of files in `--data-dir`. On start it applies the schema migrations, takes a Postgres advisory lock (a second host on the same database refuses to start) and rebuilds each game's SQLite working copy under `--data-dir/postgres-working-copy`, replacing whatever was there. Every canon event, turn journal, checkpoint and command receipt is copied to Postgres in commit order, and API answers wait until what they show is stored; while Postgres refuses writes they answer `503 storage_unavailable` and the copy retries. Canon in Postgres is append-only like the SQLite log, and projections are still rebuilt by replay. `.model-spend.sqlite` and `--checkpoints-dir` stay on local disk, and checkpoint restore below applies to file storage only.

```sh
ASTARION_DATABASE_URL=postgres://… pnpm dm db import --data-dir "$RUN/games"   # move existing saves in; games already stored are skipped
ASTARION_DATABASE_URL=postgres://… pnpm dm db export --game <id|code> --out game.sqlite   # one game as a file for the replay tools
```

## Share over a Cloudflare tunnel

A Cloudflare quick tunnel needs no account and gives an HTTPS origin, so the seat and password cookies work. Start it first, then pass its origin to the host so it prints the full invitation:

```sh
cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate   # prints https://<name>.trycloudflare.com
pnpm dm host --runtime 2 --seats 4 --dados auto --public-url https://<name>.trycloudflare.com \
  --provider openrouter --model openai/gpt-6.2-sol --reasoning-effort medium \
  --narrator-provider openrouter --narrator-model openai/gpt-6.2-sol --narrator-reasoning-effort medium \
  --openrouter-provider openai/ultrafast \
  --log "$RUN/audit.jsonl" --data-dir "$RUN/games" --checkpoints-dir "$RUN/checkpoints"
```

This routes the director and the narrator through OpenRouter's `openai/ultrafast` endpoint. `--cap-usd` does not apply to OpenRouter models, so watch spend on the OpenRouter dashboard. The quick-tunnel origin changes each time `cloudflared` restarts; restarting only the host keeps it.

## Resume from a checkpoint

`--checkpoints-dir` writes `<game-id>/round-0.sqlite` when the table starts, before any Turn 1 actions, and `round-<n>.sqlite` after each finalized round. Check the private audit for `round_checkpoint` or `checkpoint_error`. A checkpoint contains the campaign, transcript, and seat credentials; never commit or publish it.

1. Ask players to hold and stop the host gracefully. Keep copies of the current game database and audit before replacing anything.
2. In the **same** `--data-dir`, replace only `game_<id>.sqlite` with the selected backup under that exact original name. Ensure the stopped database has no stale `-wal` or `-shm` sidecars at that name before starting the host. Do not rewind `.model-spend.sqlite` or `.seat-revocations.sqlite`. The seat ledger keeps rotations made through recovery: an old bearer token and a used recovery link stay invalid after restore. This does not revoke the permanent seat invitation.
3. Restart with the same game password, data directory, and model settings. Replace `--seats 4` with `--resume-game game_<id>` (or the code from its short link) to print the existing room link without opening a new lobby. Use a new audit path and checkpoint directory to keep the old branch intact.
4. Have players reload their links. An expired combat deadline in a restored, completed round gets a fresh turn window. Confirm the restored turn before letting players act again.

## Replay held replies across beats

From the repository root, run the offline, original-content replay. It prints each of the eleven debts with its held beat and the later beat that published its answer.

```sh
pnpm build && node --test --test-name-pattern='sanitized T29/T31/T44' packages/brain/dist/test/turn-plan.test.js
```
