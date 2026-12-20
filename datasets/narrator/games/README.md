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
