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
- **Brain direction and prompts** (Terra medium, the production Narrator, same 20 cases): `cue-off` drops the plan's
  `narratorCue`; `prompt-craft`, `prompt-terse` and `prompt-examples` append a craft paragraph, a brevity rule or three
  liked narrations from the training set to the system prompt.
- **History** (Terra medium, 20 follow-through cases with 1-5 earlier beats): `history-scene` is production's scene
  window; `history-full` hands over every public line verbatim; `history-compact` replaces everything before this turn
  with a `compactScene` summary; `history-none` keeps only this turn; `brain-brief` adds a Storyteller direction (story
  beat, pacing, callbacks, what not to repeat) that Sol medium writes from the public table lines, the way
  `storytellerDirection` reaches the Narrator in the hosted game.

## Results (2026-12-20)

740 narrations, 511 distinct, 1,022 blind judgments. Spend by the bench's meter: $9.30 narration (Brain, Narrator and
prose gate), $15.23 judging, $0.20 prose gate for the local arms, $2.28 pilot: $27.01 of the $80 cap. "First draft /
repaired / fallback" counts turns whose first draft passed, needed a repair, or fell back to the deterministic text.
On 20 cases one point of total is about the run-to-run noise of a single arm.

### Models

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `opus-none` | 18 / 2 / 0 | 4.45 | 4.12 | 4.03 | **21.48** | 22.40 | 20.55 | 3.6 / 5.0 s | 0.0389 |
| `opus-medium` | 16 / 3 / 1 | 4.67 | 4.00 | 3.83 | **21.23** | 22.35 | 20.10 | 4.8 / 8.1 s | 0.0507 |
| `opus-low` | 19 / 1 / 0 | 4.62 | 4.08 | 3.80 | **21.10** | 22.15 | 20.05 | 3.1 / 4.5 s | 0.0371 |
| `sol-medium` | 15 / 5 / 0 | 4.88 | 3.85 | 3.02 | **20.50** | 22.30 | 18.70 | 2.3 / 4.9 s | 0.0129 |
| `sonnet-low` | 15 / 5 / 0 | 4.53 | 3.90 | 3.50 | **20.48** | 21.55 | 19.40 | 2.6 / 3.6 s | 0.0236 |
| `sol-low` | 18 / 2 / 0 | 4.78 | 3.85 | 3.08 | **20.38** | 22.05 | 18.70 | 2.1 / 3.5 s | 0.0108 |
| `gemini-flash-none` | 17 / 2 / 1 | 4.65 | 3.85 | 3.40 | **20.35** | 21.55 | 19.15 | 2.6 / 4.1 s | 0.0047 |
| `sonnet-medium` | 14 / 6 / 0 | 4.45 | 3.83 | 3.50 | **20.30** | 21.50 | 19.10 | 2.8 / 3.9 s | 0.0225 |
| `sonnet-none` | 15 / 4 / 1 | 4.33 | 3.88 | 3.50 | **20.18** | 21.45 | 18.90 | 2.4 / 3.6 s | 0.0225 |
| `gemini-flash-medium` | 18 / 1 / 1 | 4.70 | 3.70 | 3.35 | **20.15** | 21.25 | 19.05 | 8.6 / 13.6 s | 0.0084 |
| `gemini-flash-low` | 16 / 3 / 1 | 4.65 | 3.70 | 3.27 | **20.10** | 21.35 | 18.85 | 2.8 / 5.2 s | 0.0039 |
| `deepseek-v4.1-flash-low` | 15 / 4 / 1 | 4.20 | 3.85 | 3.62 | **19.90** | 20.40 | 19.40 | 3.9 / 9.8 s | 0.0014 |
| `deepseek-v4.1-flash-medium` | 16 / 4 / 0 | 4.22 | 3.80 | 3.55 | **19.73** | 20.50 | 18.95 | 4.5 / 8.3 s | 0.0008 |
| `terra-medium` | 19 / 1 / 0 | 4.78 | 3.52 | 2.67 | **19.60** | 21.40 | 17.80 | 3.0 / 6.3 s | 0.0013 |
| `terra-none` | 20 / 0 / 0 | 4.75 | 3.52 | 2.67 | **19.45** | 21.30 | 17.60 | 6.6 / 8.1 s | 0.0029 |
| `terra-low` | 20 / 0 / 0 | 4.78 | 3.50 | 2.62 | **19.43** | 21.20 | 17.65 | 2.6 / 4.8 s | 0.0013 |
| `gemma4-31b-low` | 15 / 4 / 1 | 4.50 | 3.55 | 2.98 | **19.25** | 20.75 | 17.75 | 5.8 / 8.9 s | 0.0015 |
| `gemma4-31b-none` | 13 / 3 / 4 | 4.47 | 3.38 | 2.80 | **18.70** | 20.00 | 17.40 | 1.2 / 2.9 s | 0.0009 |
| `gemma4-31b-medium` | 15 / 3 / 2 | 4.42 | 3.45 | 2.88 | **18.70** | 20.15 | 17.25 | 6.1 / 16.1 s | 0.0015 |
| `tuned-fast-2b` | 17 / 2 / 1 | 4.55 | 3.30 | 2.65 | **18.60** | 20.15 | 17.05 | 1.6 / 2.6 s | 0.0000 |
| `tuned-lite-4b` | 17 / 3 / 0 | 4.60 | 3.42 | 2.62 | **18.55** | 20.40 | 16.70 | 3.1 / 6.1 s | 0.0000 |
| `deepseek-v4.1-flash-none` | 5 / 8 / 7 | 4.25 | 3.40 | 2.88 | **18.10** | 19.00 | 17.20 | 1.3 / 3.2 s | 0.0010 |
| `qwen3.8-27b-medium` | 9 / 6 / 5 | 4.12 | 3.20 | 2.85 | **17.70** | 18.65 | 16.75 | 10.6 / 34.7 s | 0.0081 |
| `qwen3.8-27b-low` | 11 / 4 / 5 | 3.98 | 3.05 | 2.77 | **17.27** | 18.30 | 16.25 | 7.4 / 17.1 s | 0.0064 |
| `qwen3.8-27b-none` | 5 / 4 / 11 | 4.45 | 2.95 | 2.38 | **17.18** | 18.55 | 15.80 | 1.9 / 3.1 s | 0.0019 |
| `gpt-oss-120b-low` | 11 / 4 / 5 | 4.08 | 2.88 | 2.45 | **16.85** | 18.25 | 15.45 | 2.1 / 3.9 s | 0.0006 |
| `gpt-oss-120b-medium` | 12 / 3 / 5 | 4.03 | 3.00 | 2.40 | **16.57** | 18.00 | 15.15 | 6.2 / 8.8 s | 0.0008 |
| `base-qwen3.5-4b` | 1 / 0 / 19 | 4.60 | 2.85 | 1.93 | **16.55** | 18.25 | 14.85 | 3.7 / 11.1 s | 0.0000 |

