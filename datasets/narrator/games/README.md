# Narrator games

The [Narrator benchmark](../bench/README.md) scores single turns. This runs the finalists through whole hosted games:
every arm's Narrator voices the same long games of one private kit, with the same Sol-medium Brain and prose gate and
the same Terra-medium players (three personas, game `n` of every arm plays seed `7301 + n`). Two blind judges, Astra
and Fable, then score every turn the table heard on the benchmark's five axes (/25), and every whole game on
continuity, variety, pacing, agency and immersion (/25), shuffled across arms and never told an arm or model name.
Terra competes only as a Narrator.

```sh
pnpm build
# OPENAI_API_KEY (Brain, prose gate, players, Sol and Terra) and OPENROUTER_API_KEY (every other Narrator and both judges)
node sim/dist/src/narrator-games.js play datasets/narrator/games/games.json out/games --kit /abs/path/kit.json --cap-usd 125
node sim/dist/src/narrator-games.js judge datasets/narrator/games/games.json out/games --cap-usd 125
node sim/dist/src/narrator-games.js report datasets/narrator/games/games.json out/games
python3 datasets/narrator/games/chart.py out/games/report.json out/games/chart.png
```

The kit is loaded from its absolute path and never copied. Games, transcripts, sealed facts and judge reasons stay in the
output directory (files `0600`); `report` writes only per-arm numbers. Arms play side by side, each arm's games in
order; reruns skip finished games and the cap covers every run into the same directory (`spend.json`), so run one
process per directory. The tuned fast 2B points at `llama-server --jinja --chat-template-kwargs
'{"enable_thinking":false}'` on port 18092; run it in its own directory with `--arms tuned-fast-2b`, then copy its
`games/*.json` next to the others before judging.

## Arms (`games.json`)

Each finalist at its best benchmark effort: Opus 5.5 low (pinned to Anthropic), Gemini 3.8 Flash medium, Sonnet 5.5 low
(tied with none; low had more first drafts pass), Sol medium, Terra medium, and the tuned fast Qwen3.5-2B v3 (Q4_K_M)
on this box's CPU, no GPU. Three games each, 40 turns, played from the kit's opening through its first three quests.

## Results (`results/`)

![Score vs Narrator time and cost](results/chart.png)

| Narrator | turn score /25 | game score /25 | Narrator p50 / p90 | full turn p50 | Narrator $/turn | all $/turn | drafts/turn | fallbacks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Gemini 3.8 Flash medium | **19.03 ± 0.07** | **8.50 ± 0.29** | 13.0 / 34.9 s | 34.9 s | 0.020 | 0.120 | 1.33 | 6 |
| Sonnet 5.5 low | 18.54 ± 0.37 | 7.17 ± 0.73 | 4.7 / 10.2 s | 26.9 s | 0.057 | 0.171 | 1.77 | 21 |
| Sol medium | 18.50 ± 0.09 | 8.33 ± 0.33 | **3.6 / 7.5 s** | 25.6 s | 0.024 | 0.135 | 1.24 | 2 |
| Opus 5.5 low | 18.27 ± 1.37 | 8.00 ± 0.50 | 6.2 / 14.5 s | 28.9 s | 0.123 | 0.235 | 1.68 | 14 |
| Terra medium | 18.01 ± 0.16 | 8.00 ± 0.29 | 4.2 / 11.4 s | 25.6 s | **0.007** | 0.115 | 1.18 | 1 |
| Tuned fast 2B (CPU) | 15.73 ± 0.18 | 6.50 ± 0.29 | 66.6 / 130.1 s | 92.1 s | 0 (local) | 0.107 | 2.48 | 78 |

Three games per Narrator, 40 turns each (693 turns): one Opus game ended on its own at turn 16 and one Sol game stopped
on a hosted error at turn 37. ± is one standard error across an arm's three game means. 681 of 693 turns and all 18
games were scored by both judges; the rest went unjudged when the $150 cap was reached ($149.11 in total, pilot
included). Fallbacks count narrations where every draft failed and the table heard the engine's plain text instead.
These scores predate two fixes to which lines a judge reads: 29 combat turns were judged with the engine's turn prompt
in place of the player's action, and 3 turns where every Narrator call failed were left out.

- Gemini Flash leads on quality and is the most consistent over long games, at a third of Sonnet's Narrator cost, but
  its p90 of 35 s is the slowest of the API arms.
- Sol is the fastest and nearly matches Sonnet's score at under half its cost with 2 fallbacks in 117 turns.
- Opus swings the most from game to game (± 1.37); Terra is the cheapest Narrator but scores lowest of the API arms.
- The tuned fast 2B on this box's CPU falls about 3 points behind, needs 2.5 drafts a turn and falls back 78 times in 120
  turns, so it is not ready to narrate a long game.
