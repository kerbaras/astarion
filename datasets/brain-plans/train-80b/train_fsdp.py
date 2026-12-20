"""FSDP2 LoRA fine-tune of Qwen3-Next-80B-A3B-Instruct as the Astarion Brain.

Each example is the exact Brain request (system + tools + user) and the accepted submit_turn_plan call.
Loss covers only the assistant's tool call; logits are computed for those positions only, since prompts are ~26k tokens.
Ranks load the full bf16 model on CPU in waves of LOAD_WAVE (host RAM holds one copy per loading rank) and shard it onto the GPUs.
The adapter is saved to <out>/../ckpt-<step> at every held-out eval and to <out> at the end.
"""
import argparse, datetime, gc, json, math, os, random, time
import torch
import torch.distributed as dist
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import LoraConfig, get_peft_model
from torch.distributed.fsdp import fully_shard, MixedPrecisionPolicy

ap = argparse.ArgumentParser()
ap.add_argument("--model", required=True)
ap.add_argument("--train", default="train.jsonl")
ap.add_argument("--heldout", default="heldout.jsonl")
ap.add_argument("--out", default="adapter")
ap.add_argument("--epochs", type=float, default=2)
ap.add_argument("--lr", type=float, default=1e-4)
ap.add_argument("--rank", type=int, default=16)
ap.add_argument("--accum", type=int, default=8, help="global batch (examples per optimizer step)")
ap.add_argument("--limit", type=int, default=0)
ap.add_argument("--experts", default="grouped_mm")
ap.add_argument("--dtype", default="bfloat16")
ap.add_argument("--eval-every", type=int, default=250)
a = ap.parse_args()

world, rank = int(os.environ.get("WORLD_SIZE", 1)), int(os.environ.get("RANK", 0))
if world > 1:
    dist.init_process_group("nccl" if torch.cuda.is_available() else "gloo", timeout=datetime.timedelta(hours=2))
assert a.accum % world == 0, "global batch must divide by world size"
dev = f"cuda:{int(os.environ.get('LOCAL_RANK', 0))}" if torch.cuda.is_available() else "cpu"
if dev != "cpu": torch.cuda.set_device(dev)
tok = AutoTokenizer.from_pretrained(a.model)
def load(path):
    if path.endswith(".pt"):
        rows = [(x.long(), k) for x, k in torch.load(path)]
        return rows[: a.limit] if a.limit else rows
    rows = [json.loads(l) for l in open(path)]
    rows = rows[: a.limit] if a.limit else rows
    out = []
    for r in rows:
        p = tok(r["prompt"], add_special_tokens=False)["input_ids"]
        c = tok(r["completion"].rstrip("\n"), add_special_tokens=False)["input_ids"]
        out.append((torch.tensor(p + c), len(c)))
    return out
train, held = load(a.train), load(a.heldout)
if rank == 0: print(f"train {len(train)} heldout {len(held)} tokens/epoch {sum(len(x) for x, _ in train)}", flush=True)

def build():
    torch.manual_seed(0)
    m = AutoModelForCausalLM.from_pretrained(a.model, dtype=getattr(torch, a.dtype), device_map="cpu",
                                             attn_implementation="sdpa", experts_implementation=a.experts)
    m.config.use_cache = False
    m.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    m.enable_input_require_grads()
    m = get_peft_model(m, LoraConfig(r=a.rank, lora_alpha=2 * a.rank, lora_dropout=0.0, task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "in_proj_qkvz", "out_proj"],
        target_parameters=["mlp.experts.gate_up_proj", "mlp.experts.down_proj"]))
    if rank == 0: m.print_trainable_parameters()
    mp = MixedPrecisionPolicy(param_dtype=torch.bfloat16, reduce_dtype=torch.float32)
    for layer in m.base_model.model.model.layers:
        fully_shard(layer, mp_policy=mp)
    fully_shard(m, mp_policy=mp)
    return m

wave = int(os.environ.get("LOAD_WAVE", world))
for first in range(0, world, wave):
    if first <= rank < first + wave:
        model = build(); gc.collect()
        print(f"rank {rank} loaded and sharded", flush=True)
    if world > 1: dist.barrier()
if rank == 0: print("sharded", torch.cuda.memory_allocated() / 2**30, flush=True)

def loss_of(ids, k):
    ids = ids.to(dev)[None]
    logits = model(input_ids=ids, logits_to_keep=k + 1).logits[0, :-1].float()
    return torch.nn.functional.cross_entropy(logits, ids[0, -k:].to(logits.device))

@torch.no_grad()
def evaluate():
    model.eval()
    tot = torch.zeros(2, device=dev)
    for i in range(rank, math.ceil(len(held) / world) * world, world):  # same number of forwards on every rank (FSDP collectives)
        x, k = held[i % len(held)]
        loss = loss_of(x, k).item()
        if i < len(held): tot += torch.tensor([loss, 1.0], device=dev)
    if world > 1: dist.all_reduce(tot)
    model.train()
    return (tot[0] / tot[1]).item()

def save(path):
    """Gathers the LoRA weights from every shard and writes a PEFT adapter (collective: every rank calls it)."""
    sd = {}
    for n, p in model.named_parameters():
        if p.requires_grad:
            sd[n] = (p.full_tensor() if hasattr(p, "full_tensor") else p.detach()).cpu()
    if rank == 0:
        model.save_pretrained(path + ".tmp", state_dict=sd)
        os.rename(path + ".tmp", path)
    if world > 1: dist.barrier()

params = [p for p in model.parameters() if p.requires_grad]
opt = torch.optim.AdamW(params, lr=a.lr, weight_decay=0.0, betas=(0.9, 0.99))
total = math.ceil(len(train) * a.epochs / a.accum)
warm = max(1, total // 20)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1, s / total))))
log = None if rank else open(os.path.join(os.path.dirname(os.path.abspath(a.out)), "train.log"), "a")
def emit(**kw):
    if rank: return
    line = json.dumps({"t": round(time.time() - t0), **kw}); print(line, flush=True); log.write(line + "\n"); log.flush()

t0 = time.time()
emit(event="start", steps=total, heldout_loss=evaluate() if not os.environ.get("NOEVAL") else 0)
model.train()
order, step, seen, run = [], 0, 0, 0.0
rng = random.Random(0)
while step < total:
    if not order: order = list(range(len(train))); rng.shuffle(order)
    i = order.pop()
    seen += 1
    if (seen - 1) % world == rank:  # every rank walks the same order and takes its share of each batch
        x, k = train[i]
        model.set_requires_gradient_sync(seen % a.accum >= a.accum - world + 1 or seen % a.accum == 0)
        loss = loss_of(x, k)
        (loss * world / a.accum).backward()
        run += loss.item()
    if seen % a.accum == 0:
        if world > 1:
            r = torch.tensor(run, device=dev); dist.all_reduce(r); run = r.item()
        torch.nn.utils.clip_grad_norm_(params, 1.0)
        opt.step(); sched.step(); opt.zero_grad(set_to_none=True); step += 1; run_report = run; run = 0.0
        emit(event="step", step=step, of=total, loss=round(run_report / a.accum, 4), lr=sched.get_last_lr()[0],
             mem_gb=round(torch.cuda.max_memory_allocated() / 2**30, 1))
        if not os.environ.get("NOEVAL") and (step % a.eval_every == 0 or step == total):
            emit(event="eval", step=step, heldout_loss=evaluate())
            save(os.path.join(os.path.dirname(os.path.abspath(a.out)), f"ckpt-{step}"))
save(os.path.abspath(a.out))
emit(event="done")
if world > 1: dist.destroy_process_group()