### Brain direction and prompts (Terra medium)

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `terra-medium` | 19 / 1 / 0 | 4.78 | 3.52 | 2.67 | **19.60** | 21.40 | 17.80 | 3.0 / 6.3 s | 0.0013 |
| `cue-off` | 20 / 0 / 0 | 4.78 | 3.52 | 2.65 | **19.48** | 21.35 | 17.60 | 3.6 / 6.6 s | 0.0011 |
| `prompt-examples` | 19 / 1 / 0 | 4.80 | 3.50 | 2.62 | **19.48** | 21.30 | 17.65 | 6.9 / 11.4 s | 0.0014 |
| `prompt-craft` | 19 / 1 / 0 | 4.78 | 3.52 | 2.65 | **19.45** | 21.15 | 17.75 | 4.2 / 9.0 s | 0.0020 |
| `prompt-terse` | 20 / 0 / 0 | 4.70 | 3.52 | 2.62 | **19.43** | 21.10 | 17.75 | 3.4 / 6.2 s | 0.0016 |

### History (Terra medium, follow-through cases)

| arm | first draft / repaired / fallback | fidelity | voice | craft | total /25 | Astra | Fable | first draft p50 / p90 | $/turn |
|---|---|---|---|---|---|---|---|---|---|
| `brain-brief` | 16 / 2 / 2 | 4.92 | 2.67 | 1.88 | **17.18** | 18.85 | 15.50 | 3.4 / 5.2 s | 0.0019 |
| `history-compact` | 15 / 3 / 2 | 4.95 | 2.60 | 1.82 | **17.12** | 18.85 | 15.40 | 3.3 / 5.1 s | 0.0021 |
| `history-scene` | 16 / 3 / 1 | 4.92 | 2.62 | 1.82 | **17.07** | 18.70 | 15.45 | 4.6 / 9.8 s | 0.0020 |
| `history-full` | 15 / 4 / 1 | 4.90 | 2.65 | 1.82 | **16.95** | 18.65 | 15.25 | 3.4 / 6.2 s | 0.0018 |
| `history-none` | 15 / 4 / 1 | 4.83 | 2.65 | 1.80 | **16.90** | 18.75 | 15.05 | 3.4 / 6.5 s | 0.0019 |


