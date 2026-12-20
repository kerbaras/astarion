# Narrator benchmark

Which Narrator, reasoning effort and context strategy gives the table the best narration. Every arm voices the same
public cases through the hosted Narrator path (Game Master context, validator, Sol prose gate with repairs and the
deterministic fallback), and two blind judges, Astra (`openai/gpt-6.3-astra`) and Fable (`anthropic/claude-fable-5.2`),
score what the table heard on the five axes of `judgeSystem` (1-5 each, total /25). Judges see the sealed facts, the
earlier table lines and the narration, shuffled across arms, never an arm, model or strategy name; a narration two arms
share word for word is judged once. Terra competes only as a Narrator.

```sh
pnpm build
# OPENAI_API_KEY (Terra, Sol, prose gate, Brain) and OPENROUTER_API_KEY (every other model and both judges)
node sim/dist/src/narrator-bench.js narrate datasets/narrator/bench/bench.json out/bench --cap-usd 30 --concurrency 24
node sim/dist/src/narrator-bench.js judge datasets/narrator/bench/bench.json out/bench --cap-usd 60 --concurrency 16
node sim/dist/src/narrator-bench.js report datasets/narrator/bench/bench.json out/bench
```

`--arms id,id` runs a subset; reruns skip finished cases, and the cap covers every run into the same directory
(`spend.json`), so run one process per directory at a time. Local arms point at `llama-server` (`--jinja`; the base
model and the fast 2B with `--chat-template-kwargs '{"enable_thinking":false}'`) and run with `--concurrency 1`.

## Arms (`bench.json`)

- **Models** on 20 held-out cases from `eval/cases.jsonl`, each at no, low and medium reasoning: Terra and Sol direct on
  OpenAI; Sonnet 5.5, Opus 5.5 (pinned to Anthropic), Gemini 3.8 Flash, Qwen3.8 27B, Gemma 4 31B, DeepSeek V4.1 Flash
  and gpt-oss-120b on OpenRouter. "None" is `reasoning: {effort: "minimal"}` for Anthropic and Gemini (both reject
  disabled reasoning) and `{enabled: false}` for the open models. Sol rejects `none` and `minimal` and gpt-oss's floor
  is low, so neither has a no-reasoning arm.
- **Tuned vs base** on Kerb's Mac mini (Q4_K_M GGUFs, Metal): the tuned lite Qwen3.5-4B v3 (reasoning) and fast
  Qwen3.5-2B v3 Narrators against the untuned Qwen3.5-4B. No GPU was rented.
- **Brain direction and prompts** (Terra medium, the production Narrator, same 20 cases): every other arm gets the
  case's Game Master `narratorCue` the way the hosted game passes it; `cue-off` drops it; `prompt-craft`, `prompt-terse` and `prompt-examples` append a craft paragraph, a brevity rule or three
  liked narrations from the training set to the system prompt.
- **History** (Terra medium, 20 follow-through cases with 1-5 earlier beats): `history-scene` is production's scene
  window; `history-full` hands over every public line verbatim; `history-compact` replaces everything before this turn
  with a `compactScene` summary; `history-none` keeps only this turn; `brain-brief` adds a Storyteller direction (story
  beat, pacing, callbacks, what not to repeat) that Sol medium writes from the public table lines, the way
  `storytellerDirection` reaches the Narrator in the hosted game.

## Results (2026-12-20)

740 narrations, 517 distinct, each scored by both judges. Spend by the bench's meter: $48.40 of the $80 cap, including
a first full run ($27.01) whose Narrators never got the Game Master cue; every arm the cue or the history fix touches was
re-run ($21.39), and the three history arms neither touches (`history-scene`, `history-full`, `brain-brief`) and the
judgments of identical narrations were kept. "First draft / repaired / fallback" counts turns whose first draft passed,
needed a repair, or fell back to the deterministic text. On 20 cases about one point of total is noise: the rerun moved
single arms by up to 0.6.

