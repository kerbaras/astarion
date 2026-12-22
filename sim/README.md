# Persona playtest evaluation (redesign #17)

## Repeated DM-quality benchmark

```sh
ASTARION_KIT_PATH="$HOME/memory/dungeon_cf1f0e/files/icespire/kit.json" pnpm sim:eval --quality --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 10 --out-dir "$HOME/dm-quality-main"
```

Set `OPENAI_API_KEY` securely and use a fresh output directory. The quality mode starts the same
game server used by `pnpm dm serve --dados auto` on an ephemeral loopback port. The runner script
submits fixed opening actions; human-like simulated players continue from their authenticated seat's
view with no prepared story or GM keys. Each scene uses a fresh SQLite game and repeats the same
world/dice seed, so variation reflects model choices, not deliberately different starting worlds.
The two-player follow-through fixture proxies the disconnect reported in Kerb's Icespire playtest;
it is **not** a replay of that private game. The second fixture tests an Icespire-style job-board opening.

One spend ledger caps brain, narrator, player and judge requests combined, including reservations
for unconfirmed calls. The benchmark refuses a cap above $100; when running multiple arms in the same
round, allocate their caps so the sum is at most $100. `--arm main` selects the default context
system. To add another arm, register its `DmContextSystemFactory` under a unique name in
`sim/src/eval-arms.ts`, then run with `--arm <name>`. The same fixtures, seeds, judge and
spend accounting apply to every arm; use the same kit and repeat counts when comparing.

For the long-horizon benchmark, use the bundled original coastal-relay fixture (no private kit):

```sh
pnpm sim:eval --quality --long-horizon --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 15 --out-dir "$HOME/dm-quality-long-main-v2"
```

The 42 scripted beats plant six facts, three NPC promises and two deferred asks, travel away and return, and probe
continuity without repeating the details. The evaluator reads the closed local game's narrated
reply journal to count targeted asks marked held and later paid. The judge separately checks
that the original asker actually heard the answer and did not need to remind the DM.
Turns to answer are measured only for ledger-paid asks; no payments means no latency estimate.
Each judgment has a fixed checklist, a 96 KB evidence ceiling, 4,096 output tokens, and
at most one validation retry under the shared spend cap.
Keep the per-play details/SQLite private: they may contain the kit, secrets and seat credentials.
Only the redacted `summary.md` and `summary.json` are intended for comparison or sharing.

`--long-scene harbor-fair` runs the same checkpoints on an entity-rich harbor fair instead (8 places, 12 NPCs, a five-stop tour before the return), to measure retrieval that depends on how many people and places the table has met.

To have an outside agent (for example a Devin session) play the Brain, add `--external-brain <dir>`
(and a longer `--timeout-ms`, up to 7,200,000). Each turn-plan request is written to
`<dir>/<scene>-<play>/NNNN.request.json`; its `system` and `tools` fields name files written once per
distinct content. The agent answers with the `submit_turn_plan` arguments as `NNNN.reply.json`, or
calls another offered tool (memory, storyteller) with `{"call": "<tool>", "args": {...}}` and gets its
result in the next request; a plan the validator rejects comes back as the next request with the reason
appended. An exchange directory holding an earlier run's request or reply files is refused. Intent checks,
narration and players still use OpenAI. `log.jsonl` records when each request was asked and answered.
The single-game `--live` mode below takes the same flag, with plan files directly in `<dir>`.

The OpenAI direct judge runs independently at medium reasoning with a strict JSON schema and
checks every player line for asks, citing later evidence for each response. It sees the hidden facts
and reveal events but the player models do not. With the current reasoning model, the official API
does not offer temperature-zero or seed controls; the report records the configured and returned
judge model IDs. All six scores are 1–5 (higher is better), including the no-unsolicited-hints
criterion: only visible lack of progress **and** frustration justify gentle reorientation, never
giving away the solution. Play SD measures between-play variation of the judge means, and judge SD
measures variation of rejudging the same transcript. Treat small-`n` results as descriptive, not
evidence of statistical significance or broad campaign quality. Failed/incomplete judgments are
reported and excluded from aggregation, and an incomplete round exits nonzero.

`pnpm sim:eval --out-dir /path/to/new-eval` runs the hosted runtime 2 game with deterministic
offline fixtures; no credentials or server are needed. Use a new directory
with an existing parent. The output is `report.md`, `report.json` and a private
`game.sqlite` (the local hosted checkpoint includes seat credentials; do not
share it).

```sh
pnpm sim:eval --live --turns 6 --cap-usd 10 --out-dir /path/to/new-live-eval
```

