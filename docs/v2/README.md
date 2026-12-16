# Astarion v2: phase 1 design

Astarion v2 is an AI-narrated, voice-first tabletop RPG night for one friend group. This folder is the phase 1 (Discovery and design) deliverable. Phase 1 exits when Kerb has answered or deferred every open question, chosen the ruleset, confirmed the scope lists and success targets, and approved the design summary, risk list and cost model.

| File | What it holds |
| --- | --- |
| [design.md](design.md) | Design summary: architecture, canon model, campaign package, DM loop, voice, stack, test strategy, decision log |
| [risks-and-cost.md](risks-and-cost.md) | Risk list and per-session cost model |
| [rules.md](rules.md) | One-page rules spec for the chosen small custom d20 system |
| [open-questions.md](open-questions.md) | Every open question for Kerb, with options, pros and cons, and a pick |
| [effects.md](effects.md) | Generic effects, ability and item presets, improvised actions and player-visible rolls |
| [redesign.md](redesign.md) | Runner redesign for distinctive games, grounded scene outcomes, and a durable private table |

Source of vision, principles, scope, success targets and phases: the project handoff of 15 Dec 2026. The handoff's scope lists, success targets and phase order are adopted unchanged, pending Kerb's confirmation in [open-questions.md](open-questions.md).

## The old Astarion (2025)

The old code on `main` (13 commits, 26 May to 21 Jun 2025) was surveyed for reuse. Findings:

- It does not run: the `astarion` entry point imports a missing `app`; `cli.py start` only prints a line; `tests/conftest.py` imports deleted modules.
- At HEAD there is no dice engine, rules engine, event log or rules corpus. `rag/` files are empty. `campaign_maker/` is a CrewAI landing-page scaffold plus role prompts (worldbuilder, gamemaster, continuity editor, rules).
- Deleted code at `5586a23` has 4d6-drop-lowest / point-buy logic and a placeholder LangGraph character workflow.

Decision: build v2 fresh. Salvage only the role prompts (continuity editor, worldbuilder) as input for the Campaign Creator in phase 4. Proposal: v2 lives in this repository; the 2025 code is preserved under a `legacy-2025` tag and branch before v2 replaces `main` in phase 2.
