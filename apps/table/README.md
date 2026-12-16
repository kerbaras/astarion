# Astarion · Mesa

Mobile-first player app for Astarion: narration feed, character sheet, grimoire, inventory, DM handouts, and dice you can roll by shaking the phone. It runs today on a recording of a real game and joins a local LiveKit room for voice and live events.

```sh
pnpm install && pnpm build && pnpm --filter @astarion/table build && pnpm --filter @astarion/table start
```

Open http://localhost:4173 (or `http://<your-lan-ip>:4173` on a phone), pick a character and choose **Partida grabada**.

## Live room (no cloud account)

```sh
livekit-server --dev --bind 0.0.0.0          # https://docs.livekit.io/home/self-hosting/local/
pnpm --filter @astarion/table mock-dm        # joins as "dm" and plays the recording into the room
pnpm --filter @astarion/table start          # serves the app and mints tokens at /api/livekit/token
```

Choose **Sala LiveKit** in the app. The token server points phones at the LiveKit server on the same host they loaded the app from; set `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and `LIVEKIT_ROOM` for anything else. Microphones and shake-to-roll need a secure context (HTTPS or localhost), so on a phone over plain LAN HTTP they stay off and dice roll by tap; text, dice and handouts still work.

## How it plugs in

Everything the UI shows comes from a `TableSource` (`src/sources/source.ts`) emitting `TableEvent`s (`src/protocol/table.ts`) and accepting `PlayerIntent`s:

| Source | Use |
| --- | --- |
| `ReplaySource` | Plays a recording; echoes your own actions and rolls locally. |
| `LiveKitSource` | Events on data topic `astarion.table`, intents on `astarion.intent`, room audio as the optional `VoiceChannel`. |

The real game server plugs in by publishing the same events into the room (or by a new `TableSource` over its HTTP API). The engine stays the authority: the app sends intents and renders what comes back.

## Recordings

`public/recordings/puerta-del-musgo.json` was exported from a real live-eval game (`pnpm sim:eval --live`, 10 rounds) with:

```sh
pnpm --filter @astarion/table export-recording -- --db path/to/game.sqlite --out public/recordings/puerta-del-musgo.json
```

The exporter replays the canon log through `@astarion/engine` read-only and maps sheets with `scripts/engine-sheet.ts`. Handouts are attached by location or narration cues from `recordings/handouts.json`.
