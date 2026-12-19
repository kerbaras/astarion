"""Times a local Narrator served by Ollama on recorded Narrator requests.

Usage: python bench.py <narrations.jsonl> --model <ollama model> [--url http://127.0.0.1:11434] [--limit n]

Each request is the stored system prompt and user turns of a record; the reply must parse as narration JSON with
`segments` (a lite model's `<think>` plan is dropped first). Prints p50/p90 latency, decode speed and the JSON rate.
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.request
from pathlib import Path


def ask(url: str, model: str, messages: list) -> tuple[float, dict]:
    body = json.dumps(
        {"model": model, "messages": messages, "stream": False, "keep_alive": "5m"}
    ).encode()
    request = urllib.request.Request(
        f"{url}/api/chat", body, {"content-type": "application/json"}
    )
    start = time.perf_counter()
    with urllib.request.urlopen(request, timeout=600) as response:
        reply = json.load(response)
    return time.perf_counter() - start, reply


def narration(content: str) -> dict | None:
    content = content.split("</think>")[-1].strip()
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError:
        return None
    ok = isinstance(parsed, dict) and isinstance(parsed.get("segments"), list)
    return parsed if ok else None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("records", type=Path)
    parser.add_argument("--model", required=True)
    parser.add_argument("--url", default="http://127.0.0.1:11434")
    parser.add_argument("--limit", type=int, default=20)
    args = parser.parse_args()

    records = [json.loads(line) for line in args.records.open()][: args.limit]
    seconds, speeds, valid = [], [], 0
    ask(args.url, args.model, [{"role": "user", "content": "hola"}])
    for record in records:
        system = (args.records.parent / record["system"]).read_text()
        messages = [{"role": "system", "content": system}] + [
            {"role": "user", "content": m["text"]}
            for m in record["messages"]
            if m["role"] == "user"
        ]
        took, reply = ask(args.url, args.model, messages)
        seconds.append(took)
        speeds.append(reply["eval_count"] / reply["eval_duration"] * 1e9)
        valid += narration(reply["message"]["content"]) is not None
    seconds.sort()
    speeds.sort()
    print(
        json.dumps(
            {
                "model": args.model,
                "requests": len(records),
                "json ok": valid,
                "p50 s": round(seconds[len(seconds) // 2], 2),
                "p90 s": round(seconds[int(len(seconds) * 0.9)], 2),
                "decode tok/s": round(speeds[len(speeds) // 2], 1),
            }
        )
    )


if __name__ == "__main__":
    main()
