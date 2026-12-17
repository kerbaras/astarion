# Multi-Agent Game Master Architecture (TypeScript)

**Status:** Proposed design + Phase 1 prototype (`--arm gm-storyteller`)  
**Scope:** Runner orchestration in `packages/dm-agent` and `packages/engine` (TypeScript, Node 22, SQLite event log, Langfuse tracing).

## 1. Why TypeScript and Framework Pick

Astarion stays in **TypeScript end-to-end** (no Python rewrite): the browser table (`apps/table`), shared protocol (`packages/package-schema`), deterministic engine (`packages/engine`), DM runtime (`packages/dm-agent`), and sim/eval harness (`sim/`) already share ~3 MB of typed code and 1,265+ passing tests. The motivation for moving to Python was better agentic structure and iteration visibility — both of which we can achieve directly in TypeScript without pausing DM quality work or duplicating schemas.

### Framework Comparison (TypeScript)

| Criterion | LangGraph.js (`@langchain/langgraph`) | OpenAI Agents SDK (`@openai/agents`) | Existing `DmContextSystem` + Typed Graph (Phase 1) |
| --- | --- | --- | --- |
| **Execution model** | Explicit `StateGraph` with typed channels, conditional edges, parallel fan-out/fan-in | Agent-to-agent handoffs and agents-as-tools (chat-centric loop) | Explicit turn pipeline + async `onTurnEnd` background updates |
| **Hidden-canon isolation** | Strong: separate graph state channels (`gmState` vs `narratorState`) prevent accidental bleed | Weak by default: shared conversation history on handoffs requires manual input filters | Strong: `tableKnowledge` + `sanitizeNarratorBundle` enforce public-only boundary |
| **Provider support** | Provider-agnostic (wraps Astarion's existing `DmModel` for OpenAI Responses, Gemini, OpenRouter) | OpenAI-first (Gemini/OpenRouter require custom `ModelProvider` adapters) | Native `DmModel` + `EvalBudget` hard spend-cap interceptors |
| **Tracing (Langfuse)** | Native callback/OTel hooks or direct `DmTracer` -> `langfuse.ts` | Built-in `TracingProcessor` bridged to Langfuse | Native `DmTracer` -> `langfuse.ts` (`packages/dm-agent/src/langfuse.ts`) |
| **Checkpointing & replay** | Built-in checkpointers (would duplicate SQLite `hosted_game.checkpoint` unless disabled) | Stateless per run | Native SQLite `hosted_game.checkpoint` (`$.contextState`) + deterministic `CanonEvent` replay |
| **Latency overhead** | Low runtime overhead; parallel node execution keeps fan-out fast | Low overhead, but serial handoffs add round-trips | Zero extra hops on routine beats (background Storyteller) |

### Pick

1. **Target orchestration framework (Phase 2–3): LangGraph.js (`@langchain/langgraph`) + existing `DmTracer` -> Langfuse.**
   - Astarion's GM loop is a **stateful multi-phase graph with parallel subagent consultation and strict visibility channels**, not an open-ended chatbot handoff loop. LangGraph.js models that directly while remaining provider-agnostic (OpenAI Responses `gpt-6.2-sol` / `gpt-6.1-terra`, Gemini, OpenRouter) and reusing Astarion's `EvalBudget` request interceptors and SQLite canon log (using Astarion's event log as the sole source of truth rather than LangGraph's checkpointer).
2. **Phase 1 prototype (this PR): `--arm gm-storyteller` implemented directly behind `DmContextSystem` (`packages/dm-agent/src/gm-storyteller-context.ts`).**
   - Keeps zero new runtime dependencies for the first A/B comparison, plugs straight into `MultiplayerGame`, `pnpm sim:eval --quality --arm gm-storyteller`, SQLite checkpoints, and Langfuse tracing (new `"storyteller"` observation role in `observability.ts`), and defines the exact typed state channels (`StorytellerState`, `CueSheet`, `GmBrief`, `NarratorBrief`) that drop straight into LangGraph.js nodes once Cartographer and Rulekeeper join.

---

## 2. System 1 / System 2 Split & Free-Flowing Table

Outside combat, **the turn feeling is removed**. Players message freely — talking to each other, joking, asking questions, or declaring actions — while combat retains strict engine-owned initiative turns.

To avoid the ~15s+ wall-clock drag of running every subagent serially before the table hears anything, the architecture splits into two loops:

```
Players (continuous messages)
   │
   ├──[Fast Loop — System 1: Narrator chime-in]──────────────────────────┐
   │    Triggers every N messages or T seconds (banter / atmosphere)     │
   │    Reads ONLY: publicCues (free) + narratorBrief + public transcript│
   │    NEVER sees gated cues, NEVER rolls dice, NEVER writes canon      ▼
   │                                                               Table output
   └──[Slow Cycle — System 2: Game Master + Subagents]───────────────────▲
        Groups free-flowing inbox messages (decision: "wait" | "advance")│
        Consults: Storyteller, Cartographer, Rulekeeper (engine)         │
        Writes: CanonEvents (Rulekeeper only) + refreshed CueSheet       │
```

### The Slow-Cycle Cue Sheet (`CueSheet`)

At the end of each System 2 cycle (and asynchronously in `onTurnEnd`), the Game Master + Storyteller + Cartographer refresh a **Cue Sheet** partitioned by visibility:

1. **`freeCues` (public, safe for System 1 fast loop):**
   - Ambient details, visible scenery, and background life the Narrator can weave into quick chime-ins without prompting the Game Master or mutating state — e.g. *"noises from workers hammering near the square"*, *"a tall watchtower silhouetted to the east"*, *"rain dripping from the tavern eaves"*.
   - Every `freeCue` is scrubbed through `knowledge.isPublicTranscriptText` and `isPublicText` before storage and again before narration.
2. **`gatedCues` (Brain/Rulekeeper-only — NEVER sent to Narrator):**
   - Secret or check-locked world details — e.g. `{ id, trigger: "bushes near the road", requiredCheck: { stat: "PER", dc: 12 }, secret: "a startled white rabbit hiding behind the thorny bushes" }`.
   - The fast loop **never receives `gatedCues`**. It therefore cannot accidentally leak a gated detail. When players probe a gated trigger or declare a mechanical/world-changing action, System 2 handles the beat, Rulekeeper requests the check, and the secret enters public canon only if the roll succeeds.

### Bucketing & Interception Rules (Non-Combat)

- **Continuous inbox:** `MultiplayerGame` already buffers free-flowing messages (`#inbox`) and lets the Brain choose `decision: "wait"` vs `"advance"` while tracking unresolved asks in the reply ledger (`#183`).
- **Adaptive pacing & fast chime-in trigger (Phase 3 runtime hook):** Players communicate in bursts rather than evenly spaced turns. Track inter-message pause time (silence gap since the last message), bucket size (`N` messages), and active composing state (**typing indicators or holding the push-to-talk mic button** both count as actively writing and hold the trigger while a player is mid-thought). Override any active hold with a **hard cap starting at 20 seconds** (tuned later with evals) so one slow typer never stalls the table. When every active seated player has spoken in the current window and no one is actively typing/holding PTT, accelerate the trigger immediately. If the bucket contains only banter/discussion with no mechanical intent, System 1 emits a short atmospheric or in-character chime-in grounded solely in `freeCues` and `narratorBrief`, advancing no clocks and committing no state.
- **System 2 intercept:** As soon as a bucket contains an action, check, NPC negotiation, travel proposal, rule question, or a player addressing the world directly (accelerated when all players have spoken), System 2 runs the full `Plan → Rulekeeper (Adjudicate + Commit) → Narrate` cycle and refreshes the Cue Sheet.
- **Combat:** Strict initiative order in `packages/engine` remains unchanged; fast-loop chime-ins are disabled during active combat.

---

## 3. Five-Agent Architecture

All Brain/GM and Narrator calls stay on **medium reasoning models** (never low — per Kerb's rule: *"we need the model to think"*).

| Agent | Role & Context Slice | Hidden Canon? | Can Mutate State? | Execution Path |
| --- | --- | --- | --- | --- |
| **Brain / Game Master** | Orchestrator (System 2). Sees `PlanContext`, party sheets, recent table chat, owed replies, `gmBrief`, `gatedCues`, and Cartographer alerts. Groups messages, delegates to subagents, proposes `TurnPlan`. | Yes (reads hidden canon to adjudicate; never leaks to players) | No — submits `TurnPlan` to Rulekeeper | Synchronous on System 2 beats (`gpt-6.2-sol`, medium) |
| **Storyteller** | Narrative continuity & world motion. Sees full public transcript + compacted prior acts, campaign spine/quests, political alliances, land conflicts, NPC agendas, clocks, and party goals. Produces `gmBrief`, `narratorBrief`, `freeCues`, and `frustration` level. | Yes internally; **emits strictly scrubbed `narratorBrief` and `freeCues`** | No (persists `StorytellerState` in checkpoint only) | **Async in `onTurnEnd` (0 ms hot-path)** + optional on-demand `consult_storyteller` tool |
| **Cartographer** | Spatial & roaming-world keeper. Sees map topology, scene layouts, hidden passages, city structures, party location, and moving entities (e.g. flying dragon patrol routes). Detects path interceptions and validates routes. | Yes (hidden passages, off-screen patrols) | No — emits travel proposals / interception alerts to GM & Rulekeeper | Deterministic graph queries + lightweight world-tick on travel/time passage |
| **Rulekeeper** | Wraps `@astarion/engine` + rules manual (`docs/v2/rules.md`, spells, items, creatures). Enforces legality, rolls seeded dice, applies timed effects, answers rules `ask` queries. | Reads full engine projection; answers player `ask` queries with public/seat-visible data only | **YES — sole writer of `CanonEvent`s and RNG draws** | Synchronous deterministic execution (0 ms LLM for standard rules; optional manual-lookup tool for edge queries) |
| **Narrator** | System 1 voice of the game (Rioplatense Spanish, Critical Role presence). Sees `SceneOutcome`, public `narratorBrief`, `freeCues`, current scene transcript, and public story-lookup tools (`remember_story`, `get_table_knowledge`). | **NEVER.** Enforced by `tableKnowledge` + `sanitizeNarratorBundle` + prose gate | No (read-only) | Synchronous on System 2 beats (`gpt-6.1-terra`, medium) + fast chime-in loop (Phase 3) |

### No-Hints / Frustration Contract

Consistent with PR #181, **no agent may offer unsolicited hints or option menus**. The Storyteller tracks `frustration: "none" | "mild" | "stuck_and_frustrated"` from the conversation trajectory. Only when `frustration === "stuck_and_frustrated"` may `narratorBrief.pacingNote` authorize a subtle, in-world sensory or NPC steer — never an OOC hint.

---

## 4. Tool Surface Mapping

Kerb's conceptual tool set maps cleanly onto read-only context tools vs engine-validated state mutations:

| Tool | Owner | Read / Write | Backing Mechanism |
| --- | --- | --- | --- |
| `ask` | Rulekeeper | Read-only | Extends `query-answers.ts` with structured lookup over `docs/v2/rules.md`, spells, items, and creature stat blocks (seat-scoped; never leaks enemy HP/secrets). |
| `navigate` | Cartographer + Rulekeeper | Read (route/interception) + Write (`move_local` / `travel` via Rulekeeper) | Queries `sceneWorld` topology & roaming patrol tracks; commits `location_moved` / `scene_entered` only through Rulekeeper. |
| `apply` | Rulekeeper | Write (engine event) | Generic timed effect primitive `apply(entity, modifier, value, op, ttl)` committed as deterministic `CanonEvent`s so replay reproduces every modifier. |
| `describe` | Narrator / Storyteller | Read-only | Reads public `freeCues`, visible scene features, and `get_table_knowledge` to ground rich sensory prose without inventing canon. |
| `remember` | Storyteller / Narrator / Brain | Read-only | `remember_story` searches public transcript, previous scene summaries, and entity history (builds on PR #187's winning story-tools pattern). |
| `investigate` / `detect` | Brain + Rulekeeper | Write (check + reveal) | Maps to `observe` / `check` intents against `gatedCues` or scene features; Rulekeeper rolls and reveals hidden clues/passages only on legal success. |
| `act` | Brain + Rulekeeper | Write (`TurnPlan` intent) | Maps to `attack`, `skill`, `item`, `stunt`, `talk`, `interact`, `flee`, `help`, `defend`, `rest`; validated and committed solely by Rulekeeper. |

---

## 5. Latency Budget & Speed Mitigation

A beat on `main` already averages ~15s (Brain medium ~6–8s + Narrator medium ~5–7s). Adding serial LLM hops for Storyteller, Cartographer, and Rulekeeper would push beats to 35–45s and break table flow.

**Budget rules:**
1. **Zero serial Storyteller hops on routine beats:** Storyteller updates `StorytellerState` asynchronously inside `onTurnEnd` while players are reading/listening and typing their next messages. On the next beat, Brain and Narrator read the pre-computed `gmBrief`, `narratorBrief`, and `freeCues` in **0 ms**.
2. **Bounded on-demand consultation:** `consult_storyteller` is available to the Brain as a tool for sharp mid-beat pivots, capped at `maxToolRounds: 2`.
3. **Deterministic Cartographer & Rulekeeper hot path:** Map graph traversal, interception checks, dice rolls, and standard rule enforcement run in pure TypeScript (< 5 ms), keeping LLM calls strictly where narrative judgment is required.
4. **Fast-loop Narrator chime-in (Phase 3):** Banter buckets trigger a single Narrator pass using `freeCues` (~2–4s) without blocking on System 2.

---

## 6. Hidden-Canon Safety & Observability

### Hidden-Canon Wall
- `StorytellerState` strictly separates `gmBrief` + `gatedCues` (Brain-only) from `narratorBrief` + `freeCues` (Narrator-visible).
- Every string in `narratorBrief`, `freeCues`, and public tool responses (`remember_story`, `get_table_knowledge`) is filtered through `knowledge.isPublicTranscriptText` and `isPublicText` **before** returning from `buildNarratorContext`, and then passed through `sanitizeNarratorBundle` in `narrateSceneOutcome` as a second hard wall.
- `onTurnEnd` Storyteller updates only persist `narratorBrief` and `freeCues` entries that pass `knowledge.isPublicTranscriptText`; anything containing unrevealed NPC names, hidden features, private NPC wants/fears/boundaries, or unvisited scene names is dropped.

### Observability (Langfuse)
- `packages/dm-agent/src/observability.ts` adds `"storyteller"` to the `Role` union (with `"cartographer"` and `"rulekeeper"` reserved for Phase 2).
- Every Storyteller background refresh (`onTurnEnd`) and on-demand `consult_storyteller` call runs inside `withModelRole("storyteller", ...)`, exporting generation spans, token counts, reasoning summaries, and estimated USD cost to `langfuse.ts` and `EvalBudget`.

---

## 7. Phased Rollout

1. **Phase 1 (this PR — opt-in `--arm gm-storyteller`):**
   - Design doc (`docs/v2/multi-agent-gm.md`).
   - `createGmStorytellerContextSystem` (`packages/dm-agent/src/gm-storyteller-context.ts`): async Storyteller (`onTurnEnd`) maintaining `gmBrief`, `narratorBrief`, `freeCues`, `gatedCues`, and `frustration`; Brain `consult_storyteller` + `remember_story` tools; Narrator public-only `remember_story` + `get_table_knowledge` tools; Langfuse `"storyteller"` role tracing; OpenAI Responses routing when `reasoning_effort` + `tools` are combined.
   - Wired into `sim/src/eval-arms.ts` as `--arm gm-storyteller` and scored against `main` via `pnpm sim:eval --quality --live`.
2. **Phase 2 (Cartographer + Rulekeeper tools):**
   - Add Cartographer spatial graph & roaming-entity patrol tracker (`navigate`, `check_interception`) and Rulekeeper `ask` manual lookup + `apply(entity, modifier, value, op, ttl)` timed effect events.
   - Introduce LangGraph.js `StateGraph` for parallel subagent fan-out (`Storyteller` + `Cartographer` + `Rulekeeper`) with typed visibility channels.
3. **Phase 3 (Continuous non-combat table & System 1 chime-in):**
   - Add `N`-message / `T`-second bucket trigger in `MultiplayerGame` that lets the Narrator chime in read-only from `freeCues` + `narratorBrief` during player banter without waiting for System 2.
