#!/bin/bash
# 8x H200: deps for FSDP2 training (system python), the Qwen3-Next-80B-A3B-Instruct bf16 base, and the official FP8 config/index
# plus its last shard (the MTP head that fp8_export.py copies). vinst.sh adds the vLLM venv.
cd /workspace
export HF_HUB_ENABLE_HF_TRANSFER=1 USE_HUB_KERNELS=0 UV_HTTP_TIMEOUT=180
M=https://pypi.tuna.tsinghua.edu.cn/simple
pip install -q --break-system-packages uv
uv pip install --system --break-system-packages -q --index-url $M "huggingface_hub[hf_xet]" hf_transfer > deps0.log 2>&1
(hf download Qwen/Qwen3-Next-80B-A3B-Instruct --local-dir /workspace/base > download.log 2>&1 && echo DOWNLOADED >> download.log) &
hf download Qwen/Qwen3-Next-80B-A3B-Instruct-FP8 config.json model.safetensors.index.json model-00008-of-00008.safetensors --local-dir /workspace/fp8ref > fp8ref.log 2>&1
uv pip install --system --break-system-packages -q --index-url $M "transformers==5.27.1" "peft==0.22.0" accelerate safetensors flash-linear-attention > deps.log 2>&1
MAX_JOBS=32 uv pip install --system --break-system-packages -q --no-build-isolation --index-url $M causal-conv1d >> deps.log 2>&1
pip uninstall -y -q --break-system-packages kernels >> deps.log 2>&1
python -c "import torch,transformers,peft,fla,causal_conv1d;print(torch.__version__,transformers.__version__,peft.__version__,fla.__version__,torch.cuda.device_count())" >> deps.log 2>&1
echo DEPS_EXIT $? >> deps.log
wait
echo SETUP_DONE >> deps.log
