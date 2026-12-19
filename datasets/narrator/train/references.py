"""Writes the CRD3 style reference for each Narrator case: the transcript turns of its moment.

Usage: python references.py <cases.jsonl>... --crd3 <CRD3 "cleaned data" dir> --out <refs.jsonl>
"""

import argparse
import json
from functools import cache
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("cases", nargs="+", type=Path)
    parser.add_argument("--crd3", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    @cache
    def turns(episode: str) -> list[dict]:
        return json.loads((args.crd3 / f"{episode}.json").read_text())["TURNS"]

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w") as out:
        for path in args.cases:
            for line in path.read_text().splitlines():
                case = json.loads(line)
                source = case["source"]
                first, last = source["turns"]
                rows = turns(source["episode"])[max(0, first - 1) : last + 5]
                text = "\n".join(
                    f"{'/'.join(t['NAMES'])}: {' '.join(t['UTTERANCES']).strip()}"
                    for t in rows
                )
                reference = {"id": case["id"], "reference": text[:2400]}
                out.write(json.dumps(reference, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
