#!/bin/bash
cd /workspace && mkdir -p out
export USE_HUB_KERNELS=0 HF_HUB_OFFLINE=1 LOAD_WAVE=4 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
torchrun --nproc_per_node 8 train_fsdp.py --model /workspace/base --train train24k.pt --heldout heldloss.pt \
  --epochs 1 --accum 16 --lr 1e-4 --rank 16 --eval-every 250 --out /workspace/out/adapter > train.out 2>&1
echo "EXIT $?" >> train.out
