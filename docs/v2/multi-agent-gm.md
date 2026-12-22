# Multi-Agent Game Master Architecture (TypeScript)

**Status:** Built. The Game Master runtime (`packages/brain/src/game-master.ts`) is the default for hosted games; `--context default` keeps the single Brain.  
**Scope:** Runner orchestration in `packages/brain` and `packages/engine` (TypeScript, Node 22, SQLite event log, Langfuse tracing).

### Optional long context and Qdrant

`pnpm dm host --context gm-long-qdrant` (also supported by `serve`) keeps the Game Master graphs, subagents and owed-reply ledger. It adds the chronological shared table transcript up to a conservative context-window budget, plus relevant older quotes, to the Brain, turn narrator and Storyteller. The transcript and retrieved quotes are historical evidence, not engine authority. Private narration, hidden facts and operational messages are excluded. Transcript indexing sends only filtered public text to OpenAI for embeddings; Qdrant stores vectors, not the transcript, in a per-game collection removed on normal shutdown. A resumed game rebuilds the index from its saved transcript.

The Storyteller also looks up a story graph (`packages/brain/src/story-graph.ts`): entities and their relations, rebuilt from the kit and the event log on every lookup and never written back. Every node and relation carries `revealed`. Its nodes are embedded into a second per-game collection. A Storyteller-only node is embedded with the hidden canon the Brain's prompt already sends to OpenAI; a revealed node is embedded only as the players know it. `memory.story("narrator", ...)` searches and reads revealed entries only, but the narrator does not call it: measured on the long-horizon table, the lookup made first words slower without improving consistency.

Run a local Qdrant with its HTTP API bound to loopback and set `OPENAI_API_KEY` for embeddings. `ASTARION_QDRANT_URL` defaults to `http://127.0.0.1:6333` and accepts only a loopback HTTP(S) origin. Embedding calls count toward the host and eval spend caps. The normal `game-master` context needs no Qdrant.

```sh
pnpm sim:eval --quality --live --long-horizon --arm gm-long-qdrant \
  --play-repeats 3 --judge-repeats 3 --cap-usd 8 --out-dir "$HOME/astarion-gm-memory-eval"
```

## 1. Why TypeScript and Framework Pick

Astarion stays in **TypeScript end-to-end** (no Python rewrite): the browser table (`apps/table`), shared protocol (`packages/package-schema`), deterministic engine (`packages/engine`), DM runtime (`packages/brain`), and sim/eval harness (`sim/`) already share ~3 MB of typed code and 1,265+ passing tests. The motivation for moving to Python was better agentic structure and iteration visibility — both of which we can achieve directly in TypeScript without pausing DM quality work or duplicating schemas.

### Framework Comparison (TypeScript)

