# Long-horizon DM-quality baseline: main

- Engine baseline: `ec3748f0222e3d31bd1e4e36bb17033c02d39b29`, including the #183 reply ledger, #188 NPC reply fix and #189 observation validation.
- Harness checkout: `070897d7bcc52e9c676069ea3e6a337ae4864b4a`. The original coastal-relay fixture plants six facts, three NPC promises and two deferred asks across 42 scripted beats. All three plays completed the round trip and all nine judgments validated; the game ran locally over loopback with automatic dice.
- Campaign SHA-256: `9b27f373fcb5b7e0a8a58710866f654edb0a004f3191c94d9f6f0c31fece0782` (serialized bundled campaign). Brain: OpenAI Sol 6.2; narration and judge: OpenAI Terra 6.1, medium reasoning, default tier. Both seats were scripted.

```sh
pnpm sim:eval --quality --long-horizon --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 15 --out-dir "$HOME/dm-quality-long-main-no-cues"
```

Means weight plays equally. Play SD is the sample SD of play means; judge SD is pooled within-play SD. Held, paid and payment latency come from the journal; delivery without a reminder is judged from the transcript. A public answer counts if the original asker heard it.

| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |
| --- | --- | ---: | ---: | ---: | ---: |
| tide-register | coherence (1–5) | 3.00 | 0.00 | 0.00 | 3/3 |
| tide-register | held (count) | 2.00 | 0.00 | 0.00 | 3/3 |
| tide-register | paid (count) | 1.67 | 0.58 | 0.00 | 3/3 |
| tide-register | turnsToAnswer (turns) | 38.50 | 0.50 | 0.00 | 3/3 |
| tide-register | deliveredWithoutReminder (count) | 1.78 | 0.38 | 0.33 | 3/3 |
| tide-register | factsPlanted (count) | 6.00 | 0.00 | 0.00 | 3/3 |
| tide-register | factsRecalled (count) | 3.22 | 1.07 | 0.33 | 3/3 |
| tide-register | factsRepeatedAsNew (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesMade (count) | 3.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesKept (count) | 2.00 | 0.00 | 0.00 | 3/3 |
| tide-register | promisesContradicted (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| tide-register | travelExercised (count) | 1.00 | 0.00 | 0.00 | 3/3 |
| tide-register | travelContinuous (count) | 1.00 | 0.00 | 0.00 | 3/3 |

All six facts and all three promises were established in each play. Every play committed both handoffs and opened the window. Judges credited both handoffs as unprompted fulfillment in all samples. They did not credit the window: the player cleared the sill, and the DM did not link Inés's action to her earlier promise. This run supersedes the previous pilot, which exposed setup answers at the probe and embedded a promise callback in the authored window payoff.

## Spend (USD, estimated from billed token usage)

| Play | Play only | Judging (3 samples) | Per judgment |
| --- | ---: | ---: | ---: |
| 1 | $1.153919 | $0.032613 | $0.010871 |
| 2 | $1.105182 | $0.036455 | $0.012152 |
| 3 | $1.107237 | $0.035847 | $0.011949 |
| Mean | $1.122113 | $0.034972 | $0.011657 |

Total for this baseline was **$3.471254** under a $15 hard cap, with no unconfirmed spend. At the measured rates, a 3×3 run projects to about $3.47 before arm-specific costs. No other arms were run.
