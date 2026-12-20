#!/bin/bash
# After training on the 8x pod: keep the checkpoint with the lowest held-out loss, merge it into the bf16 base over all GPUs,
# then write the block-wise FP8 copy that serves on one H200.
cd /workspace
export USE_HUB_KERNELS=0 HF_HUB_OFFLINE=1
BEST=$(python3 -c "
import json
ev=[json.loads(l) for l in open('out/train.log') if '\"eval\"' in l]
print(min(ev, key=lambda e: e['heldout_loss'])['step'])")
echo "BEST ckpt-$BEST" | tee post.log
python3 merge_export.py /workspace/base /workspace/out/ckpt-$BEST /workspace/merged >> post.log 2>&1 || { echo MERGE_FAILED >> post.log; exit 1; }
python3 fp8_export.py /workspace/merged /workspace/fp8ref /workspace/fp8 >> post.log 2>&1 || { echo FP8_FAILED >> post.log; exit 1; }
echo POST_DONE >> post.log
