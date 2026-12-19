set -e
cd /workspace
pip install --break-system-packages -q -U "transformers>=5" peft accelerate datasets hf_transfer sentencepiece "huggingface_hub[cli]" 2>&1 | tail -2
pip install --break-system-packages -q flash-linear-attention causal-conv1d --no-build-isolation 2>&1 | tail -2 || echo "fla optional failed"
export HF_HUB_ENABLE_HF_TRANSFER=1
huggingface-cli download Qwen/Qwen3.5-2B --local-dir models/Qwen3.5-2B > /dev/null 2>&1 || hf download Qwen/Qwen3.5-2B --local-dir models/Qwen3.5-2B > /dev/null
huggingface-cli download Qwen/Qwen3.5-4B --local-dir models/Qwen3.5-4B > /dev/null 2>&1 || hf download Qwen/Qwen3.5-4B --local-dir models/Qwen3.5-4B > /dev/null
python -c "import transformers,torch,peft;print(transformers.__version__,torch.__version__,peft.__version__)"
echo SETUP_DONE
