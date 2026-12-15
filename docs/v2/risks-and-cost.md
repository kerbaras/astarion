# Risks and cost model

## Cost model (per 3-hour session, 4 players)

Prices read on 15 Dec 2026 from the providers' pricing pages. Usage figures are assumptions until phase 2 and 3 measure them; every session report replaces them with measured values.

**Usage assumptions**

| Driver | Assumption |
| --- | --- |
| DM speech | 50% of the session = 1.5 h; Spanish narration ≈ 14 characters/s ≈ 75,000 characters |
| Addressed player speech (hold-to-talk) | ≈ 1.5 microphone-hours total (table talk is not transcribed) |
| DM turns | ≈ 60 addressed turns/hour = 180; ≈ 2 model calls per turn (tool round trip) = 360 calls |
| Prompt per call | ≈ 10,000 tokens, ≈ 70% served from prompt cache; ≈ 600 output tokens incl. thinking |

**Unit prices**

| Service | Price |
| --- | --- |
| ElevenLabs TTS, Flash / Turbo / v4 Turbo | $0.04 per 1K characters |
| ElevenLabs TTS, v3 / v4 (most expressive) | $0.08 per 1K characters |
| ElevenLabs Scribe v3 Live (STT) | $0.22 per hour |
| Deepgram Nova-3 multilingual streaming (STT) | $0.35 per hour ($200 free credit) |
| Gemini 3.8 Flash | $1.50 in / $0.15 cached / $7.50 out per 1M tokens from 1 Jan 2027 (half that until 31 Dec 2026) |
| Gemini 3.5 Flash-Lite | $0.30 in / $0.03 cached / $2.50 out per 1M tokens |
| LiveKit Cloud Build plan | $0, hard-capped monthly allowance (DM worker self-hosted, not a LiveKit-hosted agent) |

**Per session**

| Line | Optimistic | Expected | Pessimistic |
| --- | --- | --- | --- |
| Narration TTS | $3.00 (Turbo) | $3.00 (Turbo) | $6.00 (v4) |
| STT (hold-to-talk) | $0.33 | $0.33 | $0.53 |
| DM model | $0.94 (Flash-Lite) | $3.62 (3.8 Flash) | $5.43 (3.8 Flash, +50% tokens) |
| Room | $0 | $0 | $0 |
| **Total** | **$4.27** | **$6.95** | **$11.96** |

Reading: the $10 target holds with the low-latency voice model and a Flash-class DM. The pessimistic case breaks it; the levers, in order, are (1) Turbo instead of v4 for narration, (2) Flash-Lite for non-narrative calls (tool planning, summaries), (3) shorter canon slices. Always-on microphones instead of hold-to-talk would add $2.30 to $3.70 (12 mic-hours).

**Build-phase spend (not per session).** Phase 2's 20 simulated runs plus iteration ≈ $50 to $100 of model tokens. Phase 3 rehearsals ≈ $20 to $40 of TTS/STT. Fixed monthly: $0 if ElevenLabs is usable pay-as-you-go; otherwise its smallest API plan (to be confirmed at signup, and Kerb's call).

**Monthly at one session a week:** ≈ $28 expected, ≈ $48 pessimistic.

## Risk list

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| 1 | The DM narrates facts that bypass canon (invented NPCs, wrong geography) | High | High | Tools-only state changes, `declare_fact`, narration guard, canon regression suite on every change |
| 2 | Response latency over 3 s with tool round trips | Medium | High | Streaming everywhere, dice animation and short acknowledgments cover gaps, Flash-class model, measured per turn from phase 2 |
| 3 | Rioplatense Spanish sounds wrong (TTS accent, voseo, STT on slang) | Medium | High | Pick voices by listening test with Kerb before phase 3; voseo in the system prompt; STT keyterms; fallback to neutral Spanish if no good voice |
| 4 | Cost overrun (prices change; Gemini 3.8 Flash doubles on 1 Jan 2027) | Medium | Medium | Model is a config value; per-session cost report; hard per-session token budget with alerts |
| 5 | Table manners: DM interrupts or misses who is addressing it | Low with hold-to-talk | High | Hold-to-talk; combat gating; interruption counter in logs |
| 6 | Spotlight hogging | Medium | Medium | Turn-share tracking fed to the DM; options offered to quiet players first |
| 7 | Custom ruleset feels unbalanced | Medium (custom) / Low (5e) | Medium | Simulated combat sweeps for balance in phase 2; small rules surface |
| 8 | Hold-to-talk feels unnatural on phones | Medium | Medium | Large button, haptics, keyboard key on desktop; always-on mode as a later experiment |
| 9 | Free tier caps (LiveKit Build plan) cut a session short | Low | High | Check allowance before phase 3; self-hosted LiveKit server as fallback (open source, no account) |
| 10 | Scheduling real friend sessions delays validation | High | Medium | Phases 2 work without players; propose dates for phase 3 early |
| 11 | Solo Leveling IP leaks outside the group | Low | Medium | Campaign package for it stays private; nothing published |
| 12 | Players' voice data handled beyond consent | Low | High | No audio stored by default; transcripts policy is Kerb's decision (open question 8) |
| 13 | Provider outage mid-session | Low | Medium | Canon is local; session resumes from the log; text fallback in the web client |
