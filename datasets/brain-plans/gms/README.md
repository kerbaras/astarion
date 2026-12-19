# Brain plans from other GMs' tables

`cases-<cohort>.jsonl` holds Astarion Brain training cases rebuilt from decision moments at tables run by GMs other than
Matt Mercer, so the Brain learns more than one GM's way of ruling: when to let an action happen, when to call a check and
which one, when to ask a player to clarify, and how to group several players' declarations.

| cohort | GM |
|---|---|
| `brennan` | Brennan Lee Mulligan (Exandria Unlimited: Calamity, Campaign 4) |
| `aabria` | Aabria Iyengar (Exandria Unlimited, Candela Obscura, one-shots) |
| `sam` | Sam Riegel (one-shots, Wildemount Wildlings) |
| `liam` | Liam O'Brien (one-shots, Candela Obscura) |
| `guests` | other guest GMs, named per case in `source.gm` |

`moments.py` builds the moments: it reads every [Critical Role Wiki](https://criticalrole.fandom.com/) transcript through
the wiki's API, names each episode's GM as the speaker who most often calls for rolls (ties go to the most frequent speaker), skips Matt Mercer's tables, and keeps GM setup ->
player declarations -> GM ruling exchanges where a player acts and the GM resolves it.

```sh
python3 datasets/brain-plans/gms/moments.py --out out/gm-moments
```

Each case is rebuilt on a public or synthetic d20 kit (`../kits/`, `canon-demo`), player lines rewritten in Rioplatense
Spanish, and `plan` is the `submit_turn_plan` call making the GM's kind of decision with Astarion's tools. Every case is
accepted by the planner validator, executed by the engine, and kept by the blind judge (every score 4 or higher). Plans were
written by Devin sessions, not by an OpenAI model or the current Brain. `source` keeps the episode, transcript turns,
category, GM, license and transcript URL.

Rebuild the training records:

```sh
pnpm build && node sim/dist/src/plan-dataset.js export datasets/brain-plans/gms/cases-brennan.jsonl out/gms-brennan
```

## License

The Critical Role Wiki's text, transcripts included, is released under
[CC BY-SA 3.0](https://www.fandom.com/licensing). These cases are an adaptation of that material and are shared under the
same license. Critical Role is not affiliated with this project.
