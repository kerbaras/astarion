# Open questions for Kerb

Each question has options, what speaks for and against, and my pick. Until answered, work proceeds on the pick.

## 1. Ruleset for v1 — answered: B, small custom d20

Kerb chose option B on 15 Dec 2026. The one-page spec is [rules.md](rules.md), for his approval before balancing in phase 2.

| Option | For | Against |
| --- | --- | --- |
| A. 5e SRD subset (4 classes, levels 1 to 5, no spell lists beyond a handful) | Rules everyone knows; CC-BY-4.0 text; balance already done | Heavy to encode even trimmed; feels like D&D, not Solo Leveling; attribution needed |
| **B. Small custom d20 system** (5 stats: Fuerza, Agilidad, Percepción, Vitalidad, Inteligencia; skills as tags; levels with stat points; few class "jobs"; ranks for gates and monsters) | Fits the Solo Leveling-style campaign directly (levels, stat points, ranks); small engine; easy to explain by voice | We design and balance it (mitigated by simulated combat sweeps); no external reference |
| C. Narrative 2d6 system (Powered by the Apocalypse style) | Very light; great for voice | Weak on XP, levels, items and inventory, which the friend asked for |

**Pick: B.** It matches the first campaign and keeps the engine small. I write a one-page rules spec in phase 2 for Kerb to approve before balancing.

## 2. Language of the DM

Options: Rioplatense Spanish / neutral Spanish / English. **Pick: Rioplatense Spanish (voseo)**, with a voice listening test before phase 3; neutral Spanish is the fallback if no TTS voice sounds right.

## 3. Players per session

Options: 3 / 4 / up to 6. **Pick: 4, designed for 3 to 5.** More players lengthen waits between turns and add cost.

## 4. First client

| Option | For | Against |
| --- | --- | --- |
| **Web (PWA)** | Works on phones and desktops with a link; fastest to ship | Background audio on iOS Safari is less reliable |
| Native app (Expo) | Best mobile audio and haptics | App store or TestFlight friction for each friend |
| Both | — | Double the client work |

**Pick: Web PWA first**; native wrapper only if phone audio fails in phase 3.

## 5. Budget — answered

Kerb approved on 15 Dec 2026: **$10 per 3-hour session** (model expects ≈ $7) and a **build-phase cap of $100 per month** for simulated runs and rehearsals, on the existing Gemini key for now. See [risks-and-cost.md](risks-and-cost.md).

## 6. Paid accounts to open (Kerb's decision)

| Service | Need | Options | Pick |
| --- | --- | --- | --- |
| TTS | Narrator and NPC voices | ElevenLabs (best Spanish voices; may need a small monthly plan) / Google Cloud TTS (same Google bill as Gemini, fewer expressive voices) | **ElevenLabs**, pay-as-you-go if allowed |
| STT | Live transcription of held speech | ElevenLabs Scribe Live ($0.22/h, same account as TTS) / Deepgram ($200 free credit) | **ElevenLabs Scribe** (one account) |
| LLM | DM agent and Creator | Gemini (existing key) / Anthropic / OpenAI | **Answered:** existing Gemini key for now; a dedicated key later would separate Astarion's cost from Spool's |
| Voice room | WebRTC room | LiveKit Cloud free Build plan / self-hosted LiveKit server | **LiveKit Cloud free**, no card |

Nothing is opened until Kerb says yes. Phase 2 needs only the LLM key.

## 7. Where the old Astarion lives

Answered: github.com/kerbaras/astarion. It does not run and holds no reusable engine. **Pick: build v2 in the same repository**, tagging the 2025 code `legacy-2025` before replacing `main`. Alternative: a new repository (clean history, but splits the project's name).

## 8. Recording sessions for review (Kerb's decision)

| Option | For | Against |
| --- | --- | --- |
| Event log only | Least data held | Cannot review what was said; contradictions in speech go unseen |
| **Event log + transcripts of addressed (held) turns and DM narration** | Enables contradiction and interruption review; no audio kept | Players' words are stored as text |
| Full audio recording | Best review | Most sensitive; needs every friend's consent |

**Pick: event log + transcripts of held turns and narration**, kept per campaign, deletable on request, never shared; table talk is never captured. Players are told at session start.

## 9. Content to avoid

Options: ask now / ask before the first voice night / a "lines and veils" session-zero form. **Pick: a short lines-and-veils list from each player before phase 3**, stored in the campaign package; plus an in-game "skip" button.

## 10. Who authors campaigns after the first

**Pick: Kerb only** (as assumed). The Creator in phase 4 targets one author working in one sitting under 2 hours.

## 11. Where Devin reports and asks

**Pick:** design and reports as markdown in this repository via pull requests; decisions for Kerb arrive as Inbox cards with a pick.

## 12. Confirmations

- **Scope lists** (in scope / later / out of scope) as written in the handoff. Pick: confirm unchanged.
- **Success targets** as written. Pick: confirm, with one change: measure Voice latency as the 90th percentile under 3 s, not every turn.
- **Phase order** Runner first, Creator in phase 4. Pick: confirm.
- **Design summary, risk list, cost model** in this folder.
