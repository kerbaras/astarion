# Renders the final 24k Brain-plan set for one-epoch LoRA training of Qwen3-Next-80B-A3B-Instruct (train24k.pt, pre-tokenized).
# Keeps out every plan the tuned 30B was scored on, so both models take the same tests:
#  - unseen kits: every plan of HOLD_KITS
#  - unseen games: every plan of the whole games behind unseen-game.jsonl
#  - the 40 held-out plans (by id and text) and the FIREBALL files behind unseen.jsonl
# usage: python build_data24k.py <plans.jsonl.gz> <assets dir> <split dir> <tokenizer dir> <fireball plans.jsonl.gz>
import collections, gzip, json, multiprocessing, os, statistics, sys, torch
from transformers import AutoTokenizer
PLANS, D, S, TOK, FB = sys.argv[1:6]
HOLD_KITS = {"hontanar", "pozo-amargo"}
tok = AutoTokenizer.from_pretrained(TOK)
cache = {}
def asset(name, load):
    if name not in cache: cache[name] = load(open(f"{D}/{name}"))
    return cache[name]
def render(r):
    tools = [{"type": "function", "function": t} for t in asset(r["tools"], json.load)]
    msgs = [{"role": "system", "content": asset(r["system"], lambda f: f.read())}, {"role": "user", "content": r["messages"][0]["text"]}]
    prompt = tok.apply_chat_template(msgs, tools=tools, tokenize=False, add_generation_prompt=True)
    call = {"name": r["plan"]["name"], "arguments": r["plan"]["arguments"]}
    full = tok.apply_chat_template(msgs + [{"role": "assistant", "content": "", "tool_calls": [{"type": "function", "function": call}]}],
                                   tools=tools, tokenize=False)
    assert full.startswith(prompt), "template prefix mismatch"
    return prompt, full[len(prompt):].rstrip("\n")
def token_ids(r):
    prompt, completion = render(r)
    p, c = tok(prompt, add_special_tokens=False)["input_ids"], tok(completion, add_special_tokens=False)["input_ids"]
    return p + c, len(c)
# Workers return plain lists: tensors sent back through a Pool hold one shared-memory file descriptor each.
def to_tensor(ids, k):
    return torch.tensor(ids, dtype=torch.int32), k
def main():
    rows = [json.loads(l) for l in gzip.open(PLANS)]
    by_id = {r["id"]: r for r in rows}
    split = {n: [json.loads(l) for l in open(f"{S}/{n}.jsonl")] for n in ["heldout", "unseen-kit", "unseen-game", "unseen"]}
    def game(r):
        p = r["provenance"]
        g = p.get("file") or p.get("episode") or p.get("session") or p.get("table") or p.get("game") or p.get("label")
        return (r["source"], g) if g else None
    held_games = {game(by_id[h["id"]]) for h in split["unseen-game"] if h["id"] in by_id} - {None}
    eval_ids = {h["id"] for n in ["heldout", "unseen-kit", "unseen-game"] for h in split[n]}
    eval_text = {h["messages"][1]["content"] for n in ["heldout", "unseen-kit", "unseen-game"] for h in split[n]}
    unseen_ids = {u["id"] for u in split["unseen"]}
    fb_unseen = {json.loads(l)["origin"]["file"] for l in gzip.open(FB) if json.loads(l)["id"] in unseen_ids}
    train_rows, held_loss, dropped, kept = [], [], collections.Counter(), collections.Counter()
    for r in rows:
        if r["kit"] in HOLD_KITS: dropped["unseen_kit"] += 1; continue
        if game(r) in held_games:
            dropped["unseen_game"] += 1
            if r["id"] in eval_ids: held_loss.append(to_tensor(*token_ids(r)))
            continue
        if r["id"] in eval_ids or r["messages"][0]["text"] in eval_text: dropped["eval_plan"] += 1; continue
        if r["provenance"].get("file") in fb_unseen: dropped["unseen_fireball"] += 1; continue
        train_rows.append(r); kept[r["source"]] += 1
    with multiprocessing.Pool(int(os.environ.get("PROCS", os.cpu_count()))) as pool:
        train = [to_tensor(*x) for x in pool.imap(token_ids, train_rows, chunksize=64)]
    torch.manual_seed(0)
    train = [train[i] for i in torch.randperm(len(train)).tolist()]
    torch.save(train, "train24k.pt")
    torch.save(held_loss, "heldloss.pt")
    L = [len(x) for x, _ in train]; C = [k for _, k in train]
    print(json.dumps({"train": len(train), "heldout_loss_rows": len(held_loss), "held_games": len(held_games), "dropped": dropped,
                      "tokens": sum(L), "seq_median": statistics.median(L), "seq_max": max(L), "completion_median": statistics.median(C),
                      "completion_max": max(C), "train_sources": kept}))

if __name__ == "__main__":
    main()
