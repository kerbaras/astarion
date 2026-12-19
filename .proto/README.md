# .proto

One schema for the Brain's turn plan and the Storyteller's cue sheet, shared by the TypeScript game and the Python training code.

- `astarion/v1/turn_plan.proto`: `TurnPlanDraft` (what the Brain submits through `submit_turn_plan`, the training target) and `TurnPlan` (a draft the engine accepted).
- `astarion/v1/cue_sheet.proto`: `CueSheet` and `GatedCue`.

Regenerate after editing: `pnpm proto` (buf lint, then buf generate). It writes TypeScript (protobuf-es) to `packages/brain/src/gen` and Python to `.proto/gen/python`. Commit both. CI fails when they are stale.

The JSON form of every message is the plan JSON the game already reads and writes, so dataset rows load directly:

```python
from google.protobuf import json_format
from astarion.v1 import turn_plan_pb2  # with .proto/gen/python on sys.path
draft = json_format.ParseDict(row["plan"], turn_plan_pb2.TurnPlanDraft())
```

Conventions:
- Zod in `packages/brain` stays the runtime validator. `packages/brain/test/turn-plan-proto.test.ts` fails when a Zod field is missing here or has another type or presence.
- Enumerations are `string` fields that list their values in a comment, so the JSON keeps today's values (`"move_local"`, not `"KIND_MOVE_LOCAL"`).
- A Zod union of objects is one message with every variant's fields.
- Optional fields are proto3 `optional`. Required fields whose zero value is valid are `optional` too (`sequence`, `input`), so the 0 survives.
- proto3 cannot tell an empty list from a missing one, so a round trip drops empty lists (`"involves": []` comes back absent).

`python3 .proto/check_python.py` round-trips the fixture plans through the Python classes (`pip install protobuf`).
