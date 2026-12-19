"""Checks that the generated Python classes read and write the Brain's plan JSON unchanged.

Run from the repo root: python3 .proto/check_python.py (needs `pip install protobuf`).
"""

import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "gen" / "python"))

from google.protobuf import json_format  # noqa: E402

from astarion.v1 import cue_sheet_pb2, turn_plan_pb2  # noqa: E402


def without_empty_lists(value):
    """proto3 cannot tell an empty list from a missing one, so a round trip drops empty lists."""
    if isinstance(value, list):
        return [without_empty_lists(item) for item in value]
    if isinstance(value, dict):
        return {
            key: without_empty_lists(item)
            for key, item in value.items()
            if not (isinstance(item, list) and not item)
        }
    return value


def round_trip(message_class, value):
    message = json_format.ParseDict(value, message_class())
    return json_format.MessageToDict(message)


fixtures = root.parent / "packages" / "brain" / "test" / "fixtures" / "turn-plan-drafts.json"
drafts = json.loads(fixtures.read_text())
for index, draft in enumerate(drafts):
    assert round_trip(turn_plan_pb2.TurnPlanDraft, draft) == without_empty_lists(draft), f"draft {index}"

cue_sheet = {"freeCues": ["Huele a sal"], "gatedCues": [{"id": "dique", "trigger": "Revisar la reja", "requiredCheck": "investigar", "secret": "Hay un pestillo"}]}
assert round_trip(cue_sheet_pb2.CueSheet, cue_sheet) == cue_sheet

try:
    json_format.ParseDict({"intents": [], "mood": "tense"}, turn_plan_pb2.TurnPlanDraft())
except json_format.ParseError:
    pass
else:
    raise AssertionError("an unknown key must fail to parse")

print(f"{len(drafts)} Brain plans and a cue sheet round-trip through the Python classes")
