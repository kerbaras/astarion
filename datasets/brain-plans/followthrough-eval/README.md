# Brain follow-through test (promises and owed answers)

`cases/` holds 76 plan-dataset cases on the two unseen synthetic kits (`caravana-salina`, `observatorio-eclipse`). Both kits are kept out of Brain training. Each case opens on a turn where something the table is owed comes due:

- **Promises (40):** an NPC promised an item or an action earlier. The plan must settle it with `handoff` or a feature `interact`.
- **Owed answers (36):** a question an NPC left pending. The plan must answer it through `replyAnswers`.

Each case also carries a second request or remark, so the Brain has to settle the open item while it handles the rest of the turn. The reference plans validate 76 of 76 and settle 80 of 80 items.

```sh
pnpm build && node sim/dist/src/plan-dataset.js export datasets/brain-plans/followthrough-eval/cases work/export
# one {id, source, messages:[{content: system}, {content: request}]} line per case, from work/export/plans.jsonl, as work/ftcases.jsonl
TOOLS=work/export/tools-<hash>.json node datasets/brain-plans/followthrough-eval/gen-plans.mjs work/ftcases.jsonl work/<arm>.jsonl local http://127.0.0.1:8000/v1 astarion-brain
cd work && python3 ../datasets/brain-plans/followthrough-eval/ft_score.py gold <arm>
```

`ft_score.py` runs each generated plan back through the plan-dataset validator with `SHOW_OUTCOME=1`. It counts a plan as accepted only if the engine applies every one of its intents, because the case-level verdict can pass a plan that has a rejected intent. It then counts the due items each such plan settles; a plan the validator rejects settles nothing. See `../train-80b/README.md` for scores.
