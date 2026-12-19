# Narrator training set (CRD3 moments, Mercer style)

`narrations/` holds 846 judged Narrator records for training a small local Narrator, one file per kit. Each record is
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

## License

CRD3 is released under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); its transcripts come from the
[Critical Role Wiki](https://criticalrole.fandom.com/) community transcripts of Critical Role. These records adapt that
material and are shared under the same license. Critical Role is not affiliated with this project.