Live mode uses the same adventure kit and world generation as `pnpm dm serve`.
Use `--live --kit /absolute/path/to/kit.private.json` to play a private v2 kit; keep the output directory private.
It chooses a fresh seed by default; pass `--seed N` to reproduce the generated world
and engine rolls, not the model dialogue. Pass `--runtime 1` for the legacy game.
Live mode requires `OPENAI_API_KEY`. It uses OpenAI direct, Sol medium as brain
and Terra medium as narrator, player and judge. Give players only the opening,
recent public dialogue and player-visible state, including the scene panel. Use `--personas` to select
two to four seats from `cautious,social,beginner,aggressive,chaotic`.
The turn cap ends a sample, not the campaign. `--timeout-ms` sets a deadline for
each round (including simulated submissions) and each review request.

The usage ledger covers referee intent calls, narration, players, debriefs and
judging. Before each request it reserves uncached input (serialized UTF-8
bytes plus framing allowance) and the full provider output limit, including
reasoning. It stops before a reservation would reach the cap even if other
calls are in flight. Successful calls settle against reported usage and the
shared standard rate table; missing usage retains the reservation. This is a
conservative estimate, not an invoice control or a cap shared by other processes.
The fixture makes no requests and reports zero spend.

Scenes are contiguous transcript segments keyed by canon travel, beat and
combat state at each line's event cursor. The current-game adapter uses
published text and existing canon evidence; action-, stage- and seed-matrix
hooks are deferred until the redesign supplies those contracts. Reports keep
unscored or partial reviews visible on failure. Speed uses nearest-rank p95
processing time with score cutoffs of 3, 6, 12 and 25 seconds; other scores
and scene comparisons are evidence-citing qualitative judgments, not human
pilot results. No audio is generated or measured.

# Demo text-session simulation

With Node 22 and the workspace dependencies installed, run:

```sh
pnpm sim --runs 1 --out-dir /tmp/astarion-sim-smoke
pnpm sim:replay --dir /tmp/astarion-sim-smoke
```

The simulation needs `GEMINI_API_KEY`; replay does not. Use `--runs 20` and a fresh output directory for the full sweep. Set `ASTARION_SIM_JOBS` to run up to four sessions concurrently (default: one). Seeds start at 42 and increment; override the first with `--seed`. Seeds make the engine rolls reproducible from the log, not the Gemini dialogue.

The harness sets the scene and gives each persona a turn objective. Gemini chooses the player's words and tactics and runs the DM; the canon engine alone rules on actions and consumes randomness. The fight stops on victory, party defeat, or a 60-turn cap. A cap is an incomplete session, not a replay mismatch.

Each session writes its SQLite canon and a JSON transcript. `report.json` records the per-session result, failed checks, a real engine-backed excerpt, the replayed projection hash, and estimated Gemini spend for the DM and players separately. The replay command reopens every SQLite file, re-resolves d20 proposals, and compares the projection with the report hash when present.

Cost uses the [Gemini 3.1 Flash-Lite Standard paid text rates](https://ai.google.dev/gemini-api/docs/pricing#gemini-3-1-flash-lite): $0.25 per million uncached input tokens, $0.025 per million cached input tokens, and $1.50 per million output tokens including thinking. These are model-call estimates, not invoices or the voice-session planning estimates in [Risks and cost](../docs/v2/risks-and-cost.md).

## Sol / Terra hosted speed comparison

With a fresh private output directory and `OPENAI_API_KEY` / `OPENROUTER_API_KEY` supplied through secure environment variables:

```sh
pnpm build
node sim/sol-speed.mjs all "$HOME/astarion-sol-speed-data"
node sim/sol-speed-summary.mjs "$HOME/astarion-sol-speed-data"
```

The runner accepts `router`, `direct`, or a single variant ID in place of `all`; `ASTARION_BENCH_JOBS` controls parallel sessions (default three). It uses the real hosted game on loopback with Terra low narration and caps each run at 14 resolutions. The frozen fixture is a reconstruction from PR #40's comparison report: the rock, dirt, and flash are matched by intent, not by exact wording. The script supplies the same eligible-player and manual-dice rules across variants; actual turn order and follow-ups can diverge with live model decisions. Direct Sol uses the OpenAI Responses API, because Chat Completions does not support tools with reasoning effort on these models.

Each result includes model request timings and cost, audited tools, canon events, and an estimate of synchronous canon read/transaction time. The remaining latency includes non-canon engine work, host overhead, and 40 ms readiness polling. The output directory also contains private hosted SQLite checkpoint files; **do not publish them**. Neither the regular application defaults nor the normal simulation use the benchmark's routing overrides.
