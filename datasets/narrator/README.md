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
teacher saw under `previousScenesSummary` now sits in `currentSceneMessages`, where the runtime puts it. Retrain to pick them up.

`train/bench.py` times a model served by Ollama on the target machine (latency, decode speed, JSON validity):

```sh
python datasets/narrator/train/bench.py datasets/narrator/narrations/puerto-gris.jsonl --model narrator-fast-2b
```

## License

CRD3 is released under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); its transcripts come from the
[Critical Role Wiki](https://criticalrole.fandom.com/) community transcripts of Critical Role. These records adapt that
material and are shared under the same license. Critical Role is not affiliated with this project.
