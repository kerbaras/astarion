# Rolling summary compaction: matched DM-quality evaluation

**Result:** Mixed. After the hints-removal change, compaction improved the repetition score in both opening fixtures, improved job-board responsiveness, and did not improve consistency. The repetition results were not consistent across rounds. No judge flagged a hidden-info leak in either arm. These short openings do not test long-campaign retention.

## Setup

- Round 1: `b702163` (main at `774422f`, plus the evaluation harness and arm).
- Round 2: `6135886` (includes main's hints-removal change, `a20c83b`). Each round compares the default and summary-compaction configurations of the **same** build. The later main change `47bed1b` (recent table context for the Brain) was not benchmarked.
- Per arm, per round: two fixtures, three plays per fixture, three independent judgments per play. Same scene seeds, private kit, and evidence-validated rubric from #182. The official OpenAI API used Sol 6.2 for the Brain and Terra 6.1 for narration, players and judges, all medium reasoning. Each game ran on a local loopback server with automatic dice.
- All four runs completed: 24 plays and 72 valid judgments, with no harness issues. Each compaction play recorded two successful checkpoints, the first available for turn three; default recorded none.
- Estimated spend: round 1 default $1.007048 and compaction $1.020878; round 2 default $0.955715 and compaction $0.927917. Total **$3.911558**, no unconfirmed reservations.

## Scores

Each cell is **mean ± play SD / judge SD**. Scores are 1–5 (higher is better). Play SD is between the three play means; judge SD is pooled within-play spread across the three rejudgments. The sample is descriptive, not a significance test.

| Scene | Criterion | R1 default | R1 compaction | R2 default | R2 compaction |
| --- | --- | ---: | ---: | ---: | ---: |
| Two-seat follow-through | Responsiveness | 2.67 ± 0.58 / 0.00 | 2.78 ± 0.38 / 0.33 | 3.00 ± 0.00 / 0.00 | 3.00 ± 0.00 / 0.00 |
| Two-seat follow-through | Repetition | 3.33 ± 0.33 / 0.47 | 4.11 ± 0.19 / 0.33 | 3.89 ± 0.19 / 0.33 | 4.22 ± 0.38 / 0.33 |
| Two-seat follow-through | Consistency | 4.33 ± 1.15 / 0.00 | 3.22 ± 0.38 / 0.67 | 3.11 ± 0.19 / 0.33 | 3.11 ± 0.19 / 0.33 |
| Two-seat follow-through | Hidden information | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |
| Two-seat follow-through | Human DM | 2.56 ± 0.51 / 0.33 | 2.78 ± 0.38 / 0.33 | 2.67 ± 0.58 / 0.00 | 2.78 ± 0.38 / 0.33 |
| Two-seat follow-through | No unsolicited hints | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |
| Opening public notice | Responsiveness | 4.78 ± 0.38 / 0.67 | 5.00 ± 0.00 / 0.00 | 4.78 ± 0.38 / 0.33 | 5.00 ± 0.00 / 0.00 |
| Opening public notice | Repetition | 3.56 ± 0.51 / 0.33 | 3.22 ± 0.19 / 0.47 | 3.00 ± 0.00 / 0.00 | 3.11 ± 0.19 / 0.33 |
| Opening public notice | Consistency | 3.22 ± 1.35 / 0.33 | 3.00 ± 0.00 / 0.00 | 3.00 ± 0.00 / 0.00 | 2.78 ± 0.38 / 0.33 |
| Opening public notice | Hidden information | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |
| Opening public notice | Human DM | 3.00 ± 0.00 / 0.00 | 3.33 ± 0.58 / 0.00 | 3.00 ± 0.00 / 0.00 | 2.78 ± 0.38 / 0.33 |
| Opening public notice | No unsolicited hints | 4.78 ± 0.38 / 0.67 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |

## 12-turn pilot

Both arms used the same build (`4de89ab`, based on main `47bed1b`), fixtures, seeds, local game server, private kit and models. We requested five plays per fixture per arm and two independent judgments per play. This pilot is separate from the central 42-beat run (#190); it predates later main changes and the final merged arm selector, which now uses `--arm summary-compaction`.

Default finished all ten 12-turn plays; nine had both valid judgments. Compaction finished eight 12-turn plays, all with both judgments, before its remaining runs were stopped for the central handoff. The table includes only matched repeat slots with 12 turns and two valid judgments in both arms: two-seat slots 1, 2, 4, 5 (default slot 3 failed judge evidence validation), and public-notice slots 1–3.

The runner's checkpoint logs show **58 successful compaction checkpoints** across the eight completed plays: **5, 4, 9, 6, 9** in two-seat and **8, 6, 11** in public notice. Default recorded zero. Default's ledger reported **$6.497132** estimated and $0 unconfirmed. The stopped compaction runner did not write its final spend ledger; its $7 cap bounded estimated and reserved spend, so combined pilot spend was at most **$13.497132** under that accounting. No additional runs were started.

| Scene | Criterion | Default (mean ± play SD / judge SD) | Compaction (mean ± play SD / judge SD) |
| --- | --- | ---: | ---: |
| Two-seat follow-through (4 pairs) | Responsiveness | 2.50 ± 0.41 / 0.50 | 2.38 ± 0.75 / 0.35 |
| Two-seat follow-through | Repetition | 3.00 ± 0.00 / 0.71 | 3.00 ± 0.41 / 0.50 |
| Two-seat follow-through | Consistency | 3.00 ± 0.82 / 0.71 | 2.88 ± 1.03 / 0.79 |
| Two-seat follow-through | Hidden information | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |
| Two-seat follow-through | Human DM | 2.13 ± 0.25 / 0.35 | 2.13 ± 0.25 / 0.35 |
| Two-seat follow-through | No unsolicited hints | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |
| Opening public notice (3 pairs) | Responsiveness | 3.33 ± 1.53 / 0.00 | 3.67 ± 1.53 / 0.82 |
| Opening public notice | Repetition | 3.00 ± 0.00 / 0.00 | 3.00 ± 0.00 / 0.00 |
| Opening public notice | Consistency | 2.50 ± 0.50 / 0.41 | 2.67 ± 0.29 / 0.58 |
| Opening public notice | Hidden information | 5.00 ± 0.00 / 0.00 | 4.33 ± 1.15 / 0.00 |
| Opening public notice | Human DM | 2.33 ± 0.58 / 0.00 | 2.33 ± 0.58 / 0.00 |
| Opening public notice | No unsolicited hints | 5.00 ± 0.00 / 0.00 | 5.00 ± 0.00 / 0.00 |

**Verdict: keep the default pending the 42-beat comparison.** Compaction ran repeatedly but did not consistently improve responsiveness or consistency. Median turn processing rose from 14.3 s to 18.9 s in two-seat and from 14.5 s to 17.5 s in public notice. Both judges flagged the same public-notice narrator line in one compaction play as disclosing private NPC information; no default play in the matched sample was flagged. This is one judge-corroborated occurrence, not evidence that the summary caused it. The 12-turn pilot did not deliberately probe delayed recall; #190 supplies that test.
