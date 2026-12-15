# Demo text-session simulation

With Node 22 and the workspace dependencies installed, run:

```sh
pnpm sim --runs 1 --out-dir /tmp/astarion-sim-smoke
pnpm sim:replay --dir /tmp/astarion-sim-smoke
```

The simulation needs `GEMINI_API_KEY`; replay does not. Use `--runs 20` and a fresh output directory for the full sweep. Set `ASTARION_SIM_JOBS` to run up to four sessions concurrently (default: one). Seeds start at 42 and increment; override the first with `--seed`. Seeds make the engine rolls reproducible from the log, not the Gemini dialogue.

The harness sets the scene and gives each persona a turn objective. Gemini chooses the player's words and tactics and runs the DM; the canon engine alone rules on actions and consumes randomness. The fight stops on victory, party defeat, or a 60-turn cap. A cap is an incomplete session, not a replay mismatch.

Each session writes its SQLite canon and a JSON transcript. `report.json` records the per-session result, failed checks, a real engine-backed excerpt, the replayed projection hash, and estimated Gemini spend for the DM and players separately. The replay command reopens every SQLite file, re-resolves d20 proposals, and compares the projection with the report hash when present.

Cost uses the [Gemini 3.1 Flash-Lite Standard paid text rates](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite): $0.25 per million uncached input tokens, $0.025 per million cached input tokens, and $1.50 per million output tokens including thinking. These are model-call estimates, not invoices or the voice-session planning estimates in [Risks and cost](../docs/v2/risks-and-cost.md).
