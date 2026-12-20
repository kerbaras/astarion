# Qwen3-Next-80B-A3B-Instruct Brain fine-tune (24k plans)

These scripts trained Qwen3-Next-80B-A3B-Instruct (no thinking) as the Astarion Brain. The run did one epoch of LoRA training on the final judged set of 24,066 Brain plans, using FSDP2 on 8x H200. They also merge the adapter into the BF16 base, export block-wise FP8, and serve the result on one H200 with vLLM.

| step | script | where |
|---|---|---|
| build the training set (pre-tokenized `train24k.pt`, `heldloss.pt`) | `build_data24k.py` | any box with the tokenizer |
| pod deps, BF16 base, official FP8 config/index + MTP shard | `setup_pod.sh` | 8x H200 pod |
| vLLM 0.35.0 venv on the volume | `vinst.sh` | pod |
| train (FSDP2, rank 16 / alpha 32, lr 1e-4, global batch 16, 1 epoch, eval + adapter checkpoint every 250 steps) | `launch.sh` → `train_fsdp.py` | pod |
| wait for a clean exit, then merge the lowest held-out-loss checkpoint and export FP8 | `after_train.sh` → `post_train.sh` → `merge_export.py`, `fp8_export.py` | pod |
| serve as `astarion-brain` on port 8000 (no reasoning parser: Instruct) | `serve.sh` | pod resumed on 1 GPU |

`build_data24k.py` keeps out every plan that the tuned 30B was scored on, so both models take the same tests. That means the unseen kits `hontanar` and `pozo-amargo`, the whole games behind the unseen-game split, and the 40 held-out plans (matched by id and by text). It also drops the FIREBALL files behind `unseen.jsonl`. After those exclusions it renders 23,558 training rows (637M tokens, about 27k tokens per plan) and 35 held-out loss rows. It prints counts only, never row text: `privateOnly` rows are trained on but must not appear in logs.

`fp8_export.py` quantizes every tensor that is F8_E4M3 in `Qwen/Qwen3-Next-80B-A3B-Instruct-FP8`, using 128x128 blocks. Transformers does not load the MTP head, so the exporter copies the official FP8 `mtp.*` tensors. The exported index matches the official one key for key (151,479 tensors).

## Run (Dec 2026)

- Training ran 1,473 steps at 12.8 s per step (6.4 GPU-seconds per plan) and took 5.3 h, plus about 7 min to load.
- Held-out loss fell from 0.905 to 0.196, 0.181, 0.173, 0.169 and 0.166 at steps 250 to 1250, and ended at 0.165 at step 1473. The final checkpoint was the best one.
- The merge took about 2 min on 8 GPUs and the FP8 export about 2 min. The FP8 model is 77 GB and takes 75 GiB of GPU memory in vLLM.
- **GPU spend: $252.5.** That is $249.4 for 5.89 h on 8x H200 at $42.32/h and $3.1 for 0.59 h on 1x H200 at $5.29/h. The pod and its volume were deleted afterwards, so the weights were not kept.

## Scores

These are the same three blind Terra judge tests the tuned 30B took. They used `eval/` from the 30B kit and the same tool schemas, and the judge was blind to which arm wrote each plan. Every request returned a `submit_turn_plan` call: 88 of 88 for the 80B.

| split | n | Sol (medium) | tuned 30B (10k) | tuned 80B (24k) |
|---|---|---|---|---|
| held-out plans | 40 | 3.92 | 3.30 | 3.42 |
| unseen kits | 24 | 3.67 | 2.92 | 3.12 |
| unseen games | 24 | 4.46 | 4.29 | 4.25 |
| weighted | 88 | **4.00** | 3.47 | **3.56** |

The follow-through test is in `../followthrough-eval/`: 76 held-out cases on the unseen kits, each with a promise or owed answer that is due this turn.

| | Sol (medium) | tuned 80B |
|---|---|---|
| plans returned | 75/76 | 76/76 |
| plans the engine accepts | 58 | 69 |
| due items settled | 51/80 | 66/80 |
| promises settled | 37/44 | 37/44 |
| owed answers paid | 14/36 | 29/36 |
| accepted and settles everything | 42 | **59** |

**Turn time on one H200:** sequential requests on the 40 held-out Brain prompts (about 26k input tokens each, with vLLM prefix caching) took a mean of 2.6 s, a median of 2.4 s, a p90 of 3.6 s and a max of 6.8 s.

The tuned 30B did not take the follow-through test, because its weights were not on this box.
