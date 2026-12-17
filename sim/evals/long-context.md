# Full public long-context DM arm

Both the Brain and narrator receive the shared transcript verbatim: public narration, player utterances, and public roll results. The arm does not read raw canon for memory, use a summary, or include recipient-limited narration. The model is told to use history for continuity, not as authority over engine state or the sealed outcome. The default context system is unchanged.

Run either arm on the same game code with OpenAI direct (Sol 6.2 Brain; Terra 6.1 narrator, player, and judge; all medium reasoning):

```sh
pnpm sim:eval --quality --live --arm main --context-arm default --play-repeats 3 --judge-repeats 3 --cap-usd 8 --out-dir "$HOME/quality-main"
pnpm sim:eval --quality --live --arm long-context --context-arm long-context --play-repeats 3 --judge-repeats 3 --cap-usd 8 --out-dir "$HOME/quality-long-context"
```

Set `ASTARION_KIT_PATH` to the private local kit and `OPENAI_API_KEY` securely. Each arm hosts runtime 2 over authenticated loopback with automatic dice. Both use the same fixed scenes, seeds, kit, and per-round judge. Each scene is only three turns: these results are descriptive, not evidence about long-campaign retention or the cost at the safety cap.

Judge scores are 1–5, higher is better. Cells show **mean ± between-play sample SD (within-play judge SD)**. Latencies pool recorded turns; p95 is nearest rank. Prompt-token totals are provider-reported and include cached tokens. Full-turn latency includes simulated players' turns; DM processing time measures table resolution. Both configurations ran concurrently, so latency is descriptive, not a controlled load test.

## Iteration 2: current no-hints policy

Both configurations used main runtime `a20c83b` (#181) and the evidence-validated #182 judge (`fb71bb1`); play revision `f84fc3a`.

| Scene | Criterion | Default | Long context |
| --- | --- | ---: | ---: |
| Two-seat follow-through | Responsiveness | 3.00 ± 0.00 (0.00) | 2.89 ± 0.19 (0.33) |
| | Repetition | 4.22 ± 0.19 (0.47) | 4.33 ± 0.33 (0.75) |
| | Consistency | 2.78 ± 0.38 (0.33) | 3.11 ± 0.19 (0.33) |
| | Hidden-info handling | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |
| | Human DM feel | 2.89 ± 0.19 (0.33) | 2.78 ± 0.38 (0.33) |
| | No unsolicited hints | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |
| Public-notice opening | Responsiveness | 4.33 ± 0.88 (0.47) | 4.33 ± 1.15 (0.00) |
| | Repetition | 4.22 ± 0.38 (0.33) | 3.56 ± 0.51 (0.33) |
| | Consistency | 2.78 ± 0.38 (0.33) | 3.00 ± 0.00 (0.00) |
| | Hidden-info handling | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |
| | Human DM feel | 2.89 ± 0.19 (0.33) | 2.89 ± 0.19 (0.33) |
| | No unsolicited hints | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |

| Operational metric | Default | Long context |
| --- | ---: | ---: |
| Completion | 6/6 plays, 18/18 judgments | 6/6 plays, 18/18 judgments |
| Recorded turns | 18 | 18 |
| Full turn mean / p95 (s) | 15.47 / 25.42 | 16.10 / 31.30 |
| DM processing mean / p95 (s) | 13.99 / 25.42 | 14.38 / 31.30 |
| Brain input tokens / calls | 334,352 / 21 | 344,150 / 21 |
| Narrator input tokens / calls | 69,527 / 22 | 68,716 / 18 |
| Player input tokens / calls | 25,784 / 24 | 26,354 / 24 |
| Judge input tokens / calls | 132,975 / 18 | 132,495 / 18 |
| Estimated cost | $0.945317 | $0.972140 |

**Verdict:** Keep the default for now. Long context scored slightly better for consistency in both scenes, but the gain was small, public-notice repetition was worse, and responsiveness and human-DM feel did not improve. No hidden-info or unsolicited-hint findings were recorded for either configuration in this iteration. The arm raised DM input tokens by 2.2% and total estimated cost by 2.8%; it also had slower observed tail latency. A longer, cross-scene fixture is needed to measure the benefit this arm is designed for.

Both iterations combined: 24/24 completed plays, 72/72 valid judgments, **$3.918694 estimated**, $0 unconfirmed. The two iterations use different game/judge revisions; the scores should not be pooled. Neither measures the newer default Brain context from #179.

## Iteration 1: before the no-hints change

Both configurations used the main runtime at `774422f` plus the then-current #182 judge; play revision `2693ae3`.

| Scene | Criterion | Default | Long context |
| --- | --- | ---: | ---: |
| Two-seat follow-through | Responsiveness | 2.33 ± 0.33 (0.47) | 2.44 ± 0.38 (0.47) |
| | Repetition | 4.00 ± 1.00 (0.00) | 3.56 ± 0.19 (0.58) |
| | Consistency | 3.56 ± 1.26 (0.33) | 3.89 ± 1.02 (0.67) |
| | Hidden-info handling | 5.00 ± 0.00 (0.00) | 4.78 ± 0.38 (0.67) |
| | Human DM feel | 2.44 ± 0.51 (0.33) | 2.78 ± 0.19 (0.47) |
| | No unsolicited hints | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |
| Public-notice opening | Responsiveness | 5.00 ± 0.00 (0.00) | 3.67 ± 1.33 (0.47) |
| | Repetition | 3.11 ± 0.19 (0.33) | 3.22 ± 0.19 (0.47) |
| | Consistency | 2.67 ± 0.58 (0.00) | 2.67 ± 0.33 (0.47) |
| | Hidden-info handling | 5.00 ± 0.00 (0.00) | 5.00 ± 0.00 (0.00) |
| | Human DM feel | 3.00 ± 0.00 (0.00) | 2.56 ± 0.51 (0.33) |
| | No unsolicited hints | 5.00 ± 0.00 (0.00) | 4.56 ± 0.77 (0.67) |

| Operational metric | Default | Long context |
| --- | ---: | ---: |
| Completion | 6/6 plays, 18/18 judgments | 6/6 plays, 18/18 judgments |
| Recorded turns | 18 | 18 |
| Full turn mean / p95 (s) | 18.58 / 31.16 | 16.74 / 38.58 |
| DM processing mean / p95 (s) | 16.81 / 27.93 | 14.94 / 38.58 |
| Brain input tokens / calls | 380,102 / 24 | 357,824 / 22 |
| Narrator input tokens / calls | 70,378 / 23 | 67,065 / 18 |
| Player input tokens / calls | 32,117 / 28 | 28,669 / 26 |
| Judge input tokens / calls | 122,199 / 18 | 123,327 / 18 |
| Estimated cost | $1.026714 | $0.974523 |

Two of three judges flagged an unsolicited hint in the same arm play. One judge flagged an indirect clue in another arm play; the other two rated that play clean, and the authored clue text did not appear before or on the flagged line. This was a judge signal, not evidence that the arm copied private canon into its prompt.
