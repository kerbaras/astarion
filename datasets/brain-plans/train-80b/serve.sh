#!/bin/bash
# Serves the FP8 tuned 80B Brain on one H200 as `astarion-brain` (port 8000; RunPod's nginx holds 8001). No reasoning parser: Instruct.
cd /workspace
export VLLM_BLOCKSCALE_FP8_GEMM_FLASHINFER=0 PATH=/workspace/vllm-venv/bin:$PATH HF_HUB_OFFLINE=1
vllm serve /workspace/fp8 --served-model-name astarion-brain --port 8000 --max-model-len 40960 \
  --enable-auto-tool-choice --tool-call-parser hermes --gpu-memory-utilization 0.92 > serve.log 2>&1