## Findings

- **Opus 5.5 is the best Narrator at every effort** (21.1-21.5), leading on voice and craft (about 4.0 / 3.9 against
  Terra's 3.5 / 2.7) and first on both judges. It costs about $0.04 a turn, 30x Terra, at 3.1-3.6 s first draft p50 at
  low or no reasoning.
- **Sol, Sonnet 5.5 and Gemini 3.8 Flash form the next tier** (20.1-20.5). Gemini Flash with no reasoning gives 20.35
  for $0.005 a turn at 2.6 s; Sol keeps the best fidelity (4.8-4.9) but writes flatter prose than Opus or Sonnet.
- **Reasoning barely matters for narration.** Within a model, none, low and medium sit within 0.4 of each other, while
  medium adds latency (Gemini Flash 2.6 to 8.6 s, Qwen 1.9 to 10.6 s). The exception is the weaker open models with
  reasoning off: DeepSeek and Qwen at none fail the validator far more often (7 and 11 fallbacks of 20).
- **Terra (production) scores 19.4-19.6** with the fewest repairs: it often reads the sealed facts back nearly as
  written, which keeps fidelity high and craft at 2.7.
- **Prompt and direction changes do not move Terra** (19.4-19.6, inside noise): dropping the cue, asking for craft or
  brevity, or adding examples changes neither craft nor voice.
- **History strategy does not move it either** on these cases (16.9-17.2 for scene, full, compact, none and the Brain
  brief), and fidelity stays at 4.8-4.95 everywhere. Full history and no history were the fastest turns; compaction
  adds a call before every narration. This set's histories are short (1-5 beats); long-game memory needs a longer fixture.
- **The tuned Narrators work and are cheap**: lite 4B 18.55 and fast 2B 18.60 against the untuned Qwen3.5-4B's 16.55
  with 19 fallbacks of 20, about one point under Terra, at no API cost and 1.6 s (2B) / 3.1 s (4B) first draft p50 on
  the Mac mini. Among hosted open weights, DeepSeek V4.1 Flash low or medium (19.7-19.9) and Gemma 4 31B low (19.25)
  are the closest to Terra; Qwen3.8 27B and gpt-oss-120b trail at 16.6-17.7.
- **Astra scores 1-4 points above Fable** on every arm; both put Opus on top and the base 4B, gpt-oss and Qwen at the bottom.

Per-arm narrations, every judgment with its reason, and the full report are in `results/`.
