# Narrator training set (CRD3 moments, Mercer style)

`narrations/` holds 836 judged Narrator records for training a small local Narrator, one file per kit. Each record is
one accepted Brain plan from [`../brain-plans/crd3/cases`](../brain-plans/crd3/cases) run through the real engine on a public or
synthetic kit; the Narrator request is the exact runtime one (`system-*.md`, `tools-*.json`, the public cue sheet and
the sealed `SceneOutcome` in `messages`), never hidden canon. `output` is the narration JSON, `heard` what the table hears.

The teacher (`gpt-6.1-terra`, medium effort) also saw the CRD3 transcript turns of the same moment as a style reference
(Matt Mercer's narration), with an explicit ban on reusing names, places, facts or phrases; the reference is not stored
in the record and is not part of the training prompt. A record is kept only when:

- the runtime validator and the prose gate accept the first draft (no fallback, no retry), and
- a blind judge (`gpt-6.1-terra`) scores it at least fidelity 5, voice 4, craft 3, agency 4, economy 4, total 21.

About 42% of drafts passed. `runs.json` has the generation reports (teacher, judge, spend, drops).

## Rebuild

```sh
pnpm build
python datasets/narrator/train/references.py datasets/brain-plans/crd3/cases/*.jsonl \
  --crd3 "<CRD3 repo>/data/cleaned data" --out out/narrator/refs.jsonl
node sim/dist/src/narrator-dataset.js generate <cases.jsonl> out/narrator/gen \
  --teacher gpt-6.1-terra --reference out/narrator/refs.jsonl --cap-usd 12
python datasets/narrator/train/build_sft.py datasets/narrator/narrations/*.jsonl --out out/narrator/sft
```

`build_sft.py` writes two arms: `fast-*.jsonl` (answer with the narration JSON) and `lite-*.jsonl` (a short `<think>`
plan, then the JSON). Train and export on one CUDA GPU (`train/setup.sh`, then):

```sh
python train.py --model models/Qwen3.5-2B --data sft/fast-train.jsonl --out out/fast-2b
python train.py --model models/Qwen3.5-4B --data sft/lite-train.jsonl --out out/lite-4b --thinking
bash export.sh models/Qwen3.5-2B out/fast-2b narrator-fast-2b   # merged bf16 + Q4_K_M GGUF
```

## Evaluate a local Narrator

Any OpenAI-compatible server (llama.cpp `llama-server`, Ollama) can stand in for the Narrator on the held-out cases in
`eval/cases.jsonl` (none are in the training set); the prose gate and judge stay on OpenAI:

```sh
node sim/dist/src/narrator-dataset.js generate datasets/narrator/eval/cases.jsonl out/eval-local \
  --narrator-url http://127.0.0.1:11434/v1 --narrator-model narrator-fast-2b --cap-usd 1.5
python datasets/narrator/train/compare.py datasets/narrator/eval/eval-terra out/eval-local
```

## Results

For every hosted model, reasoning effort and context strategy side by side, see the [Narrator benchmark](bench/README.md).

Same 100 held-out cases, Narrator served by llama.cpp on one A100 (OpenAI over its API). Kept means it passed the
runtime checks, the prose gate and the blind judge; scores are judge means over all judged cases.

| Narrator | GGUF | kept | fallback | fidelity | voice | craft | agency | economy | p50 | p90 |
|---|---|---|---|---|---|---|---|---|---|---|
| OpenAI `gpt-6.1-terra` (today) | - | 40 | 2 | 4.88 | 4.64 | 2.82 | 4.84 | 4.86 | 3.1 s | 5.0 s |
| fast, Qwen3.5-2B, 554 records | 1.3 GB | 34 | 19 | 4.90 | 4.33 | 2.72 | 4.70 | 4.72 | 1.6 s | 3.3 s |
| fast, Qwen3.5-2B, all 846 records | 1.3 GB | 31 | 13 | 4.79 | 4.40 | 2.92 | 4.59 | 4.68 | 1.1 s | 1.7 s |
| lite reasoning, Qwen3.5-4B, 554 records | 2.7 GB | 38 | 7 | 4.77 | 4.44 | 2.92 | 4.69 | 4.65 | 4.4 s | 7.2 s |

The models above were trained before three dataset fixes: ten second-draft narrations were dropped (846 to 836),
`build_sft.py` now keeps tool rounds and passes the Narrator tools to the chat template, and the table dialogue the
teacher saw under `previousScenesSummary` is now filed by scene the way the hosted table does it.

### After the dataset fixes

The same 100 cases, rerun with the corrected inputs (dialogue filed by scene) and the stricter count: a narration that
only passed after a repair round is dropped as `repaired` instead of kept. `v3` models are retrained on the 836 fixed
records with the same recipe; the older models are rerun as they were.

| Narrator | GGUF | kept | repaired | fallback | fidelity | voice | craft | agency | economy | p50 | p90 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| OpenAI `gpt-6.1-terra` (today) | - | 44 | 6 | 2 | 4.87 | 4.64 | 2.87 | 4.71 | 4.83 | 3.0 s | 4.5 s |
| fast, Qwen3.5-2B, 846 records | 1.3 GB | 32 | 13 | 14 | 4.71 | 4.31 | 2.87 | 4.63 | 4.53 | 2.1 s* | 3.9 s* |
| fast v3, Qwen3.5-2B, 836 fixed records | 1.3 GB | 28 | 15 | 13 | 4.83 | 4.31 | 2.81 | 4.61 | 4.63 | 2.0 s* | 4.0 s* |
| lite reasoning, Qwen3.5-4B, 554 records | 2.7 GB | 37 | 11 | 7 | 4.77 | 4.49 | 2.88 | 4.61 | 4.67 | 3.9 s* | 6.9 s* |
| lite reasoning v3, Qwen3.5-4B, 836 fixed records | 2.7 GB | **42** | 10 | 9 | 4.92 | 4.57 | 3.05 | 4.78 | 4.75 | 1.8 s | 2.9 s |

\* served while the lite v3 LoRA trained on the same A100, so these latencies are inflated; the lite v3 and OpenAI
rows ran without contention. Source: `eval/eval-{terra-v3,fast2b-v2-fixedinputs,fast2b-v3,lite4b-fixedinputs,lite4b-v3}`.

Retraining on the fixed set lifts the lite model from 37 to 42 kept, two short of OpenAI, with higher craft and
fidelity; the fast 2B does not improve (32 to 28 is within run-to-run noise) and still needs a repair round on 15 cases.

### Fewer fallbacks

The same 100 cases after the Narrator got a third draft before the deterministic recap and a stay-put result stopped
carrying the player's declared position (the Narrator must say the engine's exact sentence, so the prose gate's demand
for the position could never be met). The local runs used llama.cpp on an 8-vCPU box with no GPU, so their latency is
not comparable; the A100 numbers above stand.

