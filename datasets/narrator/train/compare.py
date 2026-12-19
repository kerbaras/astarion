"""Compares Narrator arms run with `narrator-dataset generate` on the same held-out cases.

Usage: python compare.py <run dir>...
"""

import json
import statistics
import sys
from pathlib import Path

AXES = ("fidelity", "voice", "craft", "agency", "economy")


def summary(run: Path) -> dict:
    rows = [json.loads(line) for line in (run / "results.jsonl").open()]
    scored = [r["scores"] for r in rows if "scores" in r]
    latency = sorted(r["narratorMs"] for r in rows if "narratorMs" in r)
    dropped = {}
    for r in rows:
        if not r["kept"]:
            stage = r.get("problem", "").split(":")[0]
            dropped[stage] = dropped.get(stage, 0) + 1
    return {
        "run": run.name,
        "cases": len(rows),
        "kept": sum(r["kept"] for r in rows),
        **{f"drop {k}": v for k, v in sorted(dropped.items())},
        **{a: round(statistics.mean(s[a] for s in scored), 2) for a in AXES},
        "p50 ms": latency[len(latency) // 2] if latency else None,
        "p90 ms": latency[int(len(latency) * 0.9)] if latency else None,
    }


rows = [summary(Path(p)) for p in sys.argv[1:]]
keys = list(dict.fromkeys(k for r in rows for k in r))
print("| " + " | ".join(keys) + " |")
print("|" + "---|" * len(keys))
for r in rows:
    print("| " + " | ".join(str(r.get(k, 0)) for k in keys) + " |")
