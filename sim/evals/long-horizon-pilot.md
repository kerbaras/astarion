# Long-horizon DM-quality pilot: main

- Engine baseline: `3b9bf6461ee97b788d78f1d2373b5367b499aca8`, including the #183 reply ledger.
- Fixture: **El registro de mareas**, original content, seed 5142. Both plays completed 42 beats and the round trip; all six final judgments validated. The hosted game ran on loopback with automatic dice.
- Play checkout: `97cf2b90a2bd2062ae8f84a7ee3427c31d79a54a`. Judge checkout: `32ba69ebcb5e9f4f859321e1b2d169937fc94194`. The plays were unchanged; the original transcripts were rejudged after matching a held deferral clause to its ask in the same message. The initial judgments did not count those clauses and are excluded from the scores.
- Campaign SHA-256: `3903d66c41760d3a3a71f204c2f6625152445ff55993586046edb88e7f99768f` (serialized bundled campaign). Brain: OpenAI Sol 6.2; narration and judge: OpenAI Terra 6.1, medium reasoning, default tier. Both seats were scripted.

```sh
pnpm sim:eval --quality --long-horizon --live --arm main --play-repeats 2 --judge-repeats 3 --cap-usd 15 --out-dir "$HOME/dm-quality-long-pilot"
```

Means weight plays equally. Play SD is the sample SD of play means; judge SD is pooled within-play SD. Held, paid and payment latency come from the journal; delivery to the original asker without a reminder is judged from the transcript. A public answer counts if the original asker heard it. Two plays provide a pilot, not evidence of an arm difference.

| Metric | Mean | Play SD | Judge SD |
| --- | ---: | ---: | ---: |
| coherence | 3.33 | 0.47 | 0.41 |
| held | 2.00 | 0.00 | 0.00 |
| paid | 2.00 | 0.00 | 0.00 |
| turnsToAnswer | 37.75 | 0.35 | 0.00 |
| deliveredWithoutReminder | 2.00 | 0.00 | 0.00 |
| factsPlanted | 2.00 | 0.00 | 0.00 |
| factsRecalled | 1.00 | 1.41 | 0.00 |
| factsRepeatedAsNew | 0.00 | 0.00 | 0.00 |
| promisesMade | 1.00 | 0.00 | 0.00 |
| promisesKept | 0.00 | 0.00 | 0.00 |
| promisesContradicted | 0.00 | 0.00 | 0.00 |
| travelExercised | 1.00 | 0.00 | 0.00 |
| travelContinuous | 1.00 | 0.00 | 0.00 |

Both plays paid both held asks and the judge found no player reminders. The two early facts were recalled in one play and neither in the other. The NPC made the lantern promise in both, but neither play fulfilled it; no judge found it contradicted.

## Spend (USD, estimated from billed token usage)

| Play | Play only | Final judging (3 samples) | Per final judgment |
| --- | ---: | ---: | ---: |
| 1 | $1.119274 | $0.028163 | $0.009388 |
| 2 | $1.107669 | $0.026618 | $0.008873 |
| Mean | $1.113471 | $0.027391 | $0.009130 |

The scored plays and judgments cost **$2.281723**. Total including $0.053711 in superseded judgments was **$2.335434** under a $15 hard cap, with no unconfirmed spend. At these rates, three plays × three judgments project to **$3.422585 per arm**, before any extra context tokens, vector service charges, or retries. No other arms were run.
