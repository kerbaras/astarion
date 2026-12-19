# GM table: a human-style GM run for Brain plan data

A Devin session runs the table the way a human game master would; the harness only seats the players, rolls dice and keeps the transcript. A later session derives the Brain's turn plans from that transcript, and the validator replays them through the real hosted game.

## Run a table

```sh
pnpm build
pnpm sim:gm start ~/table --long-horizon                      # public long-horizon fixture, 42 scripted turns, no model spend
pnpm sim:gm start ~/table --kit "$PWD/campaigns/lantern-watch/kit.json" --topology mill --personas cautious,social --turns 12 --cap-usd 0.5
pnpm sim:gm roll ~/table --actor sora --check "PER (percibir)" --bonus=3 --dc 12 --why "busca la libreta"
pnpm sim:gm narrate ~/table --file beat.json                  # {"narration": "...", "notes": "...", "end"?: true}
```

Kit tables seat model-played personas (`gpt-6.1-terra` medium); `--cap-usd` caps their spend per table. Icespire is refused.

## What a table leaves

- `game.json`: source tag (`devin-human-gm`), scenario, kit id and sha256, topology, seed, seats (id, job, persona, and the character sheet the kit's ruleset seats), session breaks, player spend.
- `module.json`: the kit the GM ran.
- `transcript.jsonl`, one line per event:
  - `player`: `{turn, seat, speaker, text}`, the line the Brain would receive as an input.
  - `roll`: `{turn, seat, check, d20, bonus, total, dc, success, why}`.
  - `gm`: `{turn, narration, notes}`. `notes` is the GM's private bookkeeping in kit ids: rulings, NPC answers, clues, feature and scene changes, travel, items, promises and owed replies.
  - `table`: a session break.

## Derive and validate plans

For each turn with player lines, write the `submit_turn_plan` arguments (`turnPlanDraftSchema` in `packages/dm-agent/src/turn-plan.ts`) the Brain should have produced, naming heroes by seat id (`kael`, `sora`, ...) and NPCs, features, routes and checks by kit id:

```jsonl
{"turn":1,"plan":{"intents":[{"id":"k1","actor":"kael","kind":"talk","npcId":"ines","span":"Le pregunto a Inés cuál es la señal del relevo."}]}}
```

```sh
pnpm sim:gm-validate ~/table --plans plans.jsonl --label tide-gm-1
```

The validator replays the transcript's player lines through the hosted game with each derived plan standing in for the Brain (no model calls). A plan is accepted when the planner takes it without falling back or holding the turn; `validate-report.json` lists each turn's intent results and the validator's feedback on rejected drafts. Plans are replayed in order, so a rejected turn leaves later turns on a different canon.

The replayed game is kept as `save.sqlite` and the accepted plans as `drafts.jsonl`, so the shared Brain-data tools turn them into `astarion.brain-sample.v1` samples with the exact Brain request of each beat:

```sh
pnpm sim:brain prompts --save ~/table/save.sqlite --label tide-gm-1 --out prompts.jsonl
pnpm sim:brain check --save ~/table/save.sqlite --label tide-gm-1 --drafts ~/table/drafts.jsonl --source devin-human-gm --out samples.jsonl
pnpm sim:brain judge --prompts prompts.jsonl --samples samples.jsonl --cap-usd 2 --out judged.jsonl
```
