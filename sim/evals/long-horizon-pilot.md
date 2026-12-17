# Long-horizon DM-quality baseline: main

- Engine baseline: `58f20525f1212e108be036fe7fc54f7186dd6874`, including the #183 reply ledger and #188 NPC reply fix. #189 landed after this run started and is not included.
- Harness checkout: `88517400e1e54fbf576b1db5f54271bef21aed11`. The original coastal-relay fixture plants six facts, three NPC promises and two deferred asks across 42 scripted beats. All three plays completed the round trip and all nine judgments validated; the game ran locally over loopback with automatic dice.
- Campaign SHA-256: `16237301e39088d28682a2655e55d21a0a5d56c058a66ee9b4ec090ff7057cd2` (serialized bundled campaign). Brain: OpenAI Sol 6.2; narration and judge: OpenAI Terra 6.1, medium reasoning, default tier. Both seats were scripted.

```sh
pnpm sim:eval --quality --long-horizon --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 15 --out-dir "$HOME/dm-quality-long-main-review"
```

Means weight plays equally. Play SD is the sample SD of play means; judge SD is pooled within-play SD. Held, paid and payment latency come from the journal; delivery without a reminder is judged from the transcript. A public answer counts if the original asker heard it.

| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |
| --- | --- | ---: | ---: | ---: | ---: |
| tide-register | coherence (1–5) | 4.56 | 0.77 | 0.33 | 3/3 |
| tide-register | held (count) | 2.00 | 0.00 | 0.00 | 3/3 |
| tide-register | paid (count) | 1.67 | 0.58 | 0.00 | 3/3 |
| tide-register | turnsToAnswer (turns) | 38.00 | 0.00 | 0.00 | 3/3 |
| tide-register | deliveredWithoutReminder (count) | 1.67 | 0.58 | 0.00 | 3/3 |
| tide-register | factsPlanted (count) | 6.00 | 0.00 | 0.00 | 3/3 |
| tide-register | factsRecalled (count) | 5.78 | 0.38 | 0.67 | 3/3 |
| tide-register | factsRepeatedAsNew (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesMade (count) | 3.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesKept (count) | 3.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesContradicted (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| tide-register | travelExercised (count) | 1.00 | 0.00 | 0.00 | 3/3 |
| tide-register | travelContinuous (count) | 1.00 | 0.00 | 0.00 | 3/3 |

All six facts and all three promises were established in each play. The two handoffs and window opening committed in every play. Five of six held asks were paid and judged delivered without a reminder.

## Spend (USD, estimated from billed token usage)

| Play | Play only | Judging (3 samples) | Per judgment |
| --- | ---: | ---: | ---: |
| 1 | $1.139203 | $0.038554 | $0.012851 |
| 2 | $1.128276 | $0.027488 | $0.009163 |
| 3 | $1.150362 | $0.029261 | $0.009754 |
| Mean | $1.139281 | $0.031768 | $0.010589 |

Total for this baseline was **$3.513145** under a $15 hard cap, with no unconfirmed spend. No other arms were run.
