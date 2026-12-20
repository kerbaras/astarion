# Changelog

## 1.0.0

The first release meant for a real table: friends join one link from their phones and play a campaign narrated by an AI game master.

- **Open rooms.** The host prints one short `/p/<code>` link. Players create a character, any seated player presses «Empezar la partida», and a reload or new tab returns to the same character through per-game cookies. An optional table password is typed once per device.
- **Mesa table app.** The player table is the Mesa design, served by `pnpm dm host` when `ASTARION_MESA_DIR` points at `apps/table/dist`, with push-to-talk voice input and narration subtitles synced to the narrator's voice.
- **Voice.** A deep Rioplatense narrator and a distinct, stable voice per NPC, with expression cues and whispers, at one loudness.
- **Models.** Sol 6.2 medium directs and narrates by default; `--provider`, `--narrator-provider` and `--openrouter-provider` choose other providers and routes, such as OpenRouter's `openai/ultrafast`.
- **Private campaigns.** `--kit` runs an external campaign kit on runtime 2 without adding it to the repository.
- **Hosting.** Round checkpoints and restore, a spend cap for official OpenAI models, Langfuse tracing, and Docker images that now include the Mesa table. See [Hosted playtests](docs/HOSTED_PLAYTEST.md) for sharing a table over a Cloudflare tunnel.
