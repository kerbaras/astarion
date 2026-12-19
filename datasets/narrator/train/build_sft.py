"""Turns judged Narrator records into chat SFT files for the two arms.

fast: system + the Narrator request (tool rounds included, tools in the template); the assistant answers with the narration JSON.
lite: the same, with a short plan inside <think> before the JSON.

Usage: python build_sft.py <narrations.jsonl>... --out <dir> [--eval-size n]
"""

import argparse
import json
import random
from pathlib import Path


def plan(record: dict) -> str:
    """The short plan the lite arm writes before answering, derived from its draft."""
    draft = json.loads(record["output"])
    beats = json.loads(record["messages"][0]["text"]).get("beats", [])
    lines = []
    for beat, segment in zip(beats, draft.get("segments", [])):
        if segment.get("kind") == "reply":
            speaker = beat.get("speaker", "PNJ")
            lines.append(f"- {speaker} contesta: lead con su gesto, cita sellada.")
        else:
            numbers = ", ".join(str(n) for n in beat.get("numbers", []))
            kind = beat.get("kind", "narration")
            lines.append(
                f"- {kind}: {numbers or 'sin cifras'}; imagen concreta del lugar "
                "o del cuerpo."
            )
    if draft.get("ambience"):
        lines.append(f"- ambience: motivo {draft['ambience']['motifId']}.")
    if draft.get("invitation"):
        lines.append("- cierro devolviendo la escena con la pregunta de la invitación.")
    return "Plan:\n" + "\n".join(lines)


def turn(message: dict) -> dict:
    """One stored Narrator message in the chat template's shape, tool rounds included."""
    if message["role"] == "assistant":
        calls = [
            {
                "type": "function",
                "function": {"name": c["name"], "arguments": c["args"]},
            }
            for c in message.get("calls", [])
        ]
        return {
            "role": "assistant",
            "content": message.get("text", ""),
            **({"tool_calls": calls} if calls else {}),
        }
    if message["role"] == "tool":
        return {
            "role": "tool",
            "content": json.dumps(message["result"], ensure_ascii=False),
        }
    return {"role": "user", "content": message["text"]}


def chat(record: dict, answer: str) -> dict:
    return {
        "id": record["id"],
        "tools": [{"type": "function", "function": tool} for tool in record["tools"]],
        "messages": [
            {"role": "system", "content": record["system"]},
            *(turn(m) for m in record["messages"]),
            {"role": "assistant", "content": answer},
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("records", nargs="+", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--eval-size", type=int, default=0)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    rows, seen = [], set()
    for path in args.records:
        for line in path.read_text().splitlines():
            record = json.loads(line)
            if record["id"] in seen:
                continue
            seen.add(record["id"])
            record["system"] = (path.parent / record["system"]).read_text()
            record["tools"] = json.loads((path.parent / record["tools"]).read_text())
            rows.append(record)
    random.Random(7).shuffle(rows)
    splits = {"eval": rows[: args.eval_size], "train": rows[args.eval_size :]}
    for name, data in splits.items():
        for arm in ("fast", "lite"):
            with (args.out / f"{arm}-{name}.jsonl").open("w") as handle:
                for record in data:
                    answer = record["output"]
                    if arm == "lite":
                        answer = f"<think>\n{plan(record)}\n</think>\n{answer}"
                    row = chat(record, answer)
                    handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(json.dumps({"records": len(rows), **{k: len(v) for k, v in splits.items()}}))


if __name__ == "__main__":
    main()
