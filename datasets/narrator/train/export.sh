# Merge a LoRA into its base, convert to GGUF and quantize: export.sh <base dir> <adapter dir> <name>
set -e
cd /workspace
python - "$1" "$2" "merged/$3" <<'PY'
import sys, torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
base, adapter, out = sys.argv[1:]
model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.bfloat16)
model = PeftModel.from_pretrained(model, adapter).merge_and_unload()
model.save_pretrained(out); AutoTokenizer.from_pretrained(adapter).save_pretrained(out)
for extra in ("preprocessor_config.json", "video_preprocessor_config.json", "chat_template.jinja"):
    import os, shutil
    if os.path.exists(f"{base}/{extra}") and not os.path.exists(f"{out}/{extra}"): shutil.copy(f"{base}/{extra}", out)
print("merged", out)
PY
python llama.cpp/convert_hf_to_gguf.py "merged/$3" --outtype bf16 --outfile "gguf/$3-bf16.gguf"
llama.cpp/build/bin/llama-quantize "gguf/$3-bf16.gguf" "gguf/$3-Q4_K_M.gguf" Q4_K_M
ls -la gguf/
