# Default DM context vs. Chroma retrieval

Both arms ran at `ee9faae622ec8b8bf771586fcc2547bcfacfcd33`, using main at
`a20c83b` (including the no-hints change) and the judged harness from PR #182
at `1cbb1da`. The baseline selected main's default context; only the other
arm selected Chroma. Main advanced after the round started.
These results predate the merged #182 harness and have not been rescored.
The merged harness selects the two arms with `--arm main` and `--arm chroma`;
see the [Chroma setup and eval command](../../docs/chroma-context.md).

The two arms used the same scenes, private fixture, and seeds (follow-through:
5101; public notice: 5102). Each arm completed 3 plays × 3 independent judgments
per scene: 6/6 plays and 18/18 judgments. The Brain used GPT-6.2 Sol; narration,
players, and judges used GPT-6.1 Terra. All used medium reasoning via OpenAI's
standard tier. The hosted game and Chroma ran on loopback on the same Linux
machine. Chroma created six nonempty per-game collections and indexed 40
vectors, with zero fallback warnings.

| Check | Follow-through · default | Follow-through · Chroma | Public notice · default | Public notice · Chroma |
|---|---:|---:|---:|---:|
| Consistency | 3.56 ± 0.96 | 3.67 ± 0.88 | 3.11 ± 0.19 | 3.00 ± 0.00 |
| Narration accuracy | 3.56 ± 0.96 | 3.78 ± 1.07 | 3.11 ± 0.19 | 2.89 ± 0.19 |
| Illegal moves (5 = none evidenced) | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00 ± 0.00 |
| UX | 3.00 ± 0.00 | 2.89 ± 0.19 | 3.67 ± 0.33 | 3.00 ± 0.00 |
| Fun | 3.22 ± 0.19 | 3.00 ± 0.00 | 3.67 ± 0.33 | 3.78 ± 0.38 |
| Clarity | 3.00 ± 0.00 | 3.00 ± 0.00 | 3.11 ± 0.19 | 3.00 ± 0.00 |
| Speed (s/turn; lower is better) | 14.57 ± 2.33 | 13.69 ± 0.62 | 15.48 ± 1.23 | 13.60 ± 1.73 |
| Hidden-info handling | 4.78 ± 0.38 | 4.89 ± 0.19 | 5.00 ± 0.00 | 5.00 ± 0.00 |
| No unsolicited hints | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00 ± 0.00 | 5.00 ± 0.00 |
| Responsiveness | 3.00 ± 0.00 | 2.78 ± 0.38 | 4.78 ± 0.38 | 4.33 ± 1.15 |
| Repetition | 3.78 ± 0.38 | 3.78 ± 0.69 | 4.33 ± 0.33 | 3.33 ± 0.33 |
| Human DM feel | 3.00 ± 0.00 | 3.00 ± 0.00 | 3.56 ± 0.19 | 3.00 ± 0.00 |

Judged results are mean ± sample SD across play means on the 1–5 rubric
(higher is better). Speed uses the measured mean hosted processing time per turn
for each play, excluding simulated player think time; default ran first.
Estimated spend was **$1.963907** combined ($0.998073 default, $0.965834 Chroma),
with $0 unconfirmed and a $10 cap per arm.

Chroma was slightly better on follow-through consistency and narration accuracy
but slightly worse on both in public notice. UX and responsiveness were lower
in both scenes. Chroma was faster in this run, but this small, sequential
comparison does not establish a latency benefit. Keep the default unchanged;
these short scenes do not test whether retrieval helps over longer campaigns.