| Narrator | kept | repaired | fallback | prose gate | judge |
|---|---|---|---|---|---|
| OpenAI `gpt-6.1-terra`, two drafts (above) | 44 | 6 | 2 | 16 | 32 |
| OpenAI `gpt-6.1-terra`, three drafts | 39 | 6 | 3 | 13 | 39 |
| lite reasoning v3, two drafts (above) | 42 | 10 | 9 | 16 | 23 |
| lite reasoning v3, three drafts | 31 | 16 | 5 | 11 | 37 |
| lite reasoning v3, three drafts + stay-put fix | 37 | 15 | 5 | 18 | 25 |

Kept only counts first drafts, which the extra draft never changes, so 31 vs 37 on the same model is run-to-run noise.
The lite model's five remaining fallbacks are drafts the gate rightly blocks on all three tries: a rejected run told as
done, a broken entry order, an invented scorpion, a name the table has not learned, and initiative read out as numbers;
OpenAI fails two of the same cases. Source: `eval/eval-{terra-main,lite4b-v3-3att,lite4b-v3-fix}`.

Serve a non-reasoning model with thinking off, or llama.cpp files its whole answer as reasoning and every case falls
back: `llama-server -m <gguf> --jinja --chat-template-kwargs '{"enable_thinking":false}'`.

`train/bench.py` times a model served by Ollama on the target machine (latency, decode speed, JSON validity):

```sh
python datasets/narrator/train/bench.py datasets/narrator/narrations/puerto-gris.jsonl --model narrator-fast-2b
```

## License

CRD3 is released under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); its transcripts come from the
[Critical Role Wiki](https://criticalrole.fandom.com/) community transcripts of Critical Role. These records adapt that
material and are shared under the same license. Critical Role is not affiliated with this project.
