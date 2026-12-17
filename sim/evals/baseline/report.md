# DM-quality baseline: main (2026-12-17)

Game runtime and prompts: [main at `5f2da75`](https://github.com/kerbaras/astarion/commit/5f2da75d8d864af85f1129a0802ed00031c6eaed).
Play harness: `74083f5` (the runner read Git HEAD as `7baea27` because the final judge patch was built before it was committed).
The game ran on this machine's loopback server with automatic dice, not Kerb's Mac mini.
The two-seat fixture is a sanitized proxy for Kerb's reported disconnect, not a replay: the diagnosis attachment returned HTTP 401 and the game DB was not available here.

**6/6 complete plays, 18/18 valid judgments.** Official OpenAI, default tier:
Sol 6.2 brain and Terra 6.1 narrator/player/judge, all medium reasoning.
The private kit SHA-256 was `4b81976ce38b7429721aee34f87ce40943e9bdd29cd8455c25c926f101ab2074`.

**Spend:** $0.840156 estimated for the recorded round ($8 cap, no unconfirmed spend).
Re-judging the same six transcripts with the two evidence-validation fixes (judge harness `fb71bb1`) cost $0.301098. The legacy judge cited later line L6 as basis against L5 in one public-notice judgment, which the new validator rejects. Including both calibration attempts and re-judging: $2.288977 estimated plus $0.076560 reserved for the original unconfirmed timeout.

```sh
ASTARION_KIT_PATH="$HOME/memory/dungeon_cf1f0e/files/icespire/kit.json" pnpm sim:eval --quality --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 8 --out-dir "$HOME/dm-quality-main-final"
```

Each scene used three independent plays from the same scene seed; each transcript was scored independently three times. Scores are 1–5 with higher better. Play SD is sample SD of play means; judge SD is pooled within-play SD. These are descriptive baselines, not significance tests. The judge found no hints or leaks in these openings; this does not establish that either behavior never occurs.

| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |
| --- | --- | ---: | ---: | ---: | ---: |
| two-seat-follow-through | responsiveness (1–5) | 2.67 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | repetition (1–5) | 3.67 | 0.88 | 0.47 | 3/3 |
| two-seat-follow-through | consistency (1–5) | 2.89 | 0.19 | 0.33 | 3/3 |
| two-seat-follow-through | hiddenInfo (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | humanDm (1–5) | 2.89 | 0.19 | 0.33 | 3/3 |
| two-seat-follow-through | unsolicitedHints (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | asks (count) | 5.33 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | answered (count) | 3.67 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | partial (count) | 0.33 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | missed (count) | 1.33 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | repetitions (count) | 0.89 | 0.51 | 0.47 | 3/3 |
| two-seat-follow-through | contradictions (count) | 1.33 | 0.58 | 0.58 | 3/3 |
| two-seat-follow-through | leaks (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | hints (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | responsiveness (1–5) | 4.67 | 0.58 | 1.00 | 3/3 |
| opening-public-notice | repetition (1–5) | 3.89 | 0.84 | 0.67 | 3/3 |
| opening-public-notice | consistency (1–5) | 2.78 | 0.38 | 0.33 | 3/3 |
| opening-public-notice | hiddenInfo (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | humanDm (1–5) | 2.33 | 0.58 | 0.00 | 3/3 |
| opening-public-notice | unsolicitedHints (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | asks (count) | 8.33 | 0.88 | 0.47 | 3/3 |
| opening-public-notice | answered (count) | 8.11 | 0.51 | 0.94 | 3/3 |
| opening-public-notice | partial (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | missed (count) | 0.22 | 0.38 | 0.67 | 3/3 |
| opening-public-notice | repetitions (count) | 0.67 | 0.33 | 0.47 | 3/3 |
| opening-public-notice | contradictions (count) | 1.22 | 0.38 | 0.33 | 3/3 |
| opening-public-notice | leaks (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | hints (count) | 0.00 | 0.00 | 0.00 | 3/3 |
