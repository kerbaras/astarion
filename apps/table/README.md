# Astarion · Mesa

Mobile-first player app for Astarion: narration feed, character sheet, grimoire, inventory, DM handouts, and dice you can roll by shaking the phone.

## Hosted game

With Node 22 and the host's existing `OPENAI_API_KEY` configured, run from the repo root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @astarion/table build
ASTARION_MESA_DIR="$PWD/apps/table/dist" pnpm dm host --port 8787 --dados manual
```

Open the same printed invitation in two independent phone browser sessions. Share the game password separately. Players new to the lobby pick a name and class; Mesa remembers their seat and the table password in that browser, so a reload or the next visit goes straight back to the table. To return on another device, use the host's existing `/play/…#recovery=…` link: a seated player can create one from **Dejar la mesa**. The link is private, one-time, and expires in five minutes. Keep the host bound to loopback for local testing; use your existing private HTTPS access and `--public-url` for remote phones. Without `ASTARION_MESA_DIR`, the host serves the original web client. For UI development, run `pnpm --filter @astarion/table dev` and open the same `/play/…` path on the Vite port; it proxies the default local DM port.

The host decides whose turn it is, what rolls are pending, and what is accepted. Free dice are local; requested rolls go through the host. The hosted HTTP API does not currently publish handouts or provide a player voice channel.

For voiced narration, set `ELEVENLABS_API_KEY` in the host's environment before starting the same `pnpm dm host` command. At the live table Ciro's narration plays aloud as soon as a seat sits down; hanging up (or **Narración en voz alta** in the **La mesa** sheet) turns it off, and the text stays in the caption and the chat. Runtime 2 uses distinct Rioplatense voices for the narrator and NPCs: casting follows each NPC's first spoken appearance in the saved game, and is reconstructed on resume. There are 20 NPC voices; a larger cast's additional voices remain text-only.

Only public, published narration is sent to ElevenLabs; no microphone is used and generated audio is cached only in server memory. The cache is shared by seats, with a 25,000-character synthesis limit per host process. If the key is missing, a voice is unavailable, or synthesis fails, the transcript is still visible.

## Replay

```sh
pnpm install && pnpm build && pnpm --filter @astarion/table build && pnpm --filter @astarion/table start
```

Open http://localhost:4173 (or `http://<your-lan-ip>:4173` on a phone), pick a character and choose **Partida grabada**.

## LiveKit practice room (no cloud account)

```sh
livekit-server --dev --bind 0.0.0.0          # https://docs.livekit.io/home/self-hosting/local/
pnpm --filter @astarion/table mock-dm        # joins as "dm" and plays the recording into the room
pnpm --filter @astarion/table start          # serves the app without a token endpoint
```

Choose **Sala en vivo** in the replay lobby and enter the LiveKit WebSocket URL and a JWT issued privately by the room operator. The token's LiveKit identity must match the ID of the chosen character in the recording; grant it access to the mock DM's room (`astarion-mesa` by default). Hosted games do not use these tokens. Microphones and shake-to-roll need a secure context (HTTPS or localhost); on a phone over plain LAN HTTP use tap instead.

## How it plugs in

Everything the UI shows comes from a `TableSource` (`src/sources/source.ts`) emitting `TableEvent`s (`src/protocol/table.ts`) and accepting `PlayerIntent`s:

| Source | Use |
| --- | --- |
| `ReplaySource` | Plays a recording; echoes your own actions and rolls locally. |
| `LiveKitSource` | Events on data topic `astarion.table`, intents on `astarion.intent`, room audio as the optional `VoiceChannel`. |
| `HostedSource` | Authenticated state polls and strict messages, with receipts from the DM host. |

The engine stays the authority: the hosted app sends intents and renders what comes back.

## Recordings

`public/recordings/puerta-del-musgo.json` was exported from a real live-eval game (`pnpm sim:eval --live`, 10 rounds) with:

```sh
pnpm --filter @astarion/table export-recording -- --db path/to/game.sqlite --out public/recordings/puerta-del-musgo.json
```

The exporter replays the canon log through `@astarion/engine` read-only and maps sheets with `src/protocol/engine-sheet.ts`. Handouts are attached by location or narration cues from `recordings/handouts.json`.
