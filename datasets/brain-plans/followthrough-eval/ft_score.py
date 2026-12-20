# Follow-through score for one arm: does the plan pass the real validator/engine, and does it settle
# every open item the reference plan settles (due promise -> handoff/interact, owed answer -> replyAnswers)?
# Run in a work dir holding export/ (plan-dataset export of cases/) and each arm's <arm>.jsonl from gen-plans.mjs.
# usage: ft_score.py <arm> [<arm> ...]   ("gold" scores the reference plans)
import json, subprocess, sys, collections, os
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]
cases = {c["id"]: c for f in sorted((Path(__file__).parent / "cases").glob("*.jsonl")) for c in map(json.loads, open(f))}
ref = {json.loads(l)["id"]: json.loads(l) for l in open("export/plans.jsonl")}

# applied: intent id -> engine status for a plan the validator ran; None scores a reference plan as written.
def settles(plan, item, applied=None):
    sw = item["settleWith"]
    if sw["kind"] == "replyAnswers":
        return any(a.get("id") == item["id"] for a in plan.get("replyAnswers") or [])
    for i in plan.get("intents") or []:
        if applied is not None and applied.get(i.get("id")) != "applied": continue
        if sw["kind"] == "handoff" and i.get("kind") == "handoff" and i.get("clueId") == sw["clueId"] and i.get("targetId") in item["owedTo"]:
            return True
        if sw["kind"] == "interact" and i.get("kind") == "interact" and i.get("featureId") == sw["featureId"] and i.get("transitionId") == sw["transitionId"]:
            return True
    return False

def required(cid):
    items = json.loads(ref[cid]["messages"][0]["text"])["openItems"]
    return [it for it in items if settles(ref[cid]["plan"]["arguments"], it)]

for arm in sys.argv[1:]:
    plans = ({cid: r["plan"]["arguments"] for cid, r in ref.items()} if arm == "gold" else
             {r["id"]: (r["plan"] or {}).get("arguments") for r in map(json.loads, open(f"{arm}.jsonl"))})
    with open(f"cases-{arm}.jsonl", "w") as f:
        for cid, p in plans.items():
            if isinstance(p, dict): f.write(json.dumps({**cases[cid], "plan": p}, ensure_ascii=False) + "\n")
    out = subprocess.run(["env", "SHOW_OUTCOME=1", "node", f"{ROOT}/sim/dist/src/plan-dataset.js", "validate", os.path.abspath(f"cases-{arm}.jsonl")],
                         cwd=ROOT, capture_output=True, text=True).stdout
    # "accepted" only means the plan parsed and ran; an intent inside it can still be rejected by the engine.
    verdict, status, lines = {}, {}, out.splitlines()
    for n, line in enumerate(lines):
        parts = line.split("\t")
        if len(parts) >= 2 and parts[1] in cases:
            verdict[parts[1]] = ("accepted" if parts[0] == "accepted" else (parts[2] if len(parts) > 2 else "rejected"))
            if parts[0] == "accepted":
                intents = json.loads(lines[n + 1])
                status[parts[1]] = {i["id"]: i["status"] for i in intents}
                bad = [f"{i['kind']} {i['status']}: {i.get('summary', '')[:60]}" for i in intents if i["status"] == "rejected"]
                if bad: verdict[parts[1]] = "intent " + bad[0]
    tot = collections.Counter(); fam = collections.defaultdict(collections.Counter); rej = collections.Counter()
    rows = []
    for cid in cases:
        p = plans.get(cid)
        req = required(cid)
        # Only a plan the validator ran settles anything: a rejected plan's answers never reach the table.
        ok_items = sum(settles(p, it, status[cid]) for it in req) if cid in status else 0
        valid = verdict.get(cid) == "accepted"
        family = cid.split("-")[-2]
        for c in (tot, fam[family]):
            c["cases"] += 1; c["plan"] += isinstance(p, dict); c["valid"] += valid
            c["items"] += len(req); c["settled"] += ok_items
            c["followed"] += (ok_items == len(req)); c["followed_valid"] += (ok_items == len(req) and valid)
        if isinstance(p, dict) and not valid: rej[verdict.get(cid, "missing")[:90]] += 1
        rows.append({"id": cid, "valid": valid, "required": len(req), "settled": ok_items, "verdict": verdict.get(cid)})
    with open(f"ftscore-{arm}.jsonl", "w") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    show = lambda c: f"plans {c['plan']}/{c['cases']} valid {c['valid']} settled {c['settled']}/{c['items']} all-followed {c['followed']} followed+valid {c['followed_valid']}"
    print(f"{arm:8} ALL     {show(tot)}")
    for k in sorted(fam): print(f"{arm:8} {k:7} {show(fam[k])}")
    for k, v in rej.most_common(6): print(f"   rejected x{v}: {k}")
