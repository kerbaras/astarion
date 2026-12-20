"""Quantizes a merged bf16 Qwen3-Next checkpoint to the block-wise FP8 layout of Qwen/Qwen3-Next-80B-A3B-Instruct-FP8.

Every tensor that is F8_E4M3 in the official FP8 checkpoint is quantized in 128x128 blocks (e4m3, per-block float32
`weight_scale_inv` = amax / 448); all other tensors are copied as bf16. config.json comes from the official FP8 repo.
usage: python fp8_export.py <merged dir> <fp8 reference dir (config.json + model.safetensors.index.json)> <out dir>
"""
import json, shutil, sys, torch
from pathlib import Path
from safetensors import safe_open
from safetensors.torch import save_file
src, ref, out = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
B, FMAX = 128, torch.finfo(torch.float8_e4m3fn).max
quantized = {k[: -len("_scale_inv")] for k in json.load(open(ref / "model.safetensors.index.json"))["weight_map"] if k.endswith(".weight_scale_inv")}
dev = "cuda" if torch.cuda.is_available() else "cpu"

def quantize(w):
    rows, cols = w.shape
    pr, pc = -rows % B, -cols % B
    x = torch.nn.functional.pad(w.float(), (0, pc, 0, pr)).view((rows + pr) // B, B, (cols + pc) // B, B)
    scale = x.abs().amax(dim=(1, 3), keepdim=True).clamp(min=1e-12) / FMAX
    q = (x / scale).clamp(-FMAX, FMAX).to(torch.float8_e4m3fn).view(rows + pr, cols + pc)[:rows, :cols].contiguous()
    return q, scale.view((rows + pr) // B, (cols + pc) // B).contiguous()

weight_map, seen = {}, set()
for shard in sorted(Path(src).glob("*.safetensors")):
    tensors = {}
    with safe_open(shard, "pt", device=dev) as f:
        for k in f.keys():
            t = f.get_tensor(k)
            if k in quantized:
                tensors[k], tensors[k + "_scale_inv"] = quantize(t)
            else:
                tensors[k] = t.to(torch.bfloat16) if t.is_floating_point() else t
    tensors = {k: v.cpu() for k, v in tensors.items()}
    save_file(tensors, out / shard.name, metadata={"format": "pt"})
    weight_map.update({k: shard.name for k in tensors}); seen |= set(tensors)
    print(shard.name, len(tensors), flush=True)
# The MTP head is not loaded by transformers, so the merged checkpoint has none: copy the untouched official FP8 tensors.
ref_map = json.load(open(ref / "model.safetensors.index.json"))["weight_map"]
mtp = sorted(k for k in ref_map if k.startswith("mtp.") and k not in seen)
for name in sorted({ref_map[k] for k in mtp}):
    with safe_open(ref / name, "pt", device="cpu") as f:
        tensors = {k: f.get_tensor(k) for k in mtp if ref_map[k] == name}
    save_file(tensors, out / f"mtp-{name}", metadata={"format": "pt"})
    weight_map.update({k: f"mtp-{name}" for k in tensors}); seen |= set(tensors)
print("copied", len(mtp), "MTP tensors from the reference", flush=True)
missing = quantized - seen
assert not missing, f"{len(missing)} FP8 tensors missing from the merged checkpoint, e.g. {sorted(missing)[:3]}"
json.dump({"metadata": {}, "weight_map": weight_map}, open(out / "model.safetensors.index.json", "w"), indent=2)
shutil.copy(ref / "config.json", out / "config.json")
for f in ["tokenizer.json", "tokenizer_config.json", "vocab.json", "merges.txt", "generation_config.json"]:
    if (src / f).exists(): shutil.copy(src / f, out / f)
print("FP8", out, len(quantized), "quantized tensors")
