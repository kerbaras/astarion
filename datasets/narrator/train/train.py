"""LoRA SFT for the Astarion Narrator, with loss only on the assistant turn.

Usage: python train.py --model <hf dir> --data <sft.jsonl> --out <adapter dir> [--thinking]
"""

import argparse
import json
import math
import time

import torch
from peft import LoraConfig, get_peft_model
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    get_cosine_schedule_with_warmup,
)

TARGETS = [
    *("q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"),
    # Qwen3.5 linear-attention (Gated DeltaNet) projections
    *("in_proj_qkvz", "in_proj_ba", "in_proj_qkv", "in_proj_z", "out_proj"),
]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--data", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--thinking", action="store_true")
    parser.add_argument("--epochs", type=float, default=3)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--rank", type=int, default=32)
    parser.add_argument("--batch", type=int, default=8)
    args = parser.parse_args()

    tok = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForCausalLM.from_pretrained(
        args.model, dtype=torch.bfloat16, device_map="cuda", attn_implementation="sdpa"
    )
    model.gradient_checkpointing_enable(
        gradient_checkpointing_kwargs={"use_reentrant": False}
    )
    model.enable_input_require_grads()
    lora = LoraConfig(
        r=args.rank,
        lora_alpha=args.rank * 2,
        lora_dropout=0.05,
        task_type="CAUSAL_LM",
        target_modules=TARGETS,
    )
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    def encode(row: dict) -> tuple[list[int], list[int]]:
        messages = row["messages"]
        prompt = tok.apply_chat_template(
            messages[:-1],
            tools=row.get("tools") or None,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=args.thinking,
        )
        answer = messages[-1]["content"]
        # The thinking template already opens <think>; the answer continues it.
        if args.thinking and prompt.rstrip().endswith("<think>"):
            answer = answer.removeprefix("<think>").lstrip("\n")
        prompt_ids = tok(prompt, add_special_tokens=False)["input_ids"]
        answer_ids = tok(answer + tok.eos_token, add_special_tokens=False)["input_ids"]
        return prompt_ids + answer_ids, [-100] * len(prompt_ids) + answer_ids

    with open(args.data) as handle:
        data = [encode(json.loads(line)) for line in handle]
    print("examples", len(data), "max tokens", max(len(ids) for ids, _ in data))

    params = [p for p in model.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(params, lr=args.lr, weight_decay=0.0)
    steps = math.ceil(len(data) / args.batch * args.epochs)
    sched = get_cosine_schedule_with_warmup(opt, max(1, steps // 20), steps)
    model.train()
    order = torch.Generator().manual_seed(7)
    step, seen, start = 0, 0, time.time()
    while step < steps:
        for index in torch.randperm(len(data), generator=order).tolist():
            ids, labels = data[index]
            loss = model(
                input_ids=torch.tensor([ids], device="cuda"),
                labels=torch.tensor([labels], device="cuda"),
            ).loss
            (loss / args.batch).backward()
            seen += 1
            if seen % args.batch:
                continue
            torch.nn.utils.clip_grad_norm_(params, 1.0)
            opt.step()
            sched.step()
            opt.zero_grad()
            step += 1
            if step % 5 == 0:
                elapsed = time.time() - start
                print(f"step {step}/{steps} loss {loss.item():.4f} {elapsed:.0f}s")
            if step >= steps:
                break
    model.save_pretrained(args.out)
    tok.save_pretrained(args.out)
    print("saved", args.out, f"{time.time() - start:.0f}s")


if __name__ == "__main__":
    main()