### Models

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `opus-low` | 16 / 4 / 0 | 4.42 | 4.08 | 3.95 | **21.12** | 22.00 | 20.25 | 3.7 / 4.8 s | 0.0457 |
| `opus-none` | 19 / 1 / 0 | 4.28 | 4.08 | 3.90 | **20.90** | 21.55 | 20.25 | 3.5 / 4.9 s | 0.0379 |
| `opus-medium` | 19 / 1 / 0 | 4.40 | 4.12 | 3.75 | **20.80** | 21.90 | 19.70 | 4.5 / 8.3 s | 0.0431 |
| `gemini-flash-medium` | 16 / 4 / 0 | 4.83 | 3.73 | 3.40 | **20.50** | 21.95 | 19.05 | 9.4 / 14.4 s | 0.0103 |
| `gemini-flash-low` | 17 / 2 / 1 | 4.65 | 3.70 | 3.48 | **20.30** | 21.45 | 19.15 | 3.1 / 7.1 s | 0.0039 |
| `sonnet-none` | 13 / 6 / 1 | 4.47 | 3.83 | 3.45 | **20.25** | 21.30 | 19.20 | 2.4 / 3.8 s | 0.0249 |
| `sonnet-low` | 16 / 3 / 1 | 4.45 | 3.92 | 3.38 | **20.25** | 21.55 | 18.95 | 2.3 / 3.8 s | 0.0220 |
| `gemini-flash-none` | 17 / 2 / 1 | 4.72 | 3.73 | 3.35 | **20.23** | 21.40 | 19.05 | 2.5 / 4.4 s | 0.0047 |
| `sol-medium` | 18 / 2 / 0 | 4.83 | 3.88 | 2.95 | **20.15** | 21.55 | 18.75 | 2.4 / 4.3 s | 0.0124 |
| `sonnet-medium` | 17 / 3 / 0 | 4.28 | 3.88 | 3.55 | **20.15** | 21.50 | 18.80 | 2.2 / 3.6 s | 0.0203 |
| `sol-low` | 17 / 3 / 0 | 4.67 | 3.80 | 3.12 | **20.05** | 21.45 | 18.65 | 2.0 / 3.4 s | 0.0116 |
| `deepseek-v4.1-flash-medium` | 15 / 4 / 1 | 4.25 | 3.83 | 3.62 | **19.55** | 20.10 | 19.00 | 3.9 / 10.5 s | 0.0010 |
| `terra-medium` | 19 / 1 / 0 | 4.80 | 3.48 | 2.65 | **19.52** | 21.15 | 17.90 | 3.6 / 7.5 s | 0.0017 |
| `terra-none` | 20 / 0 / 0 | 4.72 | 3.55 | 2.67 | **19.48** | 21.30 | 17.65 | 2.3 / 3.2 s | 0.0018 |
| `terra-low` | 19 / 1 / 0 | 4.85 | 3.50 | 2.67 | **19.48** | 21.35 | 17.60 | 2.4 / 4.8 s | 0.0014 |
| `deepseek-v4.1-flash-low` | 15 / 3 / 2 | 4.08 | 3.88 | 3.52 | **19.43** | 19.75 | 19.10 | 4.1 / 11.2 s | 0.0012 |
| `gemma4-31b-low` | 15 / 3 / 2 | 4.35 | 3.52 | 2.95 | **19.02** | 20.45 | 17.60 | 7.7 / 11.4 s | 0.0017 |
| `tuned-fast-2b` | 14 / 4 / 2 | 4.67 | 3.50 | 2.67 | **19.00** | 20.70 | 17.30 | 1.6 / 2.6 s | 0.0000 |
| `gemma4-31b-none` | 14 / 1 / 5 | 4.65 | 3.38 | 2.70 | **18.77** | 19.90 | 17.65 | 1.2 / 1.6 s | 0.0008 |
| `tuned-lite-4b` | 18 / 2 / 0 | 4.62 | 3.52 | 2.70 | **18.75** | 20.50 | 17.00 | 3.6 / 6.2 s | 0.0000 |
| `gemma4-31b-medium` | 14 / 5 / 1 | 4.35 | 3.48 | 2.88 | **18.62** | 20.00 | 17.25 | 7.4 / 18.8 s | 0.0016 |
| `deepseek-v4.1-flash-none` | 9 / 6 / 5 | 4.10 | 3.55 | 3.15 | **18.38** | 19.40 | 17.35 | 1.6 / 3.0 s | 0.0007 |
| `qwen3.8-27b-medium` | 10 / 5 / 5 | 4.33 | 3.15 | 2.75 | **17.98** | 19.00 | 16.95 | 9.5 / 21.4 s | 0.0069 |
| `qwen3.8-27b-low` | 7 / 10 / 3 | 4.12 | 3.17 | 3.02 | **17.90** | 18.55 | 17.25 | 8.9 / 19.6 s | 0.0069 |
| `gpt-oss-120b-low` | 11 / 2 / 7 | 4.20 | 3.00 | 2.45 | **17.10** | 18.35 | 15.85 | 2.6 / 4.2 s | 0.0006 |
| `qwen3.8-27b-none` | 4 / 6 / 10 | 4.33 | 2.98 | 2.35 | **16.98** | 18.25 | 15.70 | 1.4 / 3.9 s | 0.0022 |
| `base-qwen3.5-4b` | 0 / 0 / 20 | 4.62 | 2.80 | 1.88 | **16.52** | 18.20 | 14.85 | 3.6 / 6.5 s | 0.0000 |
| `gpt-oss-120b-medium` | 6 / 10 / 4 | 3.92 | 2.88 | 2.30 | **15.95** | 17.45 | 14.45 | 6.4 / 11.6 s | 0.0011 |