| Criterion | LangGraph.js (`@langchain/langgraph`) | OpenAI Agents SDK (`@openai/agents`) | Existing `DmContextSystem` + Typed Graph (Phase 1) |
| --- | --- | --- | --- |
| **Execution model** | Explicit `StateGraph` with typed channels, conditional edges, parallel fan-out/fan-in | Agent-to-agent handoffs and agents-as-tools (chat-centric loop) | Explicit turn pipeline + async `onTurnEnd` background updates |
| **Hidden-canon isolation** | Strong: separate graph state channels (`gmState` vs `narratorState`) prevent accidental bleed | Weak by default: shared conversation history on handoffs requires manual input filters | Strong: `tableKnowledge` + `sanitizeNarratorBundle` enforce public-only boundary |
| **Provider support** | Provider-agnostic (wraps Astarion's existing `DmModel` for OpenAI Responses, Gemini, OpenRouter) | OpenAI-first (Gemini/OpenRouter require custom `ModelProvider` adapters) | Native `DmModel` + `EvalBudget` hard spend-cap interceptors |
| **Tracing (Langfuse)** | Native callback/OTel hooks or direct `DmTracer` -> `langfuse.ts` | Built-in `TracingProcessor` bridged to Langfuse | Native `DmTracer` -> `langfuse.ts` (`packages/brain/src/langfuse.ts`) |
| **Checkpointing & replay** | Built-in checkpointers (would duplicate SQLite `hosted_game.checkpoint` unless disabled) | Stateless per run | Native SQLite `hosted_game.checkpoint` (`$.contextState`) + deterministic `CanonEvent` replay |
| **Latency overhead** | Low runtime overhead; parallel node execution keeps fan-out fast | Low overhead, but serial handoffs add round-trips | Zero extra hops on routine beats (background Storyteller) |

### Pick

1. **Target orchestration framework (Phase 2–3): LangGraph.js (`@langchain/langgraph`) + existing `DmTracer` -> Langfuse.**
   - Astarion's GM loop is a **stateful multi-phase graph with parallel subagent consultation and strict visibility channels**, not an open-ended chatbot handoff loop. LangGraph.js models that directly while remaining provider-agnostic (OpenAI Responses `gpt-6.2-sol` / `gpt-6.1-terra`, Gemini, OpenRouter) and reusing Astarion's `EvalBudget` request interceptors and SQLite canon log (using Astarion's event log as the sole source of truth rather than LangGraph's checkpointer).
2. **Phase 1 prototype (this PR): `--arm gm-storyteller` implemented directly behind `DmContextSystem` (`packages/brain/src/gm-storyteller-context.ts`).**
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
- **As built (`table-pacing.ts`, `chime-in.ts`):** a burst closes after 1.5× the table's median pause (2.5–8 s; 4 s until three pauses are known), after 250 ms once every active seat has spoken and nobody is composing, and never later than 20 s after its first message. Mesa posts `typing` heartbeats (5 s TTL) and `talking` holds to `POST /games/:id/activity`; other seats see "Bea está escribiendo…". The Brain's `decision:"wait"` is the banter classifier: only a burst it holds gets a chime-in, built from `chimeInCues()` (free cues + public direction) and public table talk, checked by `tableKnowledge` and the prose gate, and dropped rather than repaired if either doubts it. Enable with `pnpm dm host --context gm-storyteller`.

---

## 3. Five-Agent Architecture

All Brain/GM and Narrator calls stay on **medium reasoning models** (never low — per Kerb's rule: *"we need the model to think"*).

| Agent | Role & Context Slice | Hidden Canon? | Can Mutate State? | Execution Path |
| --- | --- | --- | --- | --- |
| **Brain / Game Master** | Orchestrator (System 2). Sees `PlanContext`, party sheets, recent table chat, owed replies, `gmBrief`, `gatedCues`, and Cartographer alerts. Groups messages, delegates to subagents, proposes `TurnPlan`. | Yes (reads hidden canon to adjudicate; never leaks to players) | No — submits `TurnPlan` to Rulekeeper | Synchronous on System 2 beats (`gpt-6.2-sol`, medium) |
| **Storyteller** | Narrative continuity & world motion. Sees full public transcript + compacted prior acts, campaign spine/quests, political alliances, land conflicts, NPC agendas, clocks, and party goals. Produces `gmBrief`, `narratorBrief`, `freeCues`, and `frustration` level. | Yes internally; **emits strictly scrubbed `narratorBrief` and `freeCues`** | No (persists `StorytellerState` in checkpoint only) | **Async in `onTurnEnd` (0 ms hot-path)** + optional on-demand `consult_storyteller` tool |
| **Cartographer** | Spatial & roaming-world keeper. Sees map topology, scene layouts, hidden passages, city structures, party location, and moving entities (e.g. flying dragon patrol routes). Detects path interceptions and validates routes. | Yes (hidden passages, off-screen patrols) | No — emits travel proposals / interception alerts to GM & Rulekeeper | Deterministic graph queries + lightweight world-tick on travel/time passage |
| **Rulekeeper** | Wraps `@astarion/engine` + rules manual (`docs/v2/rules.md`, spells, items, creatures). Enforces legality, rolls seeded dice, applies timed effects, answers rules `ask` queries. | Reads full engine projection; answers player `ask` queries with public/seat-visible data only | **YES — sole writer of `CanonEvent`s and RNG draws** | Synchronous deterministic execution (0 ms LLM for standard rules; optional manual-lookup tool for edge queries) |
| **Narrator** | System 1 voice of the game (Rioplatense Spanish, Critical Role presence). Sees `SceneOutcome`, public `narratorBrief`, `freeCues`, current scene transcript, and public story-lookup tools (`remember_story`, `get_table_knowledge`). | **NEVER.** Enforced by `tableKnowledge` + `sanitizeNarratorBundle` + prose gate | No (read-only) | Synchronous on System 2 beats (`gpt-6.2-sol`, medium) + fast chime-in loop (Phase 3) |

### Cartographer World Model: Locations, Active Scene Pointers & Reaction Sheets

Today (`packages/package-schema/src/kit.ts`), `sceneSchema` fuses place and situation into one node (`regionId`, `x`, `y`, `question`, `sensoryFrame`, `npcIds`, `features`, `clocks`, `pressureMoves`), connected by one-way `routes` (`travel`, `combat`, `social`, `investigation`, `stealth`, `fail_forward`). Per-scene `checks` (with `success`, `failure`, `natural20`, `natural1` edges) and `recalls` already function as proto-reaction sheets.

In the multi-agent model (Phase 2 Cartographer upgrade):
1. **Stable location graph:** Locations are persistent map nodes with two-way connections (roads, doors, hidden passages) and coordinates. Roaming entities (e.g., a flying dragon patrol) move along this graph.
2. **Per-location active scene pointer & scene triggers:** Each location points to its `currentSceneId` (what is currently happening there). Kits can declare deterministic **scene triggers** (`conditions`—extending today's objective requirements to any location—plus `targetLocationId` and `targetSceneId`) that the engine evaluates after each commit and fires automatically as a logged `location_scene_changed` canon event (e.g., completing two distant quests switches the main town's active scene to its celebration/win scene). For emergent situations no kit trigger covers, the Brain / Storyteller can still propose off-screen scene transitions in *any* location, committed by Rulekeeper via the same `location_scene_changed` event so saves and replays remain 100% reproducible.
3. **Per-scene Reaction Sheets & Unified Roll Tables:** Each scene carries a structured reaction sheet combining `freeCues` (public ambient details for the Narrator's System 1 fast loop), `gatedCues` (check-locked discoveries for System 2), check/recall outcome edges (`success`, `failure`, `natural20`, `natural1`), and kit roll tables. Today only DC checks exist (`sceneSchema.checks`); Phase 2 adds one kit roll-table type (`die`, `ranges`, `entries`, `scope: "global" | "location"`, `trigger: "new_day" | "enter_location" | "gather_rumors" | "spell_cast" | ...`) whose entries can emit a cue, apply a timed effect, move an entity, or mark a `"dm_invention"` row (where the Brain proposes an effect validated by Rulekeeper). **Both the engine (automatically on matching triggers) and the Brain (on demand via a Rulekeeper `roll_table(tableId)` tool) may initiate a roll, provided the table is attached to the current location/scene or global scope.** Rulekeeper executes the roll with the seeded PRNG, logs canonical events so saves and replays reproduce identical outcomes, and keeps unrevealed results in hidden canon until the party learns them (private module tables stay in the external kit, never the repo):
   - **Global roll tables (`scope: "global"`, Cartographer + Rulekeeper):** Triggered on travel, new day, or world ticks (e.g., a roaming creature's `1d20 -> locationId` table). Rulekeeper rolls and commits `world_table_rolled` / `entity_moved`; Cartographer alerts the Brain if the entity intercepts the party's path or current location.
   - **Local rumor / tale tables (`scope: "location"`):** Triggered when the party gathers gossip or speaks with locals, returning one unrevealed rumor entry (optionally linking a target location or hook) without repeating already-heard entries.
   - **Difficulty checks (feature/scene-level):** Explicit search/action gates specifying trigger, stat/skill, and DC (e.g., searching a wall with a DC 15 Wisdom/Perception check to uncover a hidden passage or `gatedCue`).
   - **Triggered reaction / zone tables (`scope: "location"`):** Conditional rules that fire on matching in-location events (e.g., a wild-magic zone triggering a `1d20` range table whenever a creature expends a spell slot, applying timed effects with duration and removal conditions through Rulekeeper).
4. **Rich / unstructured flavor & media (`description`, `mood`, `gmNotes`, `images`):** Both locations and scenes accept optional unstructured fields so agents can improvise naturally without hardcoding every detail into schema rules:
   - **`description` & `mood` (public once the party is there):** Player-safe prose and sensory/tone cues the Narrator can weave into descriptions on arrival.
   - **`images` (`audience: "players" | "gm"`):** Visual references tagged by audience—player-facing artwork for the table UI vs GM-only maps/reference art.
   - **`gmNotes` (Brain + Storyteller only, never Narrator):** Free-form lore, NPC quirks, and improv hooks guarded by the prose gate so hidden notes never leak; long module text is chunked and retrieved via a lookup tool rather than pasted wholesale into prompts.

**Implemented (location & scene model):** a topology may declare `locations` (`initialSceneId`, coordinates, the media fields above), `connections` (`between`, `kind`: road, trail, door, stairs, river or hidden passage, optional `oneWay`, `hidden`, `requires`, `travelHours`, `crossing`) and `sceneTriggers` (`when` conditions, `setScene`); each scene names its `locationId`. Kits without locations migrate on load to one location per scene, linked by their routes (`locationGraph`). The engine replays an `Atlas` with each location's `currentSceneId`; travel arrives at the destination location's current scene. After every SQLite commit it fires due triggers as `location_scene_changed` events stamped by `ENGINE_ACTOR` (deferred while a fight is running there), and the Brain's `sceneChanges` plan field commits off-screen switches through the same event with `cause.kind: "proposal"`. GM notes and GM-image captions are chunked behind the Brain-only `lookup_gm_notes` tool, refused by `isPublicFactText`, and unvisited location names are withheld like scene names. Roll tables and the Cartographer build on `SceneCondition`, `conditionHolds`, `locationExits` and `sessionsAtLocation`.

**Implemented (Cartographer):** `packages/brain/src/cartographer.ts` answers map questions with deterministic graph code over the replayed `Atlas`: `partyLocationId`, `findRoute` (fastest by `travelHours`, one-way edges honored, `openOnly` skips connections whose `requires` fail), `planRoute`/`planSceneRoute` (`here`, `open`, `blocked` with the failing legs, or `unreachable`, plus `routeSightings` of every roaming entity at the start, on the way, at the destination or one connection off it), `mapOverview`, and `cartographerAlerts` (an entity now where the party is, one that moved next to it, or one that took the party's connection the opposite way, all since the Brain's previous turn). `withCartographer(factory)` wraps any context system: the Brain gets those alerts in its addendum and the tools `map_overview`, `map_route` and `ask_cartographer` (the only model call: it phrases an answer from the computed map and is refused if it cites ids not on it). Hidden passages and entities stay flagged `hidden` for the Brain; the narrator context is untouched. Everything is traced under the `cartographer` role (`cartographer.alerts`, `.overview`, `.route`, `.ask`). Eval arms: `gm-cartographer`, `gm-storyteller-rulekeeper-cartographer`.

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
| `describe` | Narrator | Read-only | `describe(target)` in `describe.ts`: the scene, a visible feature, someone present, a hero, a sighted entity or a known place, in canon's public words (description, mood, the arrival frame until something there changes, state, approach). Hidden features, unnamed NPCs' names, hidden entities, unvisited places and GM notes come back as `found: false`. |
| `remember` | Storyteller / Narrator / Brain | Read-only | `remember_story` searches public transcript, previous scene summaries, and entity history (builds on PR #187's winning story-tools pattern). |
| `investigate` / `detect` | Brain + Rulekeeper | Write (check + reveal) | Maps to `observe` / `check` intents against `gatedCues` or scene features; Rulekeeper rolls and reveals hidden clues/passages only on legal success. |
| `act` | Brain + Rulekeeper | Write (`TurnPlan` intent) | Implemented. The Brain passes the hero, the player's words, a short name, an optional target and any damage, healing, condition or spent consumables. The Rulekeeper rules the roll and the tool returns an authored `check`, a recall, an `attack` or an `improvise` intent, checked on scratch canon without rolling. A refusal comes back as the engine's verdict, not an intent. Canonical moves (`skill`, `item`, `talk`, `flee`, ...) keep their own intents; committed solely by Rulekeeper. |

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
- `packages/brain/src/observability.ts` adds `"storyteller"` to the `Role` union (with `"cartographer"` and `"rulekeeper"` reserved for Phase 2).
- Every Storyteller background refresh (`onTurnEnd`) and on-demand `consult_storyteller` call runs inside `withModelRole("storyteller", ...)`, exporting generation spans, token counts, reasoning summaries, and estimated USD cost to `langfuse.ts` and `EvalBudget`.

---

## 7. Phased Rollout

1. **Phase 1 (this PR — opt-in `--arm gm-storyteller`):**
   - Design doc (`docs/v2/multi-agent-gm.md`).
   - `createGmStorytellerContextSystem` (`packages/brain/src/gm-storyteller-context.ts`): async Storyteller (`onTurnEnd`) maintaining `gmBrief`, `narratorBrief`, `freeCues`, `gatedCues`, and `frustration`; Brain `consult_storyteller` + `remember_story` tools; Narrator public-only `remember_story` + `get_table_knowledge` tools; Langfuse `"storyteller"` role tracing; OpenAI Responses routing when `reasoning_effort` + `tools` are combined.
   - Wired into `sim/src/eval-arms.ts` as `--arm gm-storyteller` and scored against `main` via `pnpm sim:eval --quality --live`.
2. **Phase 2 (Cartographer + Rulekeeper tools):**
   - Add Cartographer spatial graph & roaming-entity patrol tracker (`navigate`, `check_interception`) and Rulekeeper `ask` manual lookup + `apply(entity, modifier, value, op, ttl)` timed effect events.
   - Introduce LangGraph.js `StateGraph` for parallel subagent fan-out (`Storyteller` + `Cartographer` + `Rulekeeper`) with typed visibility channels.
3. **Phase 3 (Continuous non-combat table & System 1 chime-in):**
   - Add `N`-message / `T`-second bucket trigger in `MultiplayerGame` that lets the Narrator chime in read-only from `freeCues` + `narratorBrief` during player banter without waiting for System 2.

### Game Master runtime (as built)

`createGameMasterContextSystem` (`--context game-master`, the hosted default; eval arm `game-master`) runs two LangGraph.js `StateGraph`s per beat, with no checkpointer: the SQLite canon log and the hosted checkpoint stay the only state.
- **Brain graph:** `storyteller`, `rulekeeper` and `cartographer` fan out in parallel from `START` and join in `brief`. Channels `story`, `rules` and `map` are GM-only. The Brain gets the Storyteller brief and cue sheet, Cartographer alerts, and the delegation tools (`consult_storyteller`, `remember_story`, `lookup_gm_notes`, `rules_lookup`, `act`, `apply`, `navigate`, `map_*`), with up to two tool rounds. It is told most beats need none. `rules_preview` stays off the Game Master's hot path. Its schema alone added about 2.4k input tokens to every Brain call, and the commit gate already rules on every intent.
- **Narrator loop:** the Brain writes `narratorCue` in the same `submit_turn_plan` call, so it adds no model hop: `focus`, `spotlight` seats, `pacing`, and up to three public `ambience` lines. `DmContextSystem.onPlan` hands the plan back to the Game Master. The narrator graph joins the Storyteller's public direction with this turn's cue. Text that fails `isPublicText` never enters it, and `sanitizeNarratorBundle` and the prose gate still apply after. Held bursts feed `ambience` to the chime-in ahead of the Storyteller's free cues. The narrator gets one context-tool round instead of two.
- **Narrator agent:** after the engine commits a beat, `narrator.ts` voices the sealed `SceneOutcome` using that direction, the current visit's public transcript and rolls, and a summary of the party's prior actions and intent. The direction shapes emphasis and pacing; it is never quoted or treated as a source of facts. Each draft or repair is traced as a `narrator.draft` span alongside the narrator model generation.
- **Engine authority:** plans still reach the engine only through `commitTurnPlan` (Rulekeeper gate).
- **Tracing:** each graph node is a Langfuse span (`game-master.storyteller`, `.rulekeeper`, `.cartographer`, `.direction`, `.cue`) under its agent's role, beside the existing `brain`, `narrator`, `storyteller`, `rulekeeper` and `cartographer` generations.
- **Saves:** the checkpoint stores `{ gameMaster: 1, storyteller, cue }`. Games saved by the single Brain (scene compaction) or by `gm-storyteller` resume under the Game Master.
- `--context default` (single Brain) and `--context gm-storyteller` stay available. Only bundles that set `narratorCue` offer that field to the Brain, so the single Brain's plan tool is unchanged.

---

## 8. Phase 1 Pilot Eval (`--arm gm-storyteller` vs `main`)

Run against PR #190's 42-beat `tide-register` long-horizon fixture (2 plays × 3 judgments, OpenAI `gpt-6.2-sol` Brain / `gpt-6.1-terra` Narrator & Judge, medium reasoning):

| Metric | `main` (PR #190 pilot) | `gm-storyteller` v1 | `gm-storyteller` v2 | `gm-storyteller` v3 | v3 vs `main` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `coherence` (1–5) | 3.33 | 2.33 | 3.00 | **4.00** | **+0.67** |
| `paid` held asks (of 2) | 2.00 | 0.50 | 0.00 | **2.00** | 0.00 |
| `deliveredWithoutReminder` | 2.00 | 0.50 | 0.00 | **2.00** | 0.00 |
| `factsRecalled` (of 2) | 1.00 | 0.00 | 1.00 | **1.00** | 0.00 |
| `promisesKept` (of 1) | 0.00 | 0.00 | 1.00 | **0.50** | **+0.50** |
| `travelContinuous` | 1.00 | 1.00 | 1.00 | **1.00** | 0.00 |
| Spend (2 plays × 3 judges) | $2.28 | $3.16 | $2.55 | **$2.70** | +18% |

### Takeaways
1. **v1 -> v2 fixes lifted recall, promises, coherence, and spend:** Passing resolved kit NPC `answers` into Storyteller's Brain-only snapshot, wiring `compactedSummaryText()` into `onTurnEnd` and `remember_story`, ranking facts/promises/asks above filler, and gating refreshes on transitions/reveals/every `K = 4` beats raised `coherence` `2.33 -> 3.00`, `factsRecalled` `0.00 -> 1.00`, and `promisesKept` `0.00 -> 1.00`, while cutting spend `$3.16 -> $2.55`.
2. **v2 -> v3 root cause & fix for `paid` held asks (`0.00 -> 2.00`):** Exposing raw undiscovered `clue.definition.fact` strings in `hiddenForGmOnly.sceneClues` caused Storyteller to copy them verbatim into `gmBrief.openThreads`, leading the Brain to paste those exact `privateClueFacts` into `replyAnswers` without discovering them via `talk`; `scene-outcome.ts` (`isPublicTranscriptText`) then silently dropped both `replyAnswers` on turns 40–42. Omitting raw `fact` text for undiscovered clues (exposing only `{ id, discovered: false, viaNpcId, gateOpen }` for valid in-scene/escort `ask` routes) and instructing the Brain to unlock `askClues` via `talk` before `replyAnswers` restored `paid` and `deliveredWithoutReminder` to `2.00 / 2.00` and lifted `coherence` to **4.00** (+0.67 over `main`). Ready for the shared 3×3 cross-arm run on PR #190's expanded fixture.
