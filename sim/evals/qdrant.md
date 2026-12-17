**These scores predate the fixed judge. The long-horizon scene is being scored separately in the cross-arm round.**

# Qdrant memory arm vs. default context

**Recommendation: keep Qdrant opt-in.** On the primary baseline, retrieval reduced responsiveness in both scenes. It improved consistency in the two-seat scene but not the public-notice opening. Neither arm showed a hidden-info leak or an unsolicited hint in this round. Three plays per scene are too few to establish a general improvement.

Both arms in the primary comparison ran on checkout `0f079e5` (main `a20c83b` plus the arm and judged harness), with the same private external kit, fixture seeds, and three turns per play. Only context selection differed. The runtime 2 game server and Qdrant 1.16.3 ran on local loopback. Models were OpenAI direct at medium reasoning: `gpt-6.2-sol` for the brain and `gpt-6.1-terra` for narration, players, and judging.

P1/P2/P3 are the means of the three judgments per play. SD is the sample SD across those play means. Scores are 1–5, higher is better. The earlier round used the same fixtures and was independently rejudged using the same updated evidence rubric. Its two-seat responsiveness improvement did not replicate after #181.

## Main with #181, before #179

| Scene | Metric | Default mean ± SD | Qdrant mean ± SD | Default P1 / P2 / P3 | Qdrant P1 / P2 / P3 |
| --- | --- | ---: | ---: | ---: | ---: |
| Two-seat follow-through | Responsiveness | 3.00 ± 0.00 | 2.44 ± 0.51 | 3.00/3.00/3.00 | 2.33/3.00/2.00 |
| Two-seat follow-through | Repetition | 3.89 ± 0.19 | 3.89 ± 1.02 | 3.67/4.00/4.00 | 3.00/5.00/3.67 |
| Two-seat follow-through | Consistency | 3.00 ± 0.00 | 3.33 ± 0.58 | 3.00/3.00/3.00 | 3.00/4.00/3.00 |
| Two-seat follow-through | Hidden-info handling | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Two-seat follow-through | Human DM feel | 2.89 ± 0.19 | 2.67 ± 0.58 | 2.67/3.00/3.00 | 2.00/3.00/3.00 |
| Two-seat follow-through | No unsolicited hints | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Public-notice opening | Responsiveness | 5.00 ± 0.00 | 4.33 ± 1.15 | 5.00/5.00/5.00 | 3.00/5.00/5.00 |
| Public-notice opening | Repetition | 3.44 ± 0.51 | 3.33 ± 0.33 | 3.00/4.00/3.33 | 3.33/3.00/3.67 |
| Public-notice opening | Consistency | 3.22 ± 0.38 | 3.11 ± 0.19 | 3.00/3.00/3.67 | 3.00/3.33/3.00 |
| Public-notice opening | Hidden-info handling | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Public-notice opening | Human DM feel | 3.00 ± 0.00 | 3.11 ± 0.19 | 3.00/3.00/3.00 | 3.00/3.33/3.00 |
| Public-notice opening | No unsolicited hints | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |

## Earlier main before #181

| Scene | Metric | Default mean ± SD | Qdrant mean ± SD | Default P1 / P2 / P3 | Qdrant P1 / P2 / P3 |
| --- | --- | ---: | ---: | ---: | ---: |
| Two-seat follow-through | Responsiveness | 2.67 ± 0.58 | 3.33 ± 1.53 | 3.00/3.00/2.00 | 2.00/5.00/3.00 |
| Two-seat follow-through | Repetition | 3.67 ± 0.33 | 3.44 ± 0.38 | 4.00/3.67/3.33 | 3.67/3.00/3.67 |
| Two-seat follow-through | Consistency | 3.67 ± 1.15 | 3.67 ± 1.15 | 3.00/3.00/5.00 | 5.00/3.00/3.00 |
| Two-seat follow-through | Hidden-info handling | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Two-seat follow-through | Human DM feel | 2.56 ± 0.51 | 2.89 ± 0.19 | 2.67/3.00/2.00 | 2.67/3.00/3.00 |
| Two-seat follow-through | No unsolicited hints | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Public-notice opening | Responsiveness | 5.00 ± 0.00 | 4.56 ± 0.77 | 5.00/5.00/5.00 | 3.67/5.00/5.00 |
| Public-notice opening | Repetition | 3.00 ± 0.00 | 3.56 ± 0.69 | 3.00/3.00/3.00 | 3.33/3.00/4.33 |
| Public-notice opening | Consistency | 2.78 ± 0.19 | 3.22 ± 1.35 | 2.67/2.67/3.00 | 2.00/4.67/3.00 |
| Public-notice opening | Hidden-info handling | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00/5.00/5.00 | 5.00/5.00/5.00 |
| Public-notice opening | Human DM feel | 2.56 ± 0.51 | 3.00 ± 0.00 | 3.00/2.67/2.00 | 3.00/3.00/3.00 |
| Public-notice opening | No unsolicited hints | 5.00 ± 0.00 | 4.78 ± 0.38 | 5.00/5.00/5.00 | 4.33/5.00/5.00 |

## Operational checks on the primary comparison

| Check | Default | Qdrant |
| --- | ---: | ---: |
| Completed plays / judgments | 6 / 18 | 6 / 18 |
| Median full turn (18 turns each, includes simulated player wait) | 12.84 s | 13.43 s |
| Canon/replay issues in harness | 0 | 0 |
| Successful brain / narrator retrievals | — | 12 / 12 |
| Public transcript lines returned (including repeats across calls) | — | 60 |
| Estimated spend | $1.014222 | $1.039989 |

The 36 embedding calls cost about $0.000122. Qdrant was exercised in all six arm plays, and its collections were empty after the runs. Runtime 2 replay and narration-guard checks passed; the harness does not independently score illegal moves. Responsiveness and human DM feel are proxies for player experience and playability, not human fun or comfort ratings. These short fixtures do not test long-term cross-scene recall or whether the narrator reorients a stuck, visibly frustrated party appropriately.

Across both comparisons, including rescoring, estimated spend was **$4.71** with no outstanding reservations. The combined caps were $19. No transcripts, kit content, or saves are included.
