"""Merges the LoRA adapter into the bf16 Qwen3-Next base (spread over every visible GPU) and saves it in the original checkpoint layout."""
import shutil, sys, torch
from pathlib import Path
from transformers import AutoModelForCausalLM
from peft import PeftModel
base, adapter, out = sys.argv[1:4]
m = AutoModelForCausalLM.from_pretrained(base, dtype=torch.bfloat16, device_map=sys.argv[4] if len(sys.argv) > 4 else "auto")
m = PeftModel.from_pretrained(m, adapter).merge_and_unload()
m.save_pretrained(out, max_shard_size="5GB")
for f in ["tokenizer.json", "tokenizer_config.json", "vocab.json", "merges.txt", "generation_config.json"]:
    if (Path(base) / f).exists(): shutil.copy(Path(base) / f, Path(out) / f)
print("MERGED", out)
