#!/bin/bash
# vLLM 0.35.0 in a venv on the volume, so it survives a stop/resume of the pod.
cd /workspace; export UV_HTTP_TIMEOUT=180 UV_CONCURRENT_DOWNLOADS=16
uv venv -q /workspace/vllm-venv
VIRTUAL_ENV=/workspace/vllm-venv uv pip install -q "vllm==0.35.0" --index-url https://pypi.tuna.tsinghua.edu.cn/simple \
  --extra-index-url https://download.pytorch.org/whl/cu130 --index-strategy unsafe-best-match > vllm-install.log 2>&1
/workspace/vllm-venv/bin/python -c "import vllm, torch; print(vllm.__version__, torch.__version__)" >> vllm-install.log 2>&1
echo VLLM_EXIT $? >> vllm-install.log
