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

Keep the default. The next comparison should revisit a public fact or commitment several scenes later, after multiple compactions, and measure whether it is recovered accurately as well as the latency and prompt-token cost.
