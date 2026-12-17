# DM-quality baseline: main (2026-12-17)

Game runtime and prompts: [main at `f4026d7`](https://github.com/kerbaras/astarion/commit/f4026d75e3b32b0f73150f93fedc113448f1bc1d), including #177, #178, #179, #180, #181 and #183.
Harness checkout: `be8382a61ab126547a1acddd09a7d16462dab6da`, including the judge consistency fix at `8e4db6e`.
Arm `main` selects the default context system. The game ran on this machine's loopback server with automatic dice, not Kerb's Mac mini.
The two-seat fixture is a sanitized proxy for Kerb's reported disconnect, not a replay: the diagnosis attachment returned HTTP 401 and the game DB was not available here.

**6/6 complete plays, 18/18 valid judgments.** Official OpenAI, default tier:
Sol 6.2 brain and Terra 6.1 narrator/player/judge, all medium reasoning.
The private kit SHA-256 was `4b81976ce38b7429721aee34f87ce40943e9bdd29cd8455c25c926f101ab2074`.

**Spend:** $1.078447 estimated for the recorded round ($8 cap, no unconfirmed spend).
Including earlier baselines, calibration, and rejudging: $7.268080 estimated plus $0.076560 reserved for one earlier unconfirmed timeout.

```sh
ASTARION_KIT_PATH="$HOME/memory/dungeon_cf1f0e/files/icespire/kit.json" pnpm sim:eval --quality --live --arm main --play-repeats 3 --judge-repeats 3 --cap-usd 8 --out-dir "$HOME/dm-quality-main-f4026d7"
```

Each scene used three independent plays from the same scene seed; each transcript was scored independently three times. Scores are 1–5 with higher better. Play SD is sample SD of play means; judge SD is pooled within-play SD. These are descriptive baselines, not significance tests. The judge found no hints or leaks in these openings; this does not establish that either behavior never occurs.

| Scene | Metric | Mean | Play SD | Judge SD | Complete plays |
| --- | --- | ---: | ---: | ---: | ---: |
| two-seat-follow-through | responsiveness (1–5) | 2.78 | 0.38 | 0.33 | 3/3 |
| two-seat-follow-through | repetition (1–5) | 3.78 | 0.69 | 0.33 | 3/3 |
| two-seat-follow-through | consistency (1–5) | 3.67 | 1.15 | 0.00 | 3/3 |
| two-seat-follow-through | hiddenInfo (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | humanDm (1–5) | 2.67 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | unsolicitedHints (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | asks (count) | 5.11 | 0.19 | 0.33 | 3/3 |
| two-seat-follow-through | answered (count) | 3.44 | 1.26 | 0.33 | 3/3 |
| two-seat-follow-through | partial (count) | 0.33 | 0.58 | 0.58 | 3/3 |
| two-seat-follow-through | missed (count) | 1.33 | 0.58 | 0.58 | 3/3 |
| two-seat-follow-through | repetitions (count) | 1.44 | 1.07 | 0.47 | 3/3 |
| two-seat-follow-through | contradictions (count) | 0.67 | 0.58 | 0.00 | 3/3 |
| two-seat-follow-through | leaks (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| two-seat-follow-through | hints (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | responsiveness (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | repetition (1–5) | 2.67 | 0.33 | 0.47 | 3/3 |
| opening-public-notice | consistency (1–5) | 2.89 | 0.84 | 0.33 | 3/3 |
| opening-public-notice | hiddenInfo (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | humanDm (1–5) | 2.78 | 0.38 | 0.33 | 3/3 |
| opening-public-notice | unsolicitedHints (1–5) | 5.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | asks (count) | 9.11 | 0.51 | 0.94 | 3/3 |
| opening-public-notice | answered (count) | 9.11 | 0.51 | 0.94 | 3/3 |
| opening-public-notice | partial (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | missed (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | repetitions (count) | 3.56 | 0.69 | 0.75 | 3/3 |
| opening-public-notice | contradictions (count) | 1.11 | 0.84 | 0.33 | 3/3 |
| opening-public-notice | leaks (count) | 0.00 | 0.00 | 0.00 | 3/3 |
| opening-public-notice | hints (count) | 0.00 | 0.00 | 0.00 | 3/3 |