### Brain direction and prompts (Terra medium)

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `prompt-craft` | 20 / 0 / 0 | 4.83 | 3.55 | 2.70 | **19.57** | 21.20 | 17.95 | 4.9 / 8.1 s | 0.0018 |
| `terra-medium` | 19 / 1 / 0 | 4.80 | 3.48 | 2.65 | **19.52** | 21.15 | 17.90 | 3.6 / 7.5 s | 0.0017 |
| `prompt-examples` | 19 / 0 / 1 | 4.78 | 3.52 | 2.55 | **19.35** | 21.20 | 17.50 | 3.4 / 7.7 s | 0.0019 |
| `prompt-terse` | 20 / 0 / 0 | 4.67 | 3.50 | 2.65 | **19.32** | 21.05 | 17.60 | 3.0 / 5.7 s | 0.0018 |
| `cue-off` | 18 / 1 / 1 | 4.78 | 3.48 | 2.58 | **19.15** | 21.20 | 17.10 | 3.0 / 5.7 s | 0.0013 |

### History (Terra medium, follow-through cases)

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `brain-brief` | 16 / 2 / 2 | 4.92 | 2.67 | 1.88 | **17.18** | 18.85 | 15.50 | 3.4 / 5.2 s | 0.0019 |
| `history-scene` | 16 / 3 / 1 | 4.92 | 2.62 | 1.82 | **17.07** | 18.70 | 15.45 | 4.6 / 9.8 s | 0.0020 |
| `history-compact` | 16 / 3 / 1 | 4.85 | 2.65 | 1.85 | **16.98** | 18.85 | 15.10 | 4.1 / 6.9 s | 0.0022 |
| `history-full` | 15 / 4 / 1 | 4.90 | 2.65 | 1.82 | **16.95** | 18.65 | 15.25 | 3.4 / 6.2 s | 0.0018 |
| `history-none` | 15 / 3 / 2 | 4.95 | 2.62 | 1.77 | **16.95** | 18.70 | 15.20 | 4.6 / 7.1 s | 0.0018 |

## Findings

- **Opus 5.5 is the best Narrator at every effort** (20.8-21.1), leading on voice and craft (about 4.1 / 3.9 against
  Terra's 3.5 / 2.7) and first on Fable. It costs about $0.04 a turn, over 20x Terra, at 3.5-3.7 s first draft p50 at
  low or no reasoning.
- **Gemini 3.8 Flash, Sonnet 5.5 and Sol form the next tier** (20.05-20.5). Gemini Flash with no reasoning gives 20.23
  for $0.005 a turn at 2.5 s; Sol keeps the best fidelity (4.7-4.8) but writes flatter prose than Opus or Sonnet.
- **Reasoning barely matters for narration.** Within a model, none, low and medium sit within 0.6 of each other (gpt-oss
  medium is 1.2 worse than low), while medium adds latency (Gemini Flash 2.5 to 9.4 s first draft, Qwen 1.4 to 9.5 s).
  With reasoning off the weaker open models fall back more often: Qwen 10, Gemma and DeepSeek 5 of 20.
- **Terra (production) scores 19.5 at every effort** with the fewest repairs: it often reads the sealed facts back
  nearly as written, which keeps fidelity high and craft at 2.7.
- **The Game Master cue, prompt addenda and history strategy do not move Terra**: dropping the cue costs 0.4, the craft,
  brevity and examples addenda land at 19.3-19.6, and scene, full, compacted, no history and the Brain brief land at
  16.95-17.2 with fidelity 4.85-4.95 everywhere. Full history gives the fastest turns; compaction adds a call before
  every narration. This set's histories are short (1-5 beats); long-game memory needs a longer fixture.
- **The tuned Narrators work and are cheap**: fast 2B 19.0 and lite 4B 18.75 against the untuned Qwen3.5-4B's 16.52
  with 20 fallbacks of 20, half a point under Terra, at no API cost and 1.6 s (2B) / 3.6 s (4B) first draft p50 on the
  Mac mini. Among hosted open weights, DeepSeek V4.1 Flash low or medium (19.4-19.55) and Gemma 4 31B low (19.0) are
  closest to Terra; Qwen3.8 27B and gpt-oss-120b trail at 16.0-18.0.
- **Astra scores 0.6-3.6 points above Fable** on every arm; both put Opus on top and the base 4B, gpt-oss and Qwen at
  the bottom.

Per-arm narrations, every judgment with its reason, and the full report are in `results/`.
